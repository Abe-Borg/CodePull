import type { Pacing } from '../browser/pacing';
import { expandReferences } from '../db/xrefs';
import type { Store } from '../db/store';
import { VerificationError, failedChecks } from '../document';
import { ShorterCapture, type Library } from '../main/library';
import { quietMessage } from '../main/log';
import { DeferError, type PullService } from '../pull/pull-service';
import type { BlockReason, Job, Settings } from '../shared/bridge';
import { completedPullDetail } from '../shared/pull-status';
import {
  BlockedError,
  DeletedChapter,
  Halted,
  NetworkError,
  PageTimeout,
  ReservedChapter,
  TakenByUser,
  TextDiffers,
  type SiteAdapter,
} from '../sites/adapter';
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
    refs?: { accountId?: string; jobId?: string; pullId?: string },
    level?: 'info' | 'warn' | 'error',
  ) => void;
  /** Where an error was thrown, for the log line of a pull that failed for no known reason. */
  facts?: (error: unknown) => { kind: string; message: string; at?: string[] };
  sanitize: (error: unknown) => string;
  /** Called when an account begins a job, e.g. to show its window to a user who asked to watch. */
  started?: (accountId: string) => void;
  /**
   * A bounded Claude run that looks for a section the catalog could not place. Resolves to the
   * saved pull, or to nothing. Asked at most once per job.
   */
  findPage?: (job: Job, signal: AbortSignal) => Promise<string | undefined>;
  /**
   * The site signed the account out. With a saved password, sign in once and resolve true; resolve
   * false when there is no saved password. Throws why a sign-in did not work.
   */
  signIn?: (accountId: string, signal: AbortSignal) => Promise<boolean>;
  /**
   * The screenshot fallback: Claude looks at the page and points to the section, which is then
   * read from the page. Resolves to the saved pull, or nothing when the fallback is off.
   * Throws why it did not find the section. Asked at most once per job.
   */
  lookAtPage?: (job: Job, signal: AbortSignal) => Promise<string | undefined>;
  /**
   * Whether the screenshot fallback is on. When the user turned it off, a pull it could have helped
   * says so.
   */
  visualFallback?: () => boolean;
  /**
   * Why nothing may call Claude now, when the month's spending limit is reached. A pull is then
   * not searched or looked for, and stays free to be when it is retried after the limit is raised.
   */
  claudeStopped?: () => string | undefined;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}
/**
 * Trouble that is about the page or the site, not about what the user asked for. Three of these
 * in a row on one account stop that account, so a queue never drains into a site that is failing.
 * A document that fails its own check is not among them: the page was read, and what failed is
 * CodePull's own rendering of it. Stopping the account for that would hold back every other pull.
 */
const pageTrouble: BlockReason[] = ['layout_changed', 'user_action_required'];
const TROUBLE_LIMIT = 3;
/** After that many failed page loads in a row, an account's queue rests this long. */
const NETWORK_REST_MS = 10 * 60_000;
/** A search for a page may be cut short and tried again this many times before the job stops. */
const SEARCH_RESTARTS = 2;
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
  verification_failed:
    'The page was read, but the documents made from it did not pass their check, so nothing was saved. A retry reads the same page and ends the same way. Export diagnostics from Settings: they record which block and which character differ.',
  user_action_required: 'Open the account window and follow the note on this job.',
};

/**
 * Where one run of a job spends its time: the stage it is in and the milliseconds each stage took,
 * by the wall clock. Logged when the run ends, whichever way, so a diagnostics export can say
 * where a pull's time went. Stages beyond the job's own status name Claude's help and a sign-in.
 */
export class RunClock {
  readonly started = Date.now();
  private at = this.started;
  private readonly spent: Record<string, number> = {};
  constructor(private stage: string) {}
  get current() {
    return this.stage;
  }
  /** Move to another stage. Returns how long the stage that ended took. */
  move(to: string): number {
    const t = Date.now();
    const ms = t - this.at;
    this.spent[this.stage] = (this.spent[this.stage] ?? 0) + ms;
    this.stage = to;
    this.at = t;
    return ms;
  }
  /** The whole run so far and each stage's share, the current stage included. */
  facts(): { ms: number; stage: string; stages: Record<string, number> } {
    const t = Date.now();
    const stages = { ...this.spent };
    stages[this.stage] = (stages[this.stage] ?? 0) + (t - this.at);
    return { ms: t - this.started, stage: this.stage, stages };
  }
}

/**
 * Runs approved jobs in automated mode. A job belongs to one account for its whole life: the
 * scheduler has no code path that moves work to another account.
 */
