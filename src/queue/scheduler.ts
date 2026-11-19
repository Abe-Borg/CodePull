import type { Pacing } from '../browser/pacing';
import { expandReferences } from '../db/xrefs';
import type { Store } from '../db/store';
import { VerificationError } from '../document';
import type { Library } from '../main/library';
import { DeferError, type PullService } from '../pull/pull-service';
import type { BlockReason, Job, Settings } from '../shared/bridge';
import { completedPullDetail } from '../shared/pull-status';
import { BlockedError, Halted, NetworkError, TakenByUser, type SiteAdapter } from '../sites/adapter';
import type { Catalog } from '../sites/catalog';
import { captureTarget } from '../pull/pull-service';

export interface SchedulerDeps {
  store: Store;
  library: Library;
  pulls: PullService;
  pacing: Pacing;
  catalog: Catalog;
  adapter: (siteId: string) => SiteAdapter;
  settings: () => Settings;
  /** The address of the chapter page an account currently has loaded, if any. */
  loadedPage: (accountId: string) => string;
  /** True while the user is using the account's window. The queue leaves that account alone. */
  userBrowsing: (accountId: string) => boolean;
  /** One notice per block event. */
  notify: (title: string, body: string) => void;
  changed: () => void;
  log: (
    component: string,
    event: string,
    data?: Record<string, unknown>,
    refs?: { accountId?: string; jobId?: string },
  ) => void;
  sanitize: (error: unknown) => string;
  /** Called when an account begins a job, e.g. to show its window to a user who asked to watch. */
  started?: (accountId: string) => void;
  /**
   * A bounded Claude run that looks for a section the catalog could not place. Resolves to the
   * saved pull, or to nothing. Asked at most once per job.
   */
  findPage?: (job: Job, signal: AbortSignal) => Promise<string | undefined>;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}
/** Reasons that stop the account, not just the job. */
const stopsAccount: BlockReason[] = ['session_expired', 'paywall', 'challenge', 'rate_limited'];
/** Reasons whose cause is probably shared by every account on the site. */
const stopsSite: BlockReason[] = ['challenge', 'rate_limited'];
const action: Record<BlockReason, string> = {
  paywall:
    'This account cannot view the page. Check your subscription. CodePull never purchases or signs up.',
  challenge:
    'The site is asking for human verification. Open the account window, complete it yourself, then resume.',
  rate_limited: 'The site asked this account to slow down. Wait, then resume the queue.',
  session_expired: 'Sign in again in the account window, then resume.',
  not_found: 'Check the section number or add the viewer address of its chapter, then retry.',
  layout_changed:
    'The page did not match what CodePull expects. Export diagnostics, or capture this section by hand.',
  network: 'Check the connection, then retry.',
  verification_failed: 'The documents did not match the source. Retry, or compare the source by hand.',
  user_action_required: 'Open the account window and follow the note on this job.',
};

/**
 * Runs approved jobs in automated mode. A job belongs to one account for its whole life: the
 * scheduler has no code path that moves work to another account.
 */