export class Scheduler {
  private working = new Map<
    string,
    { controller?: AbortController; jobId?: string; clock?: RunClock }
  >();
  /** Consecutive pulls per account that ended in page or site trouble. */
  private trouble = new Map<string, number>();
  /** Consecutive page loads per account that failed in transit. */
  private faults = new Map<string, number>();
  private wakeTimer: unknown;
  private queued = false;
  private stopped = false;
  /** Set while the user's content is being deleted. Held in memory only; never outlives the app. */
  private held = false;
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
  /**
   * The job this account is working on now and the stage it is in, if any: a page load's log line
   * names them, so Claude's loads are told apart from the pull's own.
   */
  jobFor(accountId: string): { jobId: string; stage?: string } | undefined {
    const state = this.working.get(accountId);
    return state?.jobId ? { jobId: state.jobId, stage: state.clock?.current } : undefined;
  }
  isWorking(accountId: string) {
    return this.working.has(accountId);
  }
  private enabled() {
    return !this.stopped && !this.held && !this.deps.store.get('paused', false) && !this.sitePaused;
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
  /**
   * Count one more pull that ended in page or site trouble. At the limit the account is stopped
   * and the caller ends its worker. Only Resume starts it again.
   */
  private troubled(accountId: string, label: string): boolean {
    const count = (this.trouble.get(accountId) ?? 0) + 1;
    if (count < TROUBLE_LIMIT) {
      this.trouble.set(accountId, count);
      return false;
    }
    this.trouble.delete(accountId);
    this.deps.store.setAccountStatus(accountId, 'blocked');
    this.deps.log(
      'queue',
      'account.stopped',
      { reason: 'repeated_trouble', inARow: TROUBLE_LIMIT },
      { accountId },
      'warn',
    );
    this.deps.notify(
      label + ' was stopped',
      TROUBLE_LIMIT +
        ' pulls in a row could not be read. CodePull stopped this account so it does not keep loading pages. Look at the site in the account window, then resume the account.',
    );
    this.deps.changed();
    return true;
  }
  /**
   * Count one more page load that failed in transit. At the limit the account's waiting pulls
   * rest for a while, so an outage or a failing server is not met with a steady stream of loads.
   */
  private faulted(accountId: string): boolean {
    const count = (this.faults.get(accountId) ?? 0) + 1;
    if (count < TROUBLE_LIMIT) {
      this.faults.set(accountId, count);
      return false;
    }
    this.faults.delete(accountId);
    this.deps.store.deferAccount(accountId, this.iso(this.now() + NETWORK_REST_MS));
    this.deps.log(
      'queue',
      'account.resting',
      { reason: 'network', inARow: TROUBLE_LIMIT, restMs: NETWORK_REST_MS },
      { accountId },
      'warn',
    );
    this.deps.changed();
    return true;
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
        this.deps.log(
          'queue',
          'job.reused',
          { planId: job.planId },
          { accountId, jobId: job.id, pullId: String(cached.id) },
        );
        this.deps.changed();
        continue;
      }
      if (!store.moveJob(job.id, 'queued', 'searching', 'Finding the page.', true)) continue;
      const controller = new AbortController();
      const clock = new RunClock('searching');
      this.working.set(accountId, { controller, jobId: job.id, clock });
      this.deps.log(
        'queue',
        'job.started',
        {
          planId: job.planId,
          attempt: job.attempt + 1,
          scope: job.target.scope,
          ...(item?.origin && { origin: item.origin }),
          ...(item?.sourceUrl && { addressGiven: true }),
          ...(item?.forceRefresh && { refresh: true }),
          waiting: store.queuedJobs(accountId, this.iso()).length,
        },
        { accountId, jobId: job.id },
      );
      /** How this run of the job ended, with where its time went. */
      const ended = (
        event: string,
        data: Record<string, unknown> = {},
        level?: 'info' | 'warn' | 'error',
        pullId?: string,
      ) =>
        this.deps.log(
          'queue',
          event,
          { ...clock.facts(), ...data },
          { accountId, jobId: job.id, ...(pullId && { pullId }) },
          level,
        );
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
          jobId: job.id,
          onStage: (next, detail) => {
            if (next !== stage && store.moveJob(job.id, stage, next, detail)) {
              const from = stage;
              stage = next;
              this.deps.log(
                'queue',
                'job.stage',
                { from, to: next, ms: clock.move(next) },
                { accountId, jobId: job.id },
              );
            } else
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
          ended('job.stopped', { why: 'cancelled' });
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
        this.trouble.delete(accountId);
        this.faults.delete(accountId);
        ended(
          'job.complete',
          {
            via: 'page',
            pageLoads: outcome.pageLoads,
            ...(outcome.target.textBasis !== job.target.textBasis && {
              savedAs: outcome.target.textBasis,
            }),
            ...(outcome.target.section !== job.target.section && { renamed: true }),
          },
          'info',
          staged.id,
        );
      } catch (error) {
        if (staged) await this.deps.library.discard(staged).catch(() => {});
        if (cancelled() || controller.signal.aborted) {
          if (!cancelled()) store.requeue(job.id, 'Waiting in the queue.', undefined, true);
          ended(cancelled() ? 'job.stopped' : 'job.requeued', {
            why: cancelled() ? 'cancelled' : this.stopped ? 'closing' : 'interrupted',
          });
          this.deps.changed();
          if (this.stopped) return;
          continue;
        }
        if (error instanceof ReservedChapter || error instanceof DeletedChapter) {
          // Nothing to pull: the job is done, without a document, and says why. The page was read
          // as it should be, so it is not trouble with the site either.
          const deleted = error instanceof DeletedChapter;
          store.finish(job.id, 'complete', error.message);
          store.jobCheckpoint(job.id, deleted ? { deleted: true } : { reserved: true });
          this.trouble.delete(accountId);
          this.faults.delete(accountId);
          ended(deleted ? 'job.chapter_deleted' : 'job.reserved');
          this.deps.changed();
          continue;
        }
        if (error instanceof Halted || error instanceof TakenByUser) {
          // Pulling was stopped, or the user took this account's window. The job waits its turn again.
          store.requeue(job.id, 'Waiting in the queue.', undefined, true);
          ended(
            'job.requeued',
            error instanceof Halted
              ? { why: 'halted', halt: this.deps.sanitize(error) }
              : { why: 'taken_by_user' },
          );
          this.deps.changed();
          return;
        }
        let message = this.deps.sanitize(error);
        if (error instanceof DeferError) {
          store.requeue(
            job.id,
            'Waiting for the page-load limit to allow another page.',
            this.iso(error.until),
            true,
          );
          ended('job.requeued', {
            why: 'page_limit',
            until: this.iso(error.until),
            waitMs: Math.max(0, error.until - this.now()),
          });
          this.deps.changed();
          return;
        }
        let reason: BlockReason | undefined =
          error instanceof BlockedError
            ? error.reason
            : error instanceof VerificationError
              ? 'verification_failed'
              : undefined;
        const checkpoint = store.jobCheckpoint(job.id);
        /** What the page itself came to, before Claude was asked or a sign-in tried. */
        const pageOutcome = reason ?? (error instanceof Error ? error.name : 'unknown');
        // The kill switch: at the month's spending limit Claude is not asked, and the pull says so.
        const unasked =
          reason === 'not_found' || reason === 'layout_changed'
            ? this.deps.claudeStopped?.()
            : undefined;
        if (unasked) message += ' ' + unasked;
        if (!unasked && reason === 'not_found' && this.deps.findPage && !checkpoint.searched) {
          // The catalog and the numbering convention both missed. Let Claude search the contents once.
          store.jobCheckpoint(job.id, { searched: true });
          store.run(
            'UPDATE queue_jobs SET blocked_detail=?,updated_at=? WHERE id=?',
            'Asking Claude to find the page.',
            this.iso(),
            job.id,
          );
          this.deps.changed();
          let found: string | undefined;
          let cutShort = false;
          const searchFrom = clock.current;
          clock.move('claude_search');
          try {
            found = await this.deps.findPage(job, controller.signal);
          } catch (searchError) {
            cutShort = searchError instanceof Halted;
          }
          clock.move(searchFrom);
          if (cancelled()) {
            ended('job.stopped', { why: 'cancelled' });
            continue;
          }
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
            ended('job.complete', { via: 'fallback_nav', after: pageOutcome }, 'info', found);
            this.trouble.delete(accountId);
            this.deps.changed();
            continue;
          }
          // The limit was reached while it searched: the search did not run its course, and may
          // again once the user has raised the limit and retries the pull.
          const stoppedMeanwhile = this.deps.claudeStopped?.();
          if (stoppedMeanwhile) {
            store.jobCheckpoint(job.id, { searched: false });
            message += ' ' + stoppedMeanwhile;
          }
          const restarts = Number(checkpoint.searchRestarts ?? 0);
          if ((cutShort || controller.signal.aborted || !this.enabled()) && restarts < SEARCH_RESTARTS) {
            // The search did not run its course: the user took the window, pulling was stopped, or
            // the app is closing. That is not "not found". It is tried again when this job next runs.
            store.jobCheckpoint(job.id, { searched: false, searchRestarts: restarts + 1 });
            store.requeue(job.id, 'Waiting in the queue.', undefined, true);
            ended('job.requeued', { why: 'search_cut_short', restarts: restarts + 1 });
            this.deps.changed();
            if (this.stopped || !this.enabled()) return;
            continue;
          }
        }
        if (
          !unasked &&
          !this.deps.claudeStopped?.() &&
          (reason === 'not_found' || reason === 'layout_changed') &&
          this.deps.lookAtPage &&
          // A whole chapter cannot be pointed at within one look, and a page that read as far less
          // text than the saved pull would be refused again: neither is worth asking Claude for.
          job.target.scope !== 'chapter' &&
          !(error instanceof ShorterCapture) &&
          !store.jobCheckpoint(job.id).looked
        ) {
          // The reader could not place the section. Let Claude look at the page, once.
          store.jobCheckpoint(job.id, { looked: true });
          let found: string | undefined;
          let tried = false;
          const lookFrom = clock.current;
          clock.move('claude_look');
          try {
            if (this.deps.visualFallback?.()) {
              tried = true;
              store.run(
                'UPDATE queue_jobs SET blocked_detail=?,updated_at=? WHERE id=?',
                'Claude is looking at the page.',
                this.iso(),
                job.id,
              );
              this.deps.changed();
            }
            found = await this.deps.lookAtPage(job, controller.signal);
          } catch (lookError) {
            if (
              lookError instanceof Halted ||
              lookError instanceof TakenByUser ||
              controller.signal.aborted
            ) {
              // Cut short, not answered: it may look again when the job next runs.
              store.jobCheckpoint(job.id, { looked: false });
              if (!cancelled()) store.requeue(job.id, 'Waiting in the queue.', undefined, true);
              ended(cancelled() ? 'job.stopped' : 'job.requeued', {
                why: cancelled() ? 'cancelled' : 'look_cut_short',
              });
              this.deps.changed();
              return;
            }
            if (lookError instanceof BlockedError && stopsAccount.includes(lookError.reason)) {
              reason = lookError.reason;
              message = this.deps.sanitize(lookError);
            } else if (this.deps.claudeStopped?.()) {
              // The limit was reached while it looked. It may look again after a retry.
              store.jobCheckpoint(job.id, { looked: false });
              message += ' ' + this.deps.claudeStopped();
            } else
              message += ' Looking at the page did not find it either: ' + this.deps.sanitize(lookError);
          }
          clock.move(lookFrom);
          if (cancelled()) {
            ended('job.stopped', { why: 'cancelled' });
            continue;
          }
          if (found) {
            store.tx(() => {
              store.finish(
                job.id,
                'complete',
                completedPullDetail(store.summary(store.pullRow(found)), false),
                null,
                found,
              );
              store.jobNote(
                job.id,
                'Claude found this section on a screenshot of the page. The text was read from the page. Check where it starts and ends.',
              );
              const tree = JSON.parse(String(store.pullRow(found).tree_json));
              for (const linked of store.all('SELECT item_id FROM job_items WHERE job_id=?', job.id))
                expandReferences(store, String(linked.item_id), tree);
            });
            ended('job.complete', { via: 'visual', after: pageOutcome }, 'info', found);
            this.trouble.delete(accountId);
            this.deps.changed();
            continue;
          }
          if (!tried && this.deps.visualFallback && !this.deps.visualFallback())
            message +=
              ' In Settings, “Let Claude look at the page” lets Claude find a section like this one on a screenshot.';
        }
        if (reason === 'session_expired' && this.deps.signIn) {
          // The user saved this account's password so that a sign-out does not stop the work.
          store.run(
            'UPDATE queue_jobs SET blocked_detail=?,updated_at=? WHERE id=?',
            'Signing in again with the saved password.',
            this.iso(),
            job.id,
          );
          this.deps.changed();
          const signInFrom = clock.current;
          clock.move('signing_in');
          try {
            if (await this.deps.signIn(accountId, controller.signal)) {
              store.requeue(job.id, 'Signed in again. Waiting in the queue.', undefined, true);
              this.deps.log('queue', 'account.signed_in_again', {}, { accountId, jobId: job.id });
              ended('job.requeued', { why: 'signed_in_again' });
              this.deps.changed();
              continue;
            }
          } catch (signInError) {
            if (
              signInError instanceof Halted ||
              signInError instanceof TakenByUser ||
              controller.signal.aborted
            ) {
              if (!cancelled()) store.requeue(job.id, 'Waiting in the queue.', undefined, true);
              ended(cancelled() ? 'job.stopped' : 'job.requeued', {
                why: cancelled() ? 'cancelled' : 'sign_in_cut_short',
              });
              this.deps.changed();
              return;
            }
            // A human check stops the site. Anything else leaves the account needing a sign-in.
            const inner = signInError instanceof BlockedError ? signInError.reason : undefined;
            if (inner && stopsSite.includes(inner)) reason = inner;
            message =
              'Signing in with the saved password did not work. ' + this.deps.sanitize(signInError);
          }
          clock.move(signInFrom);
        }
        if (reason) {
          const stop = reason;
          store.tx(() => {
            store.finish(job.id, 'blocked', message + ' ' + action[stop], stop);
            if (stopsAccount.includes(reason))
              store.setAccountStatus(accountId, reason === 'session_expired' ? 'expired' : 'blocked');
            if (stopsSite.includes(reason)) this.setSitePaused(true);
          });
          ended(
            'job.blocked',
            {
              reason,
              ...(pageOutcome !== reason && { after: pageOutcome }),
              // Which check failed and where: block IDs, page numbers and character codes, no text.
              ...(error instanceof VerificationError && { checks: failedChecks(error.report) }),
              ...(error instanceof TextDiffers && { differs: error.where }),
              ...(error instanceof ShorterCapture && {
                lines: error.lines,
                savedLines: error.savedLines,
              }),
              ...(store.jobCheckpoint(job.id).searched === true && { searched: true }),
              ...(store.jobCheckpoint(job.id).looked === true && { looked: true }),
              ...((unasked || this.deps.claudeStopped?.()) && { claudeStopped: true }),
            },
            'warn',
          );
          this.deps.notify(
            reason === 'session_expired'
              ? 'Sign-in needed for ' + account.label
              : 'A pull needs your attention',
            '§ ' + job.target.section + ': ' + action[reason],
          );
          this.deps.changed();
          if (stopsAccount.includes(reason)) return;
          // A wrong section number says nothing about the site. Trouble reading pages does.
          if (!pageTrouble.includes(reason)) this.trouble.delete(accountId);
          else if (this.troubled(accountId, account.label)) return;
          continue;
        }
        // Only a network fault is tried again, after a delay. Anything else is a fault to look at.
        const current = store.job(job.id);
        const transient = error instanceof NetworkError;
        const retry = transient && current.attempt < (current.maxAttempts || 3);
        if (retry) {
          const wait = current.attempt <= 1 ? 30_000 : 120_000;
          store.requeue(
            job.id,
            'Network problem. Trying again shortly. ' + message,
            this.iso(this.now() + wait),
          );
        } else
          store.finish(
            job.id,
            'failed',
            transient
              ? message + ' ' + action.network
              : error instanceof PageTimeout
                ? // Not the connection and not a fault in the app: the page itself did not answer.
                  message +
                  ' Retry loads the page afresh. If it repeats, open the account window and look at the page.'
                : 'Unexpected problem. ' + message + ' Retry it, or export diagnostics if it repeats.',
            transient ? 'network' : null,
          );
        // A fault the app knows (the connection, a page that did not answer) names itself. Anything
        // else is a fault in the app: where it was thrown is what a developer needs.
        const known = transient || error instanceof PageTimeout;
        const facts = !known ? this.deps.facts?.(error) : undefined;
        ended(
          'job.error',
          {
            transient,
            retry,
            kind: error instanceof Error ? error.name : 'unknown',
            message: quietMessage(message),
            attempt: current.attempt,
            ...(facts?.at && { at: facts.at }),
          },
          known ? 'warn' : 'error',
        );
        this.deps.changed();
        if (transient ? this.faulted(accountId) : this.troubled(accountId, account.label)) return;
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
  /** Start no job while held. Releasing looks for work again. */
  hold(value: boolean) {
    this.held = value;
    if (!value) this.wake();
  }
  /** Abort every pull in flight and wait, up to `timeoutMs`, until none is running. */
  async settle(timeoutMs = 10_000) {
    for (const state of this.working.values()) state.controller?.abort();
    const end = Date.now() + timeoutMs;
    while (this.working.size && Date.now() < end)
      await new Promise((resolve) => setTimeout(resolve, 50));
    return this.working.size === 0;
  }
  async stop() {
    this.stopped = true;
    (this.deps.clearTimer ?? ((h) => clearTimeout(h as NodeJS.Timeout)))(this.wakeTimer);
    for (const state of this.working.values()) state.controller?.abort();
    for (let i = 0; i < 100 && this.working.size; i++)
      await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