export class Scheduler {
  private working = new Map<string, { controller?: AbortController; jobId?: string }>();
  private wakeTimer: unknown;
  private queued = false;
  private stopped = false;
  constructor(private deps: SchedulerDeps) {}
  private now() {
    return (this.deps.now ?? Date.now)();
  }
  private iso(ms = this.now()) {
    return new Date(ms).toISOString();
  }
  get sitePaused(): boolean {
    return this.deps.store.get('site_paused', false);
  }
  setSitePaused(value: boolean) {
    this.deps.store.set('site_paused', value);
  }
  activeWorkers() {
    return this.working.size;
  }
  isWorking(accountId: string) {
    return this.working.has(accountId);
  }
  private enabled() {
    return (
      !this.stopped &&
      this.deps.settings().automationMode === 'automated' &&
      this.deps.settings().acceptedTerms &&
      !this.deps.store.get('paused', false) &&
      !this.sitePaused
    );
  }
  /** Look for work soon. Safe to call from anywhere, any number of times. */
  wake() {
    if (this.queued || this.stopped) return;
    this.queued = true;
    setImmediate(() => {
      this.queued = false;
      this.tick();
    });
  }
  private tick() {
    if (!this.enabled()) return;
    const cap = this.deps.pacing.config().activeWorkers;
    for (const accountId of this.deps.store.runnableAccounts(this.iso())) {
      if (this.working.size >= cap) break;
      if (this.working.has(accountId) || this.deps.userBrowsing(accountId)) continue;
      this.working.set(accountId, {});
      void this.work(accountId).finally(() => {
        this.working.delete(accountId);
        this.deps.changed();
        this.wake();
      });
    }
    // Wake again when the earliest deferred job becomes runnable.
    const next = this.deps.store.nextWake(this.iso());
    (this.deps.clearTimer ?? ((h) => clearTimeout(h as NodeJS.Timeout)))(this.wakeTimer);
    if (next)
      this.wakeTimer = (this.deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms)))(
        () => this.wake(),
        Math.min(Math.max(Date.parse(next) - this.now(), 250), 3_600_000),
      );
  }
  /** Prefer a job on the chapter that is already loaded: no page load and no pacing wait. */
  private pick(accountId: string): Job | undefined {
    const jobs = this.deps.store.queuedJobs(accountId, this.iso());
    if (jobs.length < 2) return jobs[0];
    const adapter = this.deps.adapter('upcodes');
    const loaded = adapter.parseViewerURL(this.deps.loadedPage(accountId))?.chapterUrl;
    if (!loaded) return jobs[0];
    return (
      jobs.find((j) => {
        const first = adapter.resolveUrl(
          captureTarget(j.target),
          this.deps.catalog.view('upcodes', j.target.jurisdiction, j.target.codeId),
        )[0];
        return first?.chapterUrl === loaded;
      }) ?? jobs[0]
    );
  }
  private async work(accountId: string) {
    const { store } = this.deps;
    for (;;) {
      if (!this.enabled() || this.deps.userBrowsing(accountId)) return;
      const account = store.accounts().find((a) => a.id === accountId);
      if (
        !account ||
        account.status === 'needs_login' ||
        account.status === 'expired' ||
        account.status === 'blocked'
      )
        return;
      const job = this.pick(accountId);
      if (!job) return;
      const plan = store.plan(job.planId);
      const item = plan.items.find((i) => i.id === job.itemId);
      // Another job may have pulled the same target since this one was queued.
      const cached = !item?.forceRefresh && store.cache(job.target);
      if (cached) {
        store.tx(() => {
          store.finish(job.id, 'complete', 'Reused library pull.', null, String(cached.id));
          store.run(
            'UPDATE pull_items SET satisfied_from_cache=1 WHERE id IN (SELECT item_id FROM job_items WHERE job_id=?)',
            job.id,
          );
        });
        this.deps.changed();
        continue;
      }
      if (!store.moveJob(job.id, 'queued', 'searching', 'Finding the page.', true)) continue;
      const controller = new AbortController();
      this.working.set(accountId, { controller, jobId: job.id });
      this.deps.started?.(accountId);
      this.deps.changed();
      const cancelled = () => store.job(job.id).status === 'cancelled';
      let stage: Job['status'] = 'searching';
      let staged: Awaited<ReturnType<PullService['pull']>>['staged'] | undefined;
      try {
        const outcome = await this.deps.pulls.pull({
          target: job.target,
          accountId,
          accountLabel: account.label,
          sourceUrl: item?.sourceUrl,
          includeAdoptionTable: this.deps.settings().includeAdoptionTable,
          signal: controller.signal,
          onStage: (next, detail) => {
            if (next !== stage && store.moveJob(job.id, stage, next, detail)) stage = next;
            else
              store.run(
                'UPDATE queue_jobs SET blocked_detail=?,updated_at=? WHERE id=? AND status=?',
                detail,
                this.iso(),
                job.id,
                stage,
              );
            this.deps.changed();
          },
        });
        staged = outcome.staged;
        if (cancelled()) {
          await this.deps.library.discard(staged);
          continue;
        }
        this.deps.library.commit(staged, (pullId) => {
          if (cancelled()) throw Error('Capture cancelled.');
          const row = store.pullRow(pullId);
          store.finish(job.id, 'complete', completedPullDetail(store.summary(row), false), null, pullId);
          if (outcome.note) store.jobNote(job.id, outcome.note);
          for (const linked of store.all('SELECT item_id FROM job_items WHERE job_id=?', job.id))
            expandReferences(store, String(linked.item_id), outcome.capture.tree);
        });
        this.deps.log(
          'queue',
          'job.complete',
          { pageLoads: outcome.pageLoads },
          { accountId, jobId: job.id },
        );
      } catch (error) {
        if (staged) await this.deps.library.discard(staged).catch(() => {});
        if (cancelled() || controller.signal.aborted) {
          if (!cancelled()) store.requeue(job.id, 'Waiting in the queue.', undefined, true);
          this.deps.changed();
          if (this.stopped) return;
          continue;
        }
        if (error instanceof Halted || error instanceof TakenByUser) {
          // Pulling was stopped, or the user took this account's window. The job waits its turn again.
          store.requeue(job.id, 'Waiting in the queue.', undefined, true);
          this.deps.changed();
          return;
        }
        const message = this.deps.sanitize(error);
        if (error instanceof DeferError) {
          store.requeue(
            job.id,
            'Waiting for the page-load limit to allow another page.',
            this.iso(error.until),
            true,
          );
          this.deps.changed();
          return;
        }
        const reason: BlockReason | undefined =
          error instanceof BlockedError
            ? error.reason
            : error instanceof VerificationError
              ? 'verification_failed'
              : undefined;
        if (reason === 'not_found' && this.deps.findPage && !store.jobCheckpoint(job.id).searched) {
          // The catalog and the numbering convention both missed. Let Claude search the contents once.
          store.jobCheckpoint(job.id, { searched: true });
          store.run(
            'UPDATE queue_jobs SET blocked_detail=?,updated_at=? WHERE id=?',
            'Asking Claude to find the page.',
            this.iso(),
            job.id,
          );
          this.deps.changed();
          const found = await this.deps.findPage(job, controller.signal).catch(() => undefined);
          if (cancelled()) continue;
          if (found) {
            store.tx(() => {
              store.finish(
                job.id,
                'complete',
                completedPullDetail(store.summary(store.pullRow(found)), false),
                null,
                found,
              );
              const tree = JSON.parse(String(store.pullRow(found).tree_json));
              for (const linked of store.all('SELECT item_id FROM job_items WHERE job_id=?', job.id))
                expandReferences(store, String(linked.item_id), tree);
            });
            this.deps.log(
              'queue',
              'job.complete',
              { via: 'fallback_nav' },
              { accountId, jobId: job.id },
            );
            this.deps.changed();
            continue;
          }
          if (controller.signal.aborted) {
            // The user took the account window. Search again when this job next runs.
            store.jobCheckpoint(job.id, { searched: false });
            store.requeue(job.id, 'Waiting in the queue.', undefined, true);
            this.deps.changed();
            if (this.stopped) return;
            continue;
          }
        }
        if (reason) {
          store.tx(() => {
            store.finish(job.id, 'blocked', message + ' ' + action[reason], reason);
            if (stopsAccount.includes(reason))
              store.setAccountStatus(accountId, reason === 'session_expired' ? 'expired' : 'blocked');
            if (stopsSite.includes(reason)) this.setSitePaused(true);
          });
          this.deps.log('queue', 'job.blocked', { reason }, { accountId, jobId: job.id });
          this.deps.notify(
            reason === 'session_expired'
              ? 'Sign-in needed for ' + account.label
              : 'A pull needs your attention',
            '§ ' + job.target.section + ': ' + action[reason],
          );
          this.deps.changed();
          if (stopsAccount.includes(reason)) return;
          continue;
        }
        // Everything else is treated as transient: network trouble or an unexpected fault.
        const current = store.job(job.id);
        const transient = error instanceof NetworkError;
        if (current.attempt < (current.maxAttempts || 3)) {
          const wait = current.attempt <= 1 ? 30_000 : 120_000;
          store.requeue(
            job.id,
            (transient ? 'Network problem. ' : 'Unexpected problem. ') +
              'Trying again shortly. ' +
              message,
            this.iso(this.now() + wait),
          );
        } else
          store.finish(job.id, 'failed', message + ' ' + action.network, transient ? 'network' : null);
        this.deps.log('queue', 'job.error', { transient, message }, { accountId, jobId: job.id });
        this.deps.changed();
      } finally {
        this.working.set(accountId, {});
      }
    }
  }
  /** Stop a job that is running. Its row is already marked cancelled by the caller. */
  cancel(jobId: string) {
    for (const state of this.working.values()) if (state.jobId === jobId) state.controller?.abort();
  }
  /** Abort running work for an account, e.g. because the user opened its window. */
  interrupt(accountId: string) {
    this.working.get(accountId)?.controller?.abort();
  }
  async stop() {
    this.stopped = true;
    (this.deps.clearTimer ?? ((h) => clearTimeout(h as NodeJS.Timeout)))(this.wakeTimer);
    for (const state of this.working.values()) state.controller?.abort();
    for (let i = 0; i < 100 && this.working.size; i++)
      await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
