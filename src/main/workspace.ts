import { app, dialog, net, Notification, safeStorage, session, shell } from 'electron';
import fs from 'node:fs/promises';
import { existsSync, readFileSync, renameSync, writeFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import JSZip from 'jszip';
import { z } from 'zod';
import {
  createRuntime,
  effortFor,
  listModels,
  loadAgentAssets,
  type ModelRole,
  publicApiError,
  resolveModel,
  sanitizeError,
  type AgentAssets,
  type AgentRuntime,
} from '../agent';
import { type SpendState, spendState, spendStopMessage } from '../agent/budget';
import type { RunRecord } from '../agent/services';
import { ElectronViewDriver, pacedDriver, type SitePolicy } from '../browser/driver';
import { Pacing, systemClock, type Clock } from '../browser/pacing';
import { partitionFor } from '../browser/policy';
import { expandReferences, knownReferences } from '../db/xrefs';
import { Store, exactKey, now } from '../db/store';
import { derivePartialSection } from '../document/partial';
import { failedChecks, loadReference, sampleFile, validateTree, VerificationError } from '../document';
import { readOutline } from '../extract/page';
import { captureTarget, PullService, savedAs } from '../pull/pull-service';
import { Scheduler } from '../queue/scheduler';
import type {
  AgentRun,
  Bridge,
  HarvestChapter,
  HarvestRequest,
  CatalogCode,
  CatalogJurisdiction,
  Job,
  LibraryOutcome,
  Model,
  Plan,
  PlanItem,
  ScreenProblem,
  State,
  Target,
  UpdateCheck,
} from '../shared/bridge';
import {
  combineRequest,
  draft as draftSchema,
  harvestRequest,
  id,
  item,
  mergeSettings,
  plan as planSchema,
  runRequest,
  screenProblem,
  settingsPatch,
} from '../shared/validation';
import {
  BlockedError,
  Halted,
  NoSelection,
  SectionNotFound,
  TakenByUser,
  TextDiffers,
  type PageCtx,
  type SiteAdapter,
} from '../sites/adapter';
import { Catalog } from '../sites/catalog';
import { getSiteAdapter } from '../sites/registry';
import { createAgentServices } from './agent-services';
import { Library, type ReissueOutcome } from './library';
import type { CombinePreview, CombineResult } from '../shared/combine';
import { SitePasswords } from './site-passwords';
import { clientFor } from '../agent/client';
import { cannotLook, lookForSection, VISUAL_LIMITS, VisualGiveUp } from '../agent/visual';
import { holdsSecret } from '../agent/safety';
import {
  clearMarks,
  drawMarks,
  pinStart,
  scrollPage,
  selectToMark,
  type PageMark,
} from '../extract/marks';
import { chapterUrl, codeRootUrl } from '../sites/upcodes/urls';
import { chapterDesignation, reservedLabel } from '../shared/harvest';
import { notDevice } from '../shared/file-names';
import { stoppedRequestNote } from '../shared/pull-status';
import { pageSearchRequest } from '../shared/units';
import { componentNames, createLog, errorFacts, framesOf, quietMessage, type AppLog } from './log';
import { diagnosticsFiles, verifySummary } from './diagnostics';
import { parseExact } from './resolver';
import { wipeDataFolder } from './replace';
import { zipBundle, type BundleIndex } from './zip-bundle';
import { checkLatestRelease, releasePage, type ReleaseFetch } from './updates';

const SITE = 'upcodes';
const requiredLabel = z.string().trim().min(1).max(100);
/** The same page without its fragment: a fragment never changes which page is loaded. */
const withoutFragment = (value: string) => value.split('#')[0] ?? '';

export interface WorkspaceOptions {
  /** Time source for pacing. Tests pass a virtual clock. */
  clock?: Clock;
  notify?: (title: string, body: string) => void;
  assetsDir?: string;
  /** Tests pass a recorded Anthropic client. */
  clientFactory?: (key: string) => unknown;
  /** How often an open account window is checked for a completed sign-in. */
  signInPollMs?: number;
  /**
   * Whether the operating system can encrypt saved site passwords. Tests on a machine with no
   * keyring say yes, so the feature can be exercised; the app asks the operating system.
   */
  passwordEncryption?: () => Promise<boolean>;
  /**
   * Tests answer the update check themselves and record the page that would open. The app asks
   * GitHub with Electron's `net.fetch` and opens the page in the default browser.
   */
  releases?: { fetch: ReleaseFetch; open: (url: string) => Promise<void> };
}

export class Workspace implements Omit<Bridge, 'subscribe'> {
  readonly libraryService: Library;
  readonly driver: ElectronViewDriver;
  readonly pacing: Pacing;
  readonly siteCatalog: Catalog;
  readonly pulls: PullService;
  readonly scheduler: Scheduler;
  readonly log: AppLog;
  private adapter: SiteAdapter;
  private assets: AgentAssets;
  private runtime: AgentRuntime;
  private agent: ReturnType<typeof createAgentServices>;
  private memoryKey: string | undefined;
  private keyFile: string;
  readonly sitePasswords: SitePasswords;
  /** When each account was last signed in with its saved password. */
  private signedInAt = new Map<string, number>();
  private sampleTask: Promise<string> | null = null;
  private manual = new Set<string>();
  /** Accounts whose window the user opened. The queue leaves them alone until Done. */
  private browsing = new Set<string>();
  private watching = new Set<string>();
  /** Accounts whose watch window the user hid. It stays hidden until the option is set again. */
  private unwatched = new Set<string>();
  private timer?: NodeJS.Timeout;
  /** The queue's clock. Waits are shown against it, as the scheduler decides by it. */
  private clock: Clock;
  private lastHealthCheck = 0;
  /** The last update check this session. Nothing checks until the user asks. */
  private updateCheck?: UpdateCheck;
  private updateChecking?: Promise<UpdateCheck>;
  /** The combined PDF or folder written last, for Show in folder. Kept for this session only. */
  private combined?: { path: string; format: 'pdf' | 'folder' };
  /** When this session began, and the version that wrote the data folder before it, if another. */
  private startedAt = new Date().toISOString();
  private upgradedFrom?: string;
  /** Screen problems logged this session, by message, so a screen that fails on every frame is one line a minute. */
  private problems = new Map<string, number>();
  private problemCount = 0;
  constructor(
    readonly store: Store,
    private dataDir: string,
    private referenceDir: string,
    private changed: () => void,
    private options: WorkspaceOptions = {},
  ) {
    this.keyFile = path.join(dataDir, 'anthropic-key.bin');
    this.sitePasswords = new SitePasswords(
      path.join(dataDir, 'site-passwords'),
      options.passwordEncryption ?? (() => this.encryption()),
    );
    this.log = createLog(store);
    this.adapter = getSiteAdapter(SITE);
    this.libraryService = new Library(store, path.join(dataDir, 'artifacts'), app.getVersion());
    // Beside the compiled code in every layout: a checkout, a packaged app and a test run.
    this.assets = loadAgentAssets(options.assetsDir ?? path.resolve(__dirname, '../../assets'));
    this.driver = new ElectronViewDriver(() => this.adapter as SiteAdapter & SitePolicy);
    const clock = options.clock ?? systemClock;
    this.clock = clock;
    this.pacing = new Pacing(store, () => store.settings().pacing, clock, changed);
    this.siteCatalog = new Catalog(store);
    const label = (accountId: string) =>
      store.accounts().find((a) => a.id === accountId)?.label ?? 'Account';
    this.pulls = new PullService({
      library: this.libraryService,
      catalog: this.siteCatalog,
      driver: pacedDriver(this.driver, this.pacing, label, () => this.halted()),
      pacing: this.pacing,
      adapter: getSiteAdapter,
      log: (component, event, data, refs, level) => this.log(component, event, data, refs, level),
      userBrowsing: (accountId) => this.browsing.has(accountId),
      now: () => clock.now(),
    });
    this.scheduler = new Scheduler({
      store,
      library: this.libraryService,
      pulls: this.pulls,
      pacing: this.pacing,
      catalog: this.siteCatalog,
      adapter: getSiteAdapter,
      settings: () => store.settings(),
      loadedPage: (accountId) => this.driver.currentUrl(accountId),
      userBrowsing: (accountId) => this.browsing.has(accountId) || this.manual.has(accountId),
      notify: (title, body) => this.notify(title, body),
      changed,
      log: (component, event, data, refs, level) => this.log(component, event, data, refs, level),
      facts: errorFacts,
      sanitize: sanitizeError,
      now: () => clock.now(),
      started: (accountId) => {
        // Only on request: the user asked to watch pulls as they happen.
        if (!store.settings().showBrowser || this.unwatched.has(accountId)) return;
        if (this.driver.isWindowVisible(accountId)) return;
        // Show the window without loading anything: the pull's own paced page load fills it.
        void this.driver
          .show(accountId, label(accountId), undefined, false, false)
          .then(() =>
            this.driver.announce(
              accountId,
              'CodePull is pulling with this account. You can watch. Choose Done to hide this window.',
            ),
          )
          .catch(() => {});
      },
      findPage: (job, signal) => this.findPage(job, signal),
      lookAtPage: (job, signal) => this.lookAtPage(job, signal),
      visualFallback: () => store.settings().visualFallback,
      claudeStopped: () => this.claudeStopped(),
      signIn: (accountId, signal) => this.signInAgain(accountId, signal),
    });
    this.agent = createAgentServices({
      store,
      library: this.libraryService,
      catalog: this.siteCatalog,
      pulls: this.pulls,
      adapter: this.adapter,
      settings: () => store.settings(),
      blockAccount: (accountId, error) => this.applyBlock(accountId, error),
      wake: () => this.scheduler.wake(),
      changed,
      requestText: (runId) => store.runs.get(runId)?.request ?? '',
      halted: () => this.halted(),
      userBrowsing: (accountId) => this.browsing.has(accountId),
    });
    this.runtime = createRuntime({
      services: this.agent.services,
      runs: store.runs,
      settings: () => store.settings(),
      apiKey: () => this.apiKey(),
      siteNotes: () => this.assets.siteNotes,
      pricing: () => this.assets.pricing,
      // A saved site sign-in can never be part of a request to Claude.
      secrets: () => this.sitePasswords.values(),
      changed,
      clientFactory: options.clientFactory as never,
      assets: this.assets,
      models: () => store.models(),
      spend: () => this.spend(),
      logEvent: (event, data, refs, level) => this.log('claude', event, data, refs, level),
    });
    // Every saved pull, whatever saved it: what its checks came to, and how long they took.
    this.libraryService.onSaved = (staged, facts) =>
      this.log(
        'library',
        'pull.saved',
        {
          scope: staged.target.scope,
          textBasis: staged.target.textBasis,
          ms: staged.ms,
          lines: staged.capture.rawLines.length,
          ...facts,
          ...(staged.derivedFrom && { derived: true }),
          ...(staged.capture.review && { reviewPictures: staged.capture.review.flagged }),
          verify: verifySummary(staged.report),
        },
        {
          pullId: staged.id,
          ...(staged.accountId && { accountId: staged.accountId }),
          ...(staged.accountId &&
            this.scheduler.jobFor(staged.accountId) && {
              jobId: this.scheduler.jobFor(staged.accountId)!.jobId,
            }),
        },
      );
    this.driver.on({
      done: (accountId) => {
        if (this.scheduler.isWorking(accountId) && !this.browsing.has(accountId))
          this.unwatched.add(accountId);
        void this.accountDone(accountId).catch(() => {});
      },
      changed,
      controlled: (accountId) => !this.browsing.has(accountId),
      logged: (accountId, event, data, level) => {
        // A page load made for a queued pull names the pull, and the stage it was in: a load in
        // Claude's search or look is Claude's time, not the pull's own.
        const working = this.scheduler.jobFor(accountId);
        this.log(
          'site',
          event,
          { ...data, ...(working?.stage && { during: working.stage }) },
          { accountId, ...(working && { jobId: working.jobId }) },
          level,
        );
      },
    });
  }
  /** Begin background work: recover interrupted state and start the queue. */
  start() {
    const version = app.getVersion();
    const previous = this.store.get<string | undefined>('app_version', undefined);
    if (previous !== version) {
      if (previous) this.upgradedFrom = previous;
      this.store.set('app_version', version);
    }
    // The first line of every session: what is running, on what, and what the last one left.
    this.log('app', 'started', {
      version,
      adapter: this.adapter.version,
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      platform: process.platform + ' ' + process.arch,
      ...(this.upgradedFrom && { upgradedFrom: this.upgradedFrom }),
      ...this.store.opened,
      accounts: this.store.accounts().length,
      queued: this.store.jobs().filter((j) => j.status === 'queued').length,
      paused: this.store.get('paused', false),
      sitePaused: this.scheduler.sitePaused,
    });
    void this.libraryService.sweepOrphans().catch(() => {});
    void this.sitePasswords.load(this.store.accounts().map((a) => a.id)).catch(() => {});
    this.runtime.recover();
    this.scheduler.wake();
    this.timer = setInterval(() => this.housekeeping(), 60_000);
    this.timer.unref?.();
  }
  async stop() {
    this.log('app', 'stopping', {
      uptimeSeconds: Math.round((Date.now() - Date.parse(this.startedAt)) / 1000),
      working: this.scheduler.activeWorkers(),
      claudeRuns: this.runtime.active().length,
    });
    clearInterval(this.timer);
    this.driver.quitting = true;
    // The queue first: a job that is waiting on a search for its page goes back to the queue.
    await this.scheduler.stop();
    await this.runtime.stopAll();
    await this.agent.dispose();
    await this.closeAccountWindows();
  }
  /** Close every account window. None of them is the user's any more. */
  async closeAccountWindows() {
    this.browsing.clear();
    this.watching.clear();
    await this.driver.closeAll();
  }
  private housekeeping() {
    this.driver.sweep();
    this.scheduler.wake();
    // While an account has queued work and a page open, re-read its session about every half hour.
    if (Date.now() - this.lastHealthCheck < 30 * 60_000) return;
    this.lastHealthCheck = Date.now();
    for (const accountId of this.store.runnableAccounts()) {
      if (
        !this.driver.has(accountId) ||
        this.scheduler.isWorking(accountId) ||
        this.browsing.has(accountId)
      )
        continue;
      void this.adapter
        .checkSession(this.ctx(accountId))
        .then((s) => {
          if (s.state !== 'signed_out') return;
          this.store.session(accountId, s.state, s.reason);
          this.store.setAccountStatus(accountId, 'expired');
          this.notify('Sign-in needed', 'Sign in again to continue pulling with this account.');
          this.changed();
        })
        .catch(() => {});
    }
  }
  /**
   * A bounded Claude run for a section the catalog could not place: search the code's contents,
   * confirm the page, pull and save. Returns the saved pull when it is the unit that was asked for.
   */
  private async findPage(job: Job, signal: AbortSignal): Promise<string | undefined> {
    if (!(await this.apiKey())) return;
    const model = this.modelFor('agent');
    if (!model || this.spend().reached) return;
    const t = job.target;
    const { runId, done } = this.runtime.start({
      kind: 'fallback_nav',
      // Names the unit and its scope: a whole chapter is not a section with the chapter's number.
      userText: pageSearchRequest(t),
      options: { accountId: job.accountId, includeDocx: false, forceRefresh: true },
      model,
      jobId: job.id,
    });
    this.log('queue', 'fallback_nav.started', { model }, { jobId: job.id, runId });
    const halt = () => this.runtime.stop(runId);
    signal.addEventListener('abort', halt, { once: true });
    if (signal.aborted) halt();
    const began = Date.now();
    let outcome = 'not_found';
    try {
      const run = await done;
      outcome =
        run.status === 'awaiting_user'
          ? 'run_limit'
          : run.status === 'cancelled'
            ? 'cut_short'
            : outcome;
      // Nobody is watching this run, so a question about its limits is answered with "stop".
      // Reaching a limit is an answer of its own: the search ran and did not find the page.
      if (run.status === 'awaiting_user') this.runtime.stop(runId);
      // Stopped from outside before it finished: the app is closing, or the search was halted.
      else if (run.status === 'cancelled') throw new Halted('The search for the page was cut short.');
      for (const pullId of run.result.pullIds) {
        const row = this.store.one("SELECT * FROM pulls WHERE id=? AND status='active'", pullId);
        // A model-text request whose page's banner did not say so is saved as adopted text.
        if (row && exactKey(this.store.summary(row).target) === exactKey(t)) {
          outcome = 'found';
          return pullId;
        }
      }
      if (run.result.pullIds.length) outcome = 'saved_another_unit';
    } catch (error) {
      if (!(error instanceof Halted)) outcome = 'error';
      throw error;
    } finally {
      signal.removeEventListener('abort', halt);
      this.agent.forgetRun(runId);
      this.log(
        'queue',
        'fallback_nav.ended',
        { outcome, ms: Date.now() - began },
        { jobId: job.id, accountId: job.accountId, runId },
        outcome === 'found' ? 'info' : 'warn',
      );
    }
    return;
  }
  /**
   * The screenshot fallback, unless the user turned it off: Claude looks at the page and points to
   * where the section starts and ends; CodePull reads the text from the page between those points,
   * checks it like any capture, and saves it marked for review. Returns the saved pull, or nothing
   * when the fallback is off or cannot run. Throws why it did not find the section.
   */
  private async lookAtPage(job: Job, signal: AbortSignal): Promise<string | undefined> {
    const settings = this.store.settings();
    if (!settings.visualFallback) return;
    const key = await this.apiKey();
    const modelId = this.modelFor('agent');
    const model = this.store.models().find((m) => m.id === modelId);
    if (!key || !model || this.spend().reached) return;
    const accountId = job.accountId;
    const account = this.store.account(accountId);
    const t = captureTarget(job.target);
    // Before a run is recorded or a page loaded: a unit that cannot be looked for is not looked for.
    const never = cannotLook(t);
    if (never) throw new BlockedError('layout_changed', never);
    const open = this.adapter.parseViewerURL(this.driver.currentUrl(accountId));
    const start =
      open && open.jurisdiction === t.jurisdiction && open.codeId === t.codeId
        ? open.chapterUrl
        : (this.adapter.resolveUrl(t, this.siteCatalog.view(SITE, t.jurisdiction, t.codeId))[0]
            ?.chapterUrl ?? codeRootUrl(t.jurisdiction, t.codeId));
    const at = now();
    const run: RunRecord = {
      id: randomUUID(),
      kind: 'fallback_nav',
      status: 'running',
      request: 'Look at the page for § ' + t.section + ' of ' + t.codeId + ' ' + t.edition,
      model: model.id,
      messages: [],
      log: [{ at, text: 'Claude is looking at the page for § ' + t.section + '.' }],
      result: { pullIds: [], jobIds: [job.id] },
      options: { accountId, includeDocx: false, forceRefresh: true },
      usage: { iterations: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, estCostUsd: 0 },
      jobId: job.id,
      promptHash: 'visual',
      createdAt: at,
      updatedAt: at,
    };
    this.store.runs.create(run);
    const save = (status: RunRecord['status'], summary?: string) => {
      run.status = status;
      run.summary = summary;
      run.updatedAt = now();
      this.store.runs.save(run);
      this.changed();
    };
    const refs = { jobId: job.id, accountId, runId: run.id };
    const effort = effortFor(model, this.assets.modelDefaults.look.effort);
    this.log('queue', 'visual.started', { model: model.id, ...(effort && { effort }) }, refs);
    const began = Date.now();
    /** What the look cost and how long it took, for its last line. */
    const spent = () => ({
      ms: Date.now() - began,
      steps: run.usage.iterations,
      tokens: { input: run.usage.input, output: run.usage.output, cacheRead: run.usage.cacheRead },
      costUsd: Math.round(run.usage.estCostUsd * 10_000) / 10_000,
    });
    const note = 'CodePull is looking at this page with Claude to find § ' + t.section + '.';
    const settle = () => new Promise((resolve) => setTimeout(resolve, 400));
    try {
      const capture = await this.pulls.onPage(accountId, signal, async (ctx) => {
        const load = async (url: string) => {
          const loaded = await ctx.driver.open(accountId, url, { signal: ctx.signal });
          const stop = await this.adapter.detectBlocked(ctx);
          if (stop) throw new BlockedError(stop.reason, stop.detail);
          if (loaded.status >= 400)
            throw new BlockedError('not_found', 'The page Claude looked for did not load.');
          await settle();
        };
        if (withoutFragment(this.driver.currentUrl(accountId)) !== start) await load(start);
        return lookForSection({
          client:
            (this.options.clientFactory as ((k: string) => never) | undefined)?.(key) ?? clientFor(key),
          model: model.id,
          modelInfo: model,
          effort,
          spend: () => this.spend(),
          secrets: [key, ...this.sitePasswords.values()],
          pricing: this.assets.pricing,
          target: t,
          codeName: t.codeId + ' ' + t.edition + ' (' + t.jurisdiction + ')',
          permitted: (href) => this.adapter.permittedAutomated(withoutFragment(href)),
          signal: ctx.signal,
          progress: (line) => {
            run.log.push({ at: now(), text: line });
            save('running');
          },
          usage: (total) => {
            run.usage = total;
            save('running');
          },
          step: (facts) => this.log('claude', 'look.step', facts, refs),
          page: {
            marks: () => ctx.driver.evaluate<PageMark[]>(accountId, drawMarks, [VISUAL_LIMITS.marks]),
            screenshot: () => this.driver.look(accountId, note),
            clearMarks: async () => {
              await ctx.driver.evaluate(accountId, clearMarks).catch(() => {});
            },
            open: async (href) => {
              const url = withoutFragment(href);
              if (!this.adapter.permittedAutomated(url)) return false;
              await load(url);
              return true;
            },
            scroll: async (direction) => {
              const { moved } = await ctx.driver.evaluate<{ moved: boolean }>(accountId, scrollPage, [
                direction,
              ]);
              await settle();
              return moved;
            },
            pinStart: (mark) => ctx.driver.evaluate<boolean>(accountId, pinStart, [mark]),
            selectTo: async (mark, include) =>
              (await ctx.driver.evaluate<{ ok: boolean }>(accountId, selectToMark, [mark, include])).ok,
            capture: async () => {
              // The reader checks that the selection starts at the requested unit, for every scope,
              // exactly as for a capture by hand.
              const read = await this.adapter.captureSelection(ctx, t);
              // Claude chose where it starts and ends. That is for a person to check.
              read.tree.meta.heuristicsUsed = ['visual_section_boundary'];
              return read;
            },
          },
        });
      });
      this.pulls.learn(SITE, this.adapter, this.driver.currentUrl(accountId), capture);
      const saved = savedAs(job.target, capture);
      // Saved as a pull from the queue is: the adapter that read the page is recorded, and the
      // documents follow the user's setting for the adopting-agency table. Claude chose where the
      // text starts and ends, so a capture far shorter than the saved pull is refused, as the
      // queue's own is.
      const pullId = await this.libraryService.publish(
        { ...capture, note: saved.note },
        saved.target,
        accountId,
        account.label,
        false,
        {
          adapterVersion: this.adapter.version,
          includeAdoptionTable: settings.includeAdoptionTable,
        },
      );
      run.result.pullIds = [pullId];
      run.log.push({
        at: now(),
        text: 'Read § ' + t.section + ' from the page and saved it for review.',
      });
      save(
        'complete',
        '§ ' + t.section + ' was found on a screenshot, read from the page and saved for review.',
      );
      this.log('queue', 'visual.complete', spent(), refs);
      return pullId;
    } catch (error) {
      const cut = error instanceof Halted || error instanceof TakenByUser || signal.aborted;
      run.log.push({ at: now(), text: cut ? 'Stopped.' : sanitizeError(error) });
      save(cut ? 'cancelled' : 'failed', cut ? undefined : sanitizeError(error));
      this.log(
        'queue',
        'visual.failed',
        {
          cut,
          code:
            error instanceof VisualGiveUp
              ? error.code
              : error instanceof BlockedError
                ? error.reason
                : error instanceof Error
                  ? error.name
                  : 'unknown',
          ...spent(),
        },
        refs,
        cut ? 'info' : 'warn',
      );
      throw error;
    } finally {
      this.driver.stopLooking(accountId);
    }
  }
  /**
   * While the user has an account window open, read the session every two seconds and say when
   * sign-in is confirmed. Only the code site's own pages are read: a third-party sign-in page is
   * left alone.
   */
  private watchSignIn(accountId: string) {
    if (this.watching.has(accountId)) return;
    this.watching.add(accountId);
    let confirmed = 0;
    const timer = setInterval(() => {
      if (!this.browsing.has(accountId) || !this.driver.has(accountId)) {
        this.watching.delete(accountId);
        return clearInterval(timer);
      }
      let host = '';
      try {
        host = new URL(this.driver.currentUrl(accountId)).hostname;
      } catch {
        // No page yet.
      }
      // A page that is read in is checked even while its pictures are still arriving: a page
      // whose loading never quite ends would otherwise never be checked at all.
      if (!this.adapter.allowedHosts.includes(host) || !this.driver.pageReady(accountId)) {
        confirmed = 0;
        return;
      }
      void this.adapter
        .checkSession(this.ctx(accountId))
        .then((s) => {
          confirmed = s.state === 'signed_in' ? confirmed + 1 : 0;
          if (confirmed !== 2 || !this.browsing.has(accountId)) return;
          this.store.session(accountId, s.state, s.reason);
          this.driver.announce(accountId, 'Signed in. Choose Done to return to CodePull.');
          this.log('site', 'session.confirmed', {}, { accountId });
          this.changed();
        })
        .catch(() => {});
    }, this.options.signInPollMs ?? 2000);
    timer.unref?.();
  }
  private notify(title: string, body: string) {
    // A notice may name an account ("Sign-in needed for …"). The log says which kind it was.
    let logged = title;
    for (const a of this.store.accounts()) if (a.label) logged = logged.split(a.label).join('[account]');
    this.log('app', 'notice', { title: logged });
    if (this.options.notify) return this.options.notify(title, body);
    try {
      if (Notification.isSupported()) new Notification({ title, body: body.slice(0, 240) }).show();
    } catch {
      // The in-app banner carries the same message.
    }
  }
  private ctx(accountId: string, signal?: AbortSignal): PageCtx {
    return {
      driver: pacedDriver(this.driver, this.pacing, () => 'Account'),
      accountId,
      signal,
      log: (event, data) => this.log('site', event, data, { accountId }),
    };
  }
  /** Record a stop state on the account. Shared by the queue's rules and Claude's tools. */
  private applyBlock(accountId: string, error: BlockedError, signInFirst = true) {
    const account = this.store.accounts().find((a) => a.id === accountId);
    if (!account) return;
    if (signInFirst && error.reason === 'session_expired' && this.sitePasswords.has(accountId)) {
      // Claude's tool hit the sign-out. Sign in with the saved password; stop only if that fails.
      this.log('site', 'blocked', { reason: error.reason }, { accountId }, 'warn');
      void this.signInAgain(accountId)
        .then(() => this.scheduler.wake())
        .catch((failure) => {
          if (failure instanceof Halted || failure instanceof TakenByUser) return;
          this.applyBlock(
            accountId,
            failure instanceof BlockedError && failure.reason !== 'session_expired'
              ? failure
              : new BlockedError(
                  'session_expired',
                  'Signing in with the saved password did not work. ' + sanitizeError(failure),
                ),
            false,
          );
        });
      return;
    }
    if (['session_expired', 'paywall', 'challenge', 'rate_limited'].includes(error.reason)) {
      this.store.setAccountStatus(accountId, error.reason === 'session_expired' ? 'expired' : 'blocked');
      this.notify(
        error.reason === 'session_expired'
          ? 'Sign-in needed for ' + account.label
          : account.label + ' was stopped',
        error.message,
      );
    }
    if (error.reason === 'challenge' || error.reason === 'rate_limited')
      this.scheduler.setSitePaused(true);
    this.log('site', 'blocked', { reason: error.reason }, { accountId }, 'warn');
    this.changed();
  }
  private async encryption() {
    return (
      (await safeStorage.isAsyncEncryptionAvailable()) &&
      (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text')
    );
  }
  private async apiKey() {
    if (this.memoryKey) return this.memoryKey;
    if (existsSync(this.keyFile) && (await this.encryption()))
      return (await safeStorage.decryptStringAsync(readFileSync(this.keyFile))).result;
    return undefined;
  }
  private runView(r: RunRecord, dismissed = new Set<string>()): AgentRun {
    return {
      id: r.id,
      kind: r.kind,
      status: r.status,
      request: r.request,
      log: r.log.slice(-60),
      question: r.question,
      summary: r.summary,
      planId: r.result.planId,
      pullIds: r.result.pullIds,
      jobIds: r.result.jobIds,
      usage: r.usage,
      model: r.model,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      dismissed: dismissed.has(r.id),
    };
  }
  /**
   * The first day of the month now (UTC), as the start of what the spending limit counts. By the
   * same clock that dates each run, so a run always falls in the month it was begun in.
   */
  private monthStart() {
    return now().slice(0, 7) + '-01';
  }
  /**
   * The month's estimated Claude cost against the user's limit. Read before every call to Claude,
   * by every kind of work: while `reached` is true nothing is sent.
   */
  private spend(): SpendState {
    return spendState(
      this.store.monthSpend(this.monthStart()).estCostUsd,
      this.store.settings().spendLimitUsd,
    );
  }
  /** Why nothing may call Claude now, when the month's spending limit is reached. */
  private claudeStopped(): string | undefined {
    const spend = this.spend();
    return spend.reached ? spendStopMessage(spend) : undefined;
  }
  private freshened = false;
  /**
   * A model list saved by a version that did not record effort levels is read once more from
   * Anthropic, right before a request that is about to call it anyway. Without the levels a plan
   * would run at a lower effort than the model offers. Quiet: on any failure the saved list stays.
   */
  private async freshenModels() {
    // Once for each start of the app: a model that reports no levels would ask every time.
    if (this.freshened || !this.store.models().some((m) => m.effort && !m.efforts?.length)) return;
    this.freshened = true;
    try {
      await this.key('models');
    } catch {
      // The request goes on with the list as saved.
    }
  }
  /** The model a kind of work uses: the user's pick, or the automatic choice. Empty when none. */
  private modelFor(role: ModelRole): string {
    const settings = this.store.settings();
    return resolveModel(
      role,
      role === 'planner' ? settings.plannerModel : settings.model,
      this.store.models(),
      this.assets.modelDefaults,
    );
  }
  async state(): Promise<State> {
    const usage = this.store.monthSpend(this.monthStart());
    const settings = this.store.settings();
    const models = this.store.models();
    const hasKey = !!(this.memoryKey || existsSync(this.keyFile));
    const model = this.modelFor('agent');
    const spend = this.spend();
    const automatic = (role: ModelRole) => resolveModel(role, '', models, this.assets.modelDefaults);
    return {
      accounts: this.store.accounts().map((a) => ({
        ...a,
        windowOpen: this.driver.isWindowVisible(a.id),
        working: this.scheduler.isWorking(a.id),
        pace: this.pacing.snapshot(a.id),
        autoSignedInAt: this.signedInAt.has(a.id)
          ? new Date(this.signedInAt.get(a.id)!).toISOString()
          : undefined,
      })),
      jobs: this.store.jobs(new Date(this.clock.now()).toISOString()),
      plans: this.store.plans(),
      pulls: this.store.pulls(),
      trash: this.store.trash(),
      settings,
      paused: this.store.get('paused', false),
      models,
      hasKey,
      keyStorage: (await this.encryption()) ? 'OS-encrypted storage' : 'Memory for this session',
      usage,
      claude: {
        model,
        plannerModel: this.modelFor('planner'),
        automatic: { model: automatic('agent'), plannerModel: automatic('planner') },
        prices: Object.fromEntries(
          models
            .filter((m) => Object.hasOwn(this.assets.pricing, m.id))
            .map((m) => [m.id, this.assets.pricing[m.id]!]),
        ),
        // The same conditions `findPage` and `lookAtPage` check before they call Claude.
        available: hasKey && !!model && !spend.reached,
        spend,
        history: this.store.claudeHistory(),
      },
      version: app.getVersion(),
      update: this.updateCheck,
      sampleAvailable: true,
      runs: (() => {
        const dismissed = this.store.dismissedRuns();
        // The newest 12, and every run still working or waiting for an answer, whatever its age:
        // the queue's own runs must never push a question out of sight.
        return this.store.shownRuns(12).map((r) => this.runView(r, dismissed));
      })(),
      automation: {
        sitePaused: this.scheduler.sitePaused,
        activeWorkers: this.scheduler.activeWorkers(),
        adapterVersion: this.adapter.version,
      },
    };
  }
  async key(action: 'set' | 'remove' | 'models', value?: string) {
    z.enum(['set', 'remove', 'models']).parse(action);
    if (action === 'remove') {
      rmSync(this.keyFile, { force: true });
      this.memoryKey = undefined;
      this.store.setModels([]);
      this.changed();
      return;
    }
    const key =
      action === 'set' ? z.string().trim().min(16).max(1024).parse(value) : await this.apiKey();
    if (!key) throw Error('Enter an Anthropic API key first.');
    let models: Model[];
    try {
      models = await listModels(key, this.options.clientFactory as never);
    } catch (e) {
      throw publicApiError(e);
    }
    if (!models.length) {
      if (action === 'models') {
        this.store.setModels([]);
        this.changed();
      }
      throw Error('This key cannot see any Claude model. Check the key and its workspace.');
    }
    if (action === 'set') {
      if (await this.encryption()) {
        const tmp = this.keyFile + '.' + randomUUID();
        try {
          writeFileSync(tmp, await safeStorage.encryptStringAsync(key), { mode: 0o600 });
          renameSync(tmp, this.keyFile);
        } finally {
          rmSync(tmp, { force: true });
        }
        this.memoryKey = undefined;
      } else this.memoryKey = key;
    }
    this.store.setModels(models);
    this.changed();
  }
  async settings(patch: Parameters<Bridge['settings']>[0]) {
    const values = settingsPatch.parse(patch);
    const models = this.store.models();
    // An empty pick is the automatic choice.
    for (const model of [values.model, values.plannerModel])
      if (model && !models.some((m) => m.id === model)) throw Error('Select a model your key can use.');
    this.store.set('preferences', mergeSettings(this.store.settings(), values));
    this.log('app', 'settings.saved', { keys: Object.keys(values) });
    if (values.showBrowser !== undefined) this.unwatched.clear();
    this.scheduler.wake();
    this.changed();
  }
  /** Stop every pull in flight. Each returns to the queue for the same account. */
  private haltWorkers() {
    for (const a of this.store.accounts()) this.scheduler.interrupt(a.id);
  }
  /**
   * Why app code may not load a page right now, if it may not. One answer for the queue, Claude's
   * tools and catalog reads, checked again under every automated page load.
   */
  private halted(): string | undefined {
    if (this.scheduler.sitePaused)
      return 'Pulling is paused for every account: the site asked for a human check or asked CodePull to slow down. The user must resume it.';
    if (this.store.get('paused', false)) return 'Pulling is paused. The user must resume the queue.';
    return undefined;
  }
  /** The user is taking an account's window: nothing else may use its page until they are done. */
  private yieldTo(accountId: string) {
    this.browsing.add(accountId);
    this.scheduler.interrupt(accountId);
    this.pulls.interrupt(accountId);
  }
  private resolver() {
    return { catalog: this.siteCatalog, store: this.store, adapter: this.adapter };
  }
  /** A draft for one exact target. No model and no page load. */
  private explicitPlan(
    target: Target,
    request: string,
    accountId: string,
    includeDocx: boolean,
    forceRefresh: boolean,
    sourceUrl?: string,
    previous?: Plan,
  ): Plan {
    return {
      id: previous?.id ?? randomUUID(),
      title: 'Section ' + target.section + ' · ' + target.edition,
      request,
      createdAt: previous?.createdAt ?? now(),
      status: 'draft',
      mode: 'quick',
      maxXrefDepth: previous?.maxXrefDepth ?? 0,
      maxXrefTotal: previous?.maxXrefTotal,
      reviewedReferenceKeys: previous?.reviewedReferenceKeys,
      accountId,
      includeDocx,
      facts: [],
      questions: [],
      items: [
        {
          ...target,
          id: randomUUID(),
          reason: 'Requested section',
          included: true,
          forceRefresh,
          sourceUrl,
          origin: 'user',
        },
      ],
    };
  }
  /**
   * Read a code's contents for a whole-code draft: one page load, on the same terms as the queue's.
   * An account that is stopped or signed out loads nothing until the user has dealt with it, and a
   * stop met on the way is a stop on the account, as it is for a pull.
   */
  private async readContentsFor(
    account: { id: string; label: string; status: string },
    jurisdiction: string,
    codeId: string,
  ) {
    if (['needs_login', 'expired', 'blocked'].includes(account.status))
      throw Error(
        account.label +
          ' is stopped or signed out, so CodePull did not read the contents with it. Sign in or resume it in Accounts, then try again.',
      );
    try {
      return await this.pulls.readContents(account.id, jurisdiction, codeId);
    } catch (e) {
      if (e instanceof BlockedError) this.applyBlock(account.id, e);
      throw e;
    } finally {
      this.changed();
    }
  }
  /**
   * Draft a plan for a whole code: its contents (the saved list when it is less than a week old,
   * otherwise one paced page load), then one item per chapter and appendix, in order. A chapter
   * the contents print as reserved, or strike through as deleted from the code the jurisdiction
   * adopted, gets no item and no page load. Nothing is pulled until the user
   * approves the plan, which shows how many page loads it takes and roughly how long.
   */
  async harvest(input: HarvestRequest): Promise<Plan> {
    const req = harvestRequest.parse(input);
    const account = this.store.account(req.accountId);
    const saved = this.siteCatalog.facts('upcodes', req.jurisdiction, req.codeId);
    // The whole listing, entries without a page included. One saved before CodePull kept that is
    // read again.
    const toc =
      saved?.complete && !saved.stale && saved.listing?.length
        ? saved.listing
        : await this.readContentsFor(account, req.jurisdiction, req.codeId);
    if (!toc.some((c) => !c.unlinked))
      throw Error('The contents of this code list no chapters. Check the code and the jurisdiction.');
    const chapters: HarvestChapter[] = [];
    const items: PlanItem[] = [];
    for (const chapter of toc.slice(0, 400)) {
      // Listed with no page: the site does not host it. It is recorded as a gap and never loaded.
      if (chapter.unlinked) {
        chapters.push({
          designation: chapter.n.slice(0, 24),
          title: chapter.title.slice(0, 200),
          url: codeRootUrl(req.jurisdiction, req.codeId),
          contents: 'gap',
          unlinked: true,
        });
        continue;
      }
      const url = chapterUrl(req.jurisdiction, req.codeId, chapter);
      const designation = chapterDesignation(chapter.title, chapter.n);
      const contents = reservedLabel(chapter.title)
        ? 'reserved'
        : chapter.deleted
          ? 'deleted'
          : designation
            ? 'text'
            : 'gap';
      const itemId = contents === 'text' ? randomUUID() : undefined;
      if (itemId)
        items.push({
          id: itemId,
          jurisdiction: req.jurisdiction,
          codeId: req.codeId,
          edition: req.edition,
          section: designation!,
          scope: 'chapter',
          textBasis: req.textBasis,
          reason: 'Whole code: ' + chapter.title.slice(0, 160),
          included: true,
          forceRefresh: false,
          sourceUrl: url,
          origin: 'user',
        });
      chapters.push({
        ...(designation && { designation }),
        title: chapter.title.slice(0, 200),
        url,
        contents,
        ...(itemId && { itemId }),
      });
    }
    const code = this.siteCatalog.code('upcodes', req.jurisdiction, req.codeId);
    const plan: Plan = {
      id: randomUUID(),
      title: 'Whole code: ' + (code?.title ?? req.codeId),
      mode: 'quick',
      request: '',
      status: 'draft',
      createdAt: now(),
      accountId: req.accountId,
      items,
      facts: [],
      questions: [],
      includeDocx: req.includeDocx,
      // Everything a chapter refers to is in the code being pulled. References are not followed.
      maxXrefDepth: 0,
      harvest: {
        jurisdiction: req.jurisdiction,
        codeId: req.codeId,
        edition: req.edition,
        readAt: now(),
        chapters,
      },
    };
    this.store.tx(() => this.store.writeDraft(plan, true));
    this.log('queue', 'harvest.drafted', {
      chapters: chapters.length,
      reserved: chapters.filter((c) => c.contents === 'reserved').length,
      deleted: chapters.filter((c) => c.contents === 'deleted').length,
      unlinked: chapters.filter((c) => c.unlinked).length,
      // Listed with a page, but with no designation CodePull can name: no item, nothing pulled.
      unplaced: chapters.filter((c) => c.contents === 'gap' && !c.unlinked).length,
      items: items.length,
    });
    this.changed();
    return this.store.plan(plan.id);
  }
  async draft(input: Parameters<Bridge['draft']>[0]) {
    const req = draftSchema.parse(input);
    const previous = req.previousPlanId ? this.store.plan(req.previousPlanId) : undefined;
    if (previous && previous.status !== 'draft') throw Error('Only a draft can be revised.');
    const exact = req.target
      ? { target: req.target, sourceUrl: req.sourceUrl }
      : parseExact(req.request, this.resolver());
    if (!exact)
      throw Error(
        'This request needs Claude to work out the code and section. Choose Start, or enter the exact section.',
      );
    const plan = this.explicitPlan(
      exact.target,
      req.request,
      req.accountId,
      req.includeDocx,
      req.forceRefresh,
      req.sourceUrl ?? exact.sourceUrl,
      previous,
    );
    this.store.tx(() => this.store.writeDraft(plan, !previous));
    this.changed();
    return plan;
  }
  async stopDraft() {}
  async startRun(input: Parameters<Bridge['startRun']>[0]): Promise<string> {
    const req = runRequest.parse(input);
    if (!req.request && !req.target) throw Error('Enter a request or project description.');
    const options = {
      accountId: req.accountId || undefined,
      includeDocx: req.includeDocx,
      forceRefresh: req.forceRefresh,
      sourceUrl: req.sourceUrl,
      previousPlanId: req.previousPlanId,
    };
    const exact =
      req.target && req.mode === 'quick'
        ? { target: req.target, sourceUrl: req.sourceUrl }
        : req.mode === 'quick'
          ? parseExact(req.request, this.resolver())
          : undefined;
    if (exact) {
      // The fast path: an exact request is queued by code alone.
      if (!req.accountId) throw Error('Choose a source account.');
      const plan = this.explicitPlan(
        exact.target,
        req.request,
        req.accountId,
        req.includeDocx,
        req.forceRefresh,
        req.sourceUrl ?? exact.sourceUrl,
      );
      this.store.tx(() => this.store.writeDraft(plan, true));
      this.store.approve(plan);
      const jobs = this.store.jobs().filter((j) => j.planId === plan.id);
      const cached = jobs.filter((j) => j.fromCache);
      const at = now();
      const t = exact.target;
      // The queue holds one open job for a pull. When that job had stopped, this request joined
      // it and nothing runs until the user retries it: say that, not "Queued".
      const stopped = cached.length ? undefined : jobs.find((j) => j.status === 'blocked');
      const stoppedNote = stopped && stoppedRequestNote(t, stopped);
      const run: RunRecord = {
        id: randomUUID(),
        kind: 'request',
        status: 'complete',
        request: req.request || t.codeId + ' ' + t.edition + ' § ' + t.section,
        model: '',
        messages: [],
        log: [
          {
            at,
            text:
              'Resolved without Claude: ' + t.codeId + ' § ' + t.section + ' (' + t.jurisdiction + ').',
          },
          ...(stoppedNote
            ? stoppedNote.lines.map((text) => ({ at, text }))
            : [
                {
                  at,
                  text: cached.length
                    ? 'Already in the library. No page was loaded.'
                    : 'Queued. The pull runs at a human pace.',
                },
              ]),
        ],
        summary: stoppedNote
          ? stoppedNote.summary
          : cached.length
            ? '§ ' + t.section + ' is already in your library.'
            : '§ ' + t.section + ' is in the pull queue.',
        result: {
          planId: plan.id,
          pullIds: jobs.flatMap((j) => (j.pullId ? [j.pullId] : [])),
          jobIds: jobs.filter((j) => !j.fromCache).map((j) => j.id),
        },
        options,
        usage: { iterations: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, estCostUsd: 0 },
        promptHash: '',
        createdAt: at,
        updatedAt: at,
      };
      this.store.runs.create(run);
      this.scheduler.wake();
      this.changed();
      return run.id;
    }
    if (!(await this.apiKey()))
      throw Error('Add your Anthropic API key in Settings, or enter an exact section.');
    await this.freshenModels();
    const model = this.modelFor(req.mode === 'project' ? 'planner' : 'agent');
    if (!model)
      throw Error('No Claude model is available to your API key. Choose Refresh models in Settings.');
    const stopped = this.claudeStopped();
    if (stopped) throw Error(stopped);
    const previous = req.previousPlanId ? this.store.plan(req.previousPlanId) : undefined;
    if (previous && previous.status !== 'draft') throw Error('Only a draft can be revised.');
    const { runId, done } = this.runtime.start({
      kind: req.mode === 'project' ? 'project_plan' : 'request',
      userText: req.request,
      context: previous
        ? {
            corrected_facts: previous.facts,
            answered_questions: previous.questions,
            previous_plan_id: previous.id,
          }
        : undefined,
      options,
      model,
    });
    if (previous) this.agent.seedPlan(runId, previous.id);
    this.follow(runId, done);
    this.changed();
    return runId;
  }
  /**
   * Follow a run to its next stop. A run that pauses for an answer keeps the facts and plan it has
   * gathered; they are dropped only when it ends.
   */
  private follow(runId: string, done: Promise<RunRecord>) {
    void done
      .then(
        (run) => run.status,
        () => undefined,
      )
      .then((status) => {
        if (status !== 'awaiting_user') this.agent.forgetRun(runId);
        this.scheduler.wake();
        this.changed();
      });
  }
  async answerRun(runId: string, answer: string) {
    const text = z.string().trim().min(1).max(2000).parse(answer);
    const { done } = this.runtime.answer(id.parse(runId), text);
    this.follow(runId, done);
    this.changed();
  }
  async stopRun(runId: string) {
    this.runtime.stop(id.parse(runId));
    // A run stopped while it waited for an answer has no loop left to end it.
    if (this.store.runs.get(runId)?.status !== 'running') this.agent.forgetRun(runId);
    this.changed();
  }
  stopAllDrafts() {
    if (!this.runtime.active().length) return;
    return this.runtime.stopAll();
  }
  /**
   * A plan's title, facts, questions and reasons are typed by the user and may be sent to Claude
   * by a re-plan. A credential among them is refused before it is stored (rule 5), not only when
   * a run would send it.
   */
  private refuseCredentials(plan: Plan) {
    const typed = {
      title: plan.title,
      request: plan.request,
      facts: plan.facts,
      questions: plan.questions,
      items: plan.items.map((i) => [i.reason, i.section, i.sourceUrl]),
    };
    if (holdsSecret(typed, this.sitePasswords.values()))
      throw Error(
        'This plan holds a credential: a key, a token, a password or a saved sign-in. CodePull did not save it. Remove the credential and save again.',
      );
  }
  async savePlan(plan: Plan) {
    const p = planSchema.parse(plan);
    this.refuseCredentials(p);
    this.store.tx(() => this.store.writeDraft(p));
    this.changed();
    return this.store.plan(p.id);
  }
  async knownReferences(items: PlanItem[]) {
    return knownReferences(this.store, z.array(item).parse(items));
  }
  async approve(plan: Plan) {
    const p = planSchema.parse(plan);
    this.refuseCredentials(p);
    this.store.approve(p);
    this.log('queue', 'plan.approved', { items: plan.items.filter((i) => i.included).length });
    this.scheduler.wake();
    this.changed();
  }
  async pause(paused: boolean) {
    this.store.set('paused', z.boolean().parse(paused));
    // Resuming is the user's acknowledgement of a challenge or rate limit.
    if (!paused) this.scheduler.setSitePaused(false);
    else this.haltWorkers();
    this.scheduler.wake();
    this.changed();
  }
  /**
   * Save the account's site sign-in, or forget it. It is typed into the site's own sign-in form
   * when the site signs the account out, and nowhere else.
   */
  async sitePassword(accountId: string, credentials: { username: string; password: string } | null) {
    const a = this.store.account(id.parse(accountId));
    if (credentials === null) {
      this.sitePasswords.remove(a.id);
      this.store.setSavedPassword(a.id, false);
      this.log('app', 'site_password.removed', {}, { accountId: a.id });
    } else {
      const value = z
        .object({
          username: z
            .string()
            .trim()
            .min(1, 'Enter the address or user name you sign in with.')
            .max(320),
          password: z.string().min(1, 'Enter the password.').max(512),
        })
        .strict()
        .parse(credentials);
      await this.sitePasswords.save(a.id, value);
      this.store.setSavedPassword(a.id, true);
      this.signedInAt.delete(a.id);
      this.log('app', 'site_password.saved', {}, { accountId: a.id });
    }
    this.changed();
  }
  /**
   * The site signed an account out during a pull. With a saved password, sign in once on the
   * site's own form and let the pull run again. False when there is no saved password.
   */
  private async signInAgain(accountId: string, signal?: AbortSignal): Promise<boolean> {
    if (!this.sitePasswords.has(accountId)) return false;
    const last = this.signedInAt.get(accountId);
    if (last && Date.now() - last < 30 * 60_000)
      throw new BlockedError(
        'session_expired',
        this.adapter.displayName +
          ' signed this account out again within half an hour of CodePull signing it in. Sign in by hand to check the account.',
      );
    const credentials = await this.sitePasswords.read(accountId);
    if (!credentials)
      throw new BlockedError(
        'session_expired',
        'The saved password cannot be read on this computer. Save it again in Accounts.',
      );
    this.log('site', 'sign_in.started', {}, { accountId });
    try {
      await this.pulls.signIn(accountId, signal, (field) =>
        this.driver.typeInto(
          accountId,
          field,
          field === 'password' ? credentials.password : credentials.username,
        ),
      );
    } catch (error) {
      this.driver.invalidate(accountId);
      this.log(
        'site',
        'sign_in.failed',
        { reason: error instanceof BlockedError ? error.reason : 'error' },
        { accountId },
        'warn',
      );
      throw error;
    }
    this.signedInAt.set(accountId, Date.now());
    this.driver.invalidate(accountId);
    this.store.session(accountId, 'signed_in', 'Signed in with the saved password.');
    this.log('site', 'sign_in.done', {}, { accountId });
    this.changed();
    return true;
  }
  /** The user finished with an account window: confirm the session and let the queue continue. */
  private async accountDone(accountId: string) {
    this.browsing.delete(accountId);
    const account = this.store.accounts().find((a) => a.id === accountId);
    if (!account) return;
    if (this.driver.has(accountId)) {
      const s = await this.adapter.checkSession(this.ctx(accountId));
      this.store.session(accountId, s.state, s.reason);
      // An unconfirmed session may proceed: the first page that asks for sign-in stops the account.
      // An account stopped on a paywall, a human check or a slow-down stays stopped: closing its
      // window is not the user saying it is dealt with. Only Resume clears that.
      if (s.state !== 'signed_out' && account.status !== 'blocked')
        this.store.setAccountStatus(accountId, 'ok');
    }
    this.scheduler.wake();
    this.changed();
  }
  async account(action: Parameters<Bridge['account']>[0], accountId: string, label?: string) {
    z.enum(['add', 'rename', 'default', 'check', 'remove', 'open', 'done', 'clear', 'resume']).parse(
      action,
    );
    if (action === 'add') {
      this.store.addAccount(requiredLabel.parse(label));
      this.changed();
      return;
    }
    const a = this.store.account(id.parse(accountId));
    switch (action) {
      case 'rename':
        this.store.run(
          'UPDATE accounts SET label=?,updated_at=? WHERE id=?',
          requiredLabel.parse(label),
          now(),
          a.id,
        );
        break;
      case 'default':
        this.store.defaultAccount(a.id);
        break;
      case 'open':
        this.yieldTo(a.id);
        try {
          await this.driver.show(
            a.id,
            a.label,
            this.driver.has(a.id) ? undefined : this.adapter.loginUrl,
          );
        } catch (e) {
          // A window that is showing is the user's until Done, even if its page did not load.
          if (this.driver.isWindowVisible(a.id)) this.watchSignIn(a.id);
          else this.browsing.delete(a.id);
          throw e;
        }
        this.watchSignIn(a.id);
        break;
      case 'done':
        this.driver.hide(a.id);
        await this.accountDone(a.id);
        break;
      case 'check': {
        if (!this.driver.has(a.id)) {
          this.store.session(a.id, 'unknown', 'Open the account browser to check the current session.');
          break;
        }
        const s = await this.adapter.checkSession(this.ctx(a.id));
        this.store.session(a.id, s.state, s.reason);
        break;
      }
      case 'resume': {
        if (this.driver.has(a.id)) {
          const s = await this.adapter.checkSession(this.ctx(a.id));
          this.store.session(a.id, s.state, s.reason);
          if (s.state === 'signed_out') throw Error('Sign in to ' + a.label + ' first.');
        }
        this.store.setAccountStatus(a.id, 'ok');
        this.log('queue', 'account.resumed', {}, { accountId: a.id });
        this.scheduler.wake();
        break;
      }
      case 'clear':
        if (this.scheduler.isWorking(a.id)) throw Error('Wait for the current pull to finish first.');
        this.browsing.delete(a.id);
        await this.driver.closeAccount(a.id, true);
        this.store.setAccountStatus(a.id, 'needs_login');
        // The cookies are gone, so the sign-in proved before is gone with them.
        this.store.session(a.id, 'unknown', 'Browser data cleared. Sign in again.', { forget: true });
        break;
      case 'remove':
        // The database first: it refuses while the account has open pulls, and then nothing of
        // the account, its saved password included, may be gone.
        this.store.removeAccount(a.id);
        this.sitePasswords.remove(a.id);
        this.browsing.delete(a.id);
        this.pacing.forget(a.id);
        await this.driver.closeAccount(a.id, true);
        break;
    }
    this.changed();
  }
  /** The best page to show for a job: the address on the request, else the chapter the catalog knows. */
  private pageFor(j: { planId: string; itemId: string; target: Target }): string | undefined {
    const stored = this.store.plan(j.planId).items.find((i) => i.id === j.itemId)?.sourceUrl;
    if (stored) return stored;
    return this.adapter.resolveUrl(
      captureTarget(j.target),
      this.siteCatalog.view(SITE, j.target.jurisdiction, j.target.codeId),
    )[0]?.url;
  }
  async job(action: Parameters<Bridge['job']>[0], jobId: string, accountId?: string) {
    z.enum(['open', 'capture', 'retry', 'cancel', 'reassign']).parse(action);
    const j = this.store.job(id.parse(jobId));
    if (action === 'cancel') {
      if (!['queued', 'blocked', 'failed', 'searching', 'extracting', 'checking'].includes(j.status))
        throw Error('This job is already finished.');
      this.store.tx(() => this.store.finish(j.id, 'cancelled', 'Cancelled by user.'));
      this.scheduler.cancel(j.id);
      this.log('queue', 'job.cancelled', { was: j.status }, { jobId: j.id, accountId: j.accountId });
      this.changed();
      return;
    }
    if (action === 'reassign') {
      // The only way a job changes account, and only on this explicit request.
      const next = this.store.account(id.parse(accountId));
      this.store.reassignJob(j.id, next.id);
      this.log('queue', 'manual_reassign', {}, { jobId: j.id, accountId: next.id }, 'warn');
      this.scheduler.wake();
      this.changed();
      return;
    }
    if (action === 'retry') {
      if (!['blocked', 'failed'].includes(j.status))
        throw Error('Only blocked or failed jobs can be retried.');
      this.store.retryJob(j.id);
      this.log(
        'queue',
        'job.retried',
        { was: j.status, ...(j.blockedReason && { reason: j.blockedReason }) },
        { jobId: j.id, accountId: j.accountId },
      );
      this.scheduler.wake();
      this.changed();
      return;
    }
    const a = this.store.account(j.accountId);
    if (action === 'open') {
      if (!['queued', 'blocked', 'failed'].includes(j.status))
        throw Error('This job is not waiting for you.');
      this.yieldTo(a.id);
      try {
        await this.driver.show(a.id, a.label, this.pageFor(j));
      } catch (e) {
        if (!this.driver.isWindowVisible(a.id)) this.browsing.delete(a.id);
        throw e;
      }
      this.changed();
      return;
    }
    // Capture by hand: what the user highlighted in the account window.
    if (!['queued', 'blocked', 'failed'].includes(j.status))
      throw Error('This job is already running or finished.');
    if (j.target.scope === 'custom')
      throw Error('Capture the complete section before choosing a custom scope.');
    if (this.manual.has(a.id) || this.manual.size >= 2)
      throw Error('Another capture is in progress. Wait for it to finish.');
    if (!this.store.moveJob(j.id, j.status, 'extracting', 'Reading the selected source.', true))
      throw Error('The queue has already started this job.');
    // Capturing is the user using this account's page. Whatever else was using it stops.
    this.yieldTo(a.id);
    this.manual.add(a.id);
    this.changed();
    try {
      const capture = await this.pulls.exclusive(a.id, async () => {
        const ctx = this.ctx(a.id);
        try {
          return await this.adapter.captureSelection(
            ctx,
            captureTarget(j.target),
            this.driver.confirmedBanner(a.id),
          );
        } catch (error) {
          // Nothing highlighted: read the requested section from the page the user opened.
          const open = this.adapter.parseViewerURL(this.driver.currentUrl(a.id));
          if (!(error instanceof NoSelection) || !open?.chapter) throw error;
          try {
            return await this.adapter.extractSection(
              ctx,
              {
                finalUrl: this.driver.currentUrl(a.id),
                chapterUrl: open.chapterUrl,
                loadedAt: now(),
                reused: true,
              },
              captureTarget(j.target),
            );
          } catch (inner) {
            if (inner instanceof SectionNotFound)
              throw new BlockedError(
                'user_action_required',
                '§ ' +
                  j.target.section +
                  ' is not printed on the open page. Open its chapter, or highlight the section, then capture again.',
              );
            throw inner;
          }
        }
      });
      if (this.store.job(j.id).status === 'cancelled') return;
      // A page the user opened teaches the catalog what that chapter prints, exactly as a page the
      // queue opened would. The next request for a section on it leads straight there.
      this.pulls.learn(
        SITE,
        this.adapter,
        this.driver.currentUrl(a.id),
        capture,
        capture.tree.meta.chapterLabel,
      );
      this.store.moveJob(j.id, 'extracting', 'checking', 'Verifying the source, PDF and Word document.');
      this.changed();
      // The page may print no separate heading for a deep subsection; the enclosing unit is what was
      // read. A model-text request whose page's banner does not say so is saved as adopted text.
      const { target: effective, note } = savedAs(j.target, capture);
      const saved = await this.libraryService.publish(
        { ...capture, note },
        effective,
        a.id,
        a.label,
        false,
        {
          adapterVersion: this.adapter.version,
          includeAdoptionTable: this.store.settings().includeAdoptionTable,
          // The person is looking at the page: what they captured is saved, however short.
          byHand: true,
          onCommit: (pullId) => {
            if (this.store.job(j.id).status === 'cancelled') throw Error('Capture cancelled.');
            this.store.finish(j.id, 'complete', 'Capture saved.', null, pullId);
            if (note) this.store.jobNote(j.id, note);
            for (const linked of this.store.all('SELECT item_id FROM job_items WHERE job_id=?', j.id))
              expandReferences(this.store, String(linked.item_id), capture.tree);
          },
        },
      );
      this.log(
        'queue',
        'job.complete',
        { via: 'by_hand', lines: capture.rawLines.length },
        { accountId: a.id, jobId: j.id, pullId: saved },
      );
      this.scheduler.wake();
    } catch (e) {
      if (this.store.job(j.id).status === 'cancelled') return;
      const reason =
        e instanceof BlockedError
          ? e.reason
          : e instanceof VerificationError
            ? 'verification_failed'
            : null;
      const msg = sanitizeError(e);
      this.store.tx(() => this.store.finish(j.id, reason ? 'blocked' : 'failed', msg, reason));
      // A capture by hand leaves the same trail as a queued pull: what stopped it, and where.
      this.log(
        'queue',
        reason ? 'job.blocked' : 'job.error',
        {
          via: 'by_hand',
          ...(reason ? { reason } : { message: msg }),
          ...(e instanceof VerificationError && { checks: failedChecks(e.report) }),
          ...(e instanceof TextDiffers && { differs: e.where }),
        },
        { accountId: a.id, jobId: j.id },
      );
      if (e instanceof BlockedError) this.applyBlock(a.id, e);
      throw Error(msg);
    } finally {
      this.manual.delete(a.id);
      // The account stays the user's while its window is showing. Done hands it back.
      if (!this.driver.isWindowVisible(a.id)) this.browsing.delete(a.id);
      this.changed();
    }
  }
  async derivePartial(pullId: string, retainedIds: string[], reason: string) {
    const row = this.store.pullRow(id.parse(pullId)),
      source = this.store.summary(row);
    const ids = z.array(z.string().max(120)).min(1).max(10000).parse(retainedIds);
    const note = z.string().trim().min(1).max(600).parse(reason);
    const full = validateTree(JSON.parse(String(row.tree_json)));
    const raw = JSON.parse(
      await fs.readFile(
        path.join(path.dirname(this.libraryService.file(pullId, 'tree_json')), 'source-lines.json'),
        'utf8',
      ),
    ) as string[];
    const partial = derivePartialSection(full, raw, ids, note);
    const scope = partial.tree.meta.scope;
    if (scope.kind !== 'custom') throw Error('Custom scope missing.');
    const result = await this.libraryService.publish(
      {
        ...partial,
        boundaryConfirmed: false,
        images: this.libraryService.images(pullId, partial.tree),
      },
      {
        ...source.target,
        scope: 'custom',
        selection: { includeBlockIds: scope.includeBlockIds, reason: scope.reason },
      },
      row.account_id ? String(row.account_id) : null,
      source.accountLabel,
      source.isSample,
      // The partial pull is the same reading of the page as the pull it was made from.
      { derivedFrom: pullId, adapterVersion: String(row.adapter_version) },
    );
    this.changed();
    return result;
  }
  async importSample() {
    if (this.sampleTask) return this.sampleTask;
    this.sampleTask = this.importReference();
    try {
      return await this.sampleTask;
    } finally {
      this.sampleTask = null;
      this.changed();
    }
  }
  private async importReference() {
    let dir = this.referenceDir;
    if (
      ![sampleFile, 'example-cec2022-695.3'].some((name) =>
        existsSync(path.join(dir, name + '.tree.json')),
      )
    ) {
      const pick = await dialog.showOpenDialog({
        title: 'Select the CodePull reference folder',
        properties: ['openDirectory'],
      });
      if (pick.canceled) throw Error('Reference import cancelled.');
      dir = pick.filePaths[0]!;
    }
    const c = await loadReference(dir);
    const { jurisdiction, codeId, edition, targetCanonical } = c.tree.meta;
    const target: Target = {
      jurisdiction,
      codeId,
      edition,
      section: targetCanonical,
      scope: 'section',
      textBasis: 'jurisdiction_adopted',
    };
    const existing = this.store.find(target, 'reference');
    if (existing) return String(existing.id);
    return this.libraryService.publish(c, target, null, 'Local reference import', true);
  }
  async pull(pullId: string) {
    return this.libraryService.detail(id.parse(pullId));
  }
  async search(query: string) {
    return this.store.pulls(z.string().parse(query));
  }
  async library(
    action: Parameters<Bridge['library']>[0],
    pullId: string,
  ): Promise<LibraryOutcome | void> {
    z.enum([
      'review',
      'delete',
      'putBack',
      'refresh',
      'reveal',
      'rerender',
      'prune',
      'emptyTrash',
    ]).parse(action);
    if (action === 'putBack') {
      // A pull in the trash is not in the library, so it is looked up apart from the others.
      const { current } = this.store.putBack(id.parse(pullId));
      this.log('library', 'pull.put_back', { current }, { pullId });
      this.changed();
      return { putBack: current ? 'current' : 'earlier' };
    }
    if (action === 'prune') {
      await this.libraryService.prune(this.store.settings().keepVersions);
      this.changed();
      return;
    }
    if (action === 'emptyTrash') {
      await this.libraryService.emptyTrash();
      this.changed();
      return;
    }
    const r = this.store.pullRow(id.parse(pullId));
    switch (action) {
      case 'review':
        this.store.run('UPDATE pulls SET needs_review=0,reviewed_at=? WHERE id=?', now(), pullId);
        break;
      case 'delete': {
        // The earlier revision of the same section, if one is kept, is current again.
        const restoredPullId = this.store.deletePull(pullId);
        this.log('library', 'pull.deleted', { restored: !!restoredPullId }, { pullId });
        this.changed();
        return restoredPullId ? { restoredPullId } : undefined;
      }
      case 'reveal':
        shell.showItemInFolder(this.libraryService.file(pullId, 'pdf'));
        break;
      case 'rerender':
        await this.libraryService.rerender(pullId, {
          includeAdoptionTable: this.store.settings().includeAdoptionTable,
        });
        break;
      case 'refresh': {
        if (r.is_sample || r.derived_from)
          throw Error('Refresh the original live section to pull it again.');
        const p = this.store.summary(r);
        const account = this.store.accounts().find((a) => a.id === r.account_id);
        if (!account)
          throw Error('The source account was removed. Start a new request with your chosen account.');
        const plan = this.explicitPlan(
          p.target,
          'Refresh § ' + p.target.section,
          account.id,
          true,
          true,
          p.sourceUrl,
        );
        // A second click while the first is still waiting queues nothing more: no second plan.
        const waiting = this.store.pendingJob(plan.items[0]!, account.id);
        if (waiting) {
          this.log('library', 'pull.refresh_waiting', {}, { pullId, jobId: waiting });
          return { jobId: waiting, alreadyWaiting: true };
        }
        this.store.tx(() => this.store.writeDraft(plan, true));
        this.store.approve(plan);
        const jobId = this.store.pendingJob(plan.items[0]!, account.id);
        this.log('library', 'pull.refresh_queued', {}, { pullId, jobId, accountId: account.id });
        this.scheduler.wake();
        this.changed();
        return { jobId };
      }
    }
    this.changed();
  }
  async exportPull(pullId: string, format: 'pdf' | 'docx') {
    this.store.pullRow(id.parse(pullId));
    z.enum(['pdf', 'docx']).parse(format);
    const d = await dialog.showOpenDialog({
      title: 'Export ' + format.toUpperCase() + ' and provenance to folder',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (d.canceled) return false;
    await this.libraryService.exportPull(pullId, format, d.filePaths[0]!);
    return true;
  }
  async exportIndex() {
    const d = await dialog.showSaveDialog({
      title: 'Export library index',
      defaultPath: 'CodePull-library.csv',
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    });
    if (d.canceled || !d.filePath) return false;
    await fs.writeFile(d.filePath, this.libraryService.index());
    return true;
  }
  /** What the combine dialog shows for the ticked pulls. Nothing is written. */
  async combinePreview(pullIds: unknown): Promise<CombinePreview> {
    const ids = combineRequest.shape.pullIds.parse(pullIds);
    for (const pullId of ids) this.store.pullRow(pullId);
    return this.libraryService.combinePreview(ids);
  }
  /**
   * Ticked pulls in one PDF, in the order the screens give, after the user chooses where. Resolves
   * to null when they cancel.
   */
  async combine(request: unknown): Promise<CombineResult | null> {
    const input = combineRequest.parse(request);
    for (const pullId of input.pullIds) this.store.pullRow(pullId);
    const chosen =
      input.format === 'pdf'
        ? await dialog.showSaveDialog({
            title: 'Save the combined PDF',
            defaultPath:
              notDevice(
                input.name.replace(/[<>:"/\\|?*\x00-\x1f]+/g, '-').replace(/^[.\s-]+/, '') || 'Combined',
              ) + '.pdf',
            filters: [{ name: 'PDF', extensions: ['pdf'] }],
            properties: ['showOverwriteConfirmation', 'createDirectory'],
          })
        : await dialog.showOpenDialog({
            title: 'Choose where to make the folder',
            properties: ['openDirectory', 'createDirectory'],
          });
    const dest = 'filePaths' in chosen ? chosen.filePaths[0] : chosen.filePath;
    if (chosen.canceled || !dest) return null;
    const result = await this.libraryService.combine(input.pullIds, input, dest);
    this.combined = { path: result.path, format: input.format };
    this.log('library', 'combined', {
      sections: result.sections,
      pages: result.pages,
      format: input.format,
      order: input.order,
    });
    return result;
  }
  /** Show the combined PDF or folder written last in the file manager. */
  async revealCombined() {
    if (!this.combined) throw Error('Combine some pulls first.');
    shell.showItemInFolder(
      this.combined.format === 'pdf' ? this.combined.path : path.join(this.combined.path, 'INDEX.md'),
    );
  }
  async bundle(planId: string) {
    const p = this.store.plan(id.parse(planId)),
      d = await dialog.showOpenDialog({
        title: 'Choose a destination for the project bundle',
        properties: ['openDirectory', 'createDirectory'],
      });
    if (d.canceled) return null;
    const result = await this.libraryService.bundle(p, d.filePaths[0]!);
    this.changed();
    return result;
  }
  async reissue(planId: string) {
    const plan = this.store.plan(id.parse(planId));
    const last = this.store.one(
      'SELECT dir_path,summary_json FROM bundles WHERE plan_id=? ORDER BY created_at DESC LIMIT 1',
      plan.id,
    );
    if (!last) throw Error('Export a bundle first. A reissue starts from the bundle you delivered.');
    const folder = String(last.dir_path);
    const archive = JSON.parse(String(last.summary_json)).archive as BundleIndex;
    const pullIds = [
      ...new Set(
        this.store
          .jobs()
          .filter((j) => j.planId === plan.id && j.pullId)
          .map((j) => j.pullId!),
      ),
    ].filter((pullId) =>
      this.store.one("SELECT id FROM pulls WHERE id=? AND status!='deleted'", pullId),
    );
    // Saved captures only: nothing here loads a page.
    const outcomes = new Map<string, ReissueOutcome>();
    for (const pullId of pullIds)
      outcomes.set(
        pullId,
        await this.libraryService.reissue(pullId, {
          includeAdoptionTable: this.store.settings().includeAdoptionTable,
          delivered: this.libraryService.delivered(archive, pullId),
        }),
      );
    const destination = path.dirname(folder);
    await fs.mkdir(destination, { recursive: true });
    const result = await this.libraryService.bundle(plan, destination, {
      from: path.basename(folder),
      at: now(),
      outcomes,
    });
    this.log('library', 'bundle.reissued', {
      documents: outcomes.size,
      reissued: [...outcomes.values()].filter((o) => o.reissued).length,
    });
    this.changed();
    return result;
  }
  async revealBundle(planId: string) {
    const p = this.store.plan(id.parse(planId));
    if (!p.bundlePath) throw Error('Export a bundle first.');
    shell.showItemInFolder(path.join(p.bundlePath, 'INDEX.md'));
  }
  /** Ask GitHub for the latest release. Two clicks while one check is out share its answer. */
  async checkForUpdates(): Promise<UpdateCheck> {
    this.updateChecking ??= checkLatestRelease(
      app.getVersion(),
      this.options.releases?.fetch ?? ((url, init) => net.fetch(url, init)),
    )
      .then((result) => {
        this.updateCheck = result;
        this.log('updates', 'checked', {
          status: result.status,
          current: result.current,
          latest: result.latest?.version,
        });
        this.changed();
        return result;
      })
      .finally(() => {
        this.updateChecking = undefined;
      });
    return this.updateChecking;
  }
  /** Open the release page the last check found, built from its version number alone. */
  async openDownloadPage() {
    const page = releasePage(this.updateCheck?.latest?.version);
    if (this.options.releases) return this.options.releases.open(page);
    await shell.openExternal(page);
  }
  async zipBundle(planId: string) {
    const row = this.store.one(
      'SELECT dir_path,summary_json FROM bundles WHERE plan_id=? ORDER BY created_at DESC LIMIT 1',
      id.parse(planId),
    );
    if (!row) throw Error('Export a bundle first.');
    const folder = String(row.dir_path);
    const save = await dialog.showSaveDialog({
      title: 'Save project bundle ZIP',
      defaultPath: folder + '.zip',
      filters: [{ name: 'ZIP archive', extensions: ['zip'] }],
      properties: ['showOverwriteConfirmation', 'createDirectory'],
    });
    if (save.canceled || !save.filePath) return false;
    await zipBundle(folder, JSON.parse(String(row.summary_json)).archive, save.filePath);
    return true;
  }
  async catalog(action: 'jurisdictions'): Promise<CatalogJurisdiction[]>;
  async catalog(
    action: 'codes',
    jurisdiction: string,
    accountId?: string,
    refresh?: boolean,
  ): Promise<CatalogCode[]>;
  async catalog(
    action: 'jurisdictions' | 'codes',
    jurisdiction?: string,
    accountId?: string,
    refresh?: boolean,
  ): Promise<CatalogJurisdiction[] | CatalogCode[]> {
    if (z.enum(['jurisdictions', 'codes']).parse(action) === 'jurisdictions')
      return this.adapter.listJurisdictions();
    const slug = z
      .string()
      .trim()
      .toLowerCase()
      // A place's words are joined by "_" on the site (`north_carolina`), a code's by "-".
      .regex(/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/)
      .parse(jurisdiction);
    const account = accountId ? this.store.accounts().find((a) => a.id === accountId) : undefined;
    // Reading the site's index is a page load: only in automated mode, with a usable account.
    const mayBrowse =
      !this.halted() &&
      account &&
      !this.browsing.has(account.id) &&
      account.status !== 'needs_login' &&
      account.status !== 'expired' &&
      account.status !== 'blocked';
    try {
      const result = await this.pulls.listCodes(mayBrowse ? account.id : undefined, slug, !!refresh);
      return result.codes.map((c) => ({
        jurisdiction: c.jurisdiction,
        codeId: c.codeId,
        title: c.title,
        edition: c.edition,
      }));
    } catch (e) {
      if (e instanceof BlockedError && account) this.applyBlock(account.id, e);
      throw Error(sanitizeError(e));
    } finally {
      this.changed();
    }
  }
  async reportProblem(problem: ScreenProblem) {
    const p = screenProblem.parse(problem);
    const message = quietMessage(p.message);
    // A screen that fails while drawing fails again on the next frame: one line a minute for each
    // message, and no more than a hundred in a session.
    const last = this.problems.get(message) ?? 0;
    if (Date.now() - last < 60_000 || this.problemCount >= 100) return;
    this.problems.set(message, Date.now());
    this.problemCount++;
    const at = framesOf(p.stack);
    const components = componentNames(p.components);
    this.log(
      'screens',
      'error',
      {
        where: p.where,
        ...(p.screen && { screen: p.screen }),
        ...(p.kind && /^\w{1,40}$/.test(p.kind) && { kind: p.kind }),
        message,
        ...(at && { at }),
        ...(components && { components }),
      },
      {},
      'error',
    );
  }
  async diagnostics(action: 'export' | 'outline', accountId?: string) {
    if (z.enum(['export', 'outline']).parse(action) === 'outline') {
      const a = this.store.account(id.parse(accountId));
      if (!this.driver.has(a.id)) throw Error('Open the account window on the page to describe first.');
      const outline = await this.driver.evaluate(a.id, readOutline);
      const save = await dialog.showSaveDialog({
        title: 'Save page outline (structure only, no text)',
        defaultPath: 'codepull-page-outline.json',
        filters: [{ name: 'JSON', extensions: ['json'] }],
      });
      if (save.canceled || !save.filePath) return false;
      await fs.writeFile(
        save.filePath,
        JSON.stringify({ adapter: this.adapter.version, ...(outline as object) }, null, 1),
      );
      return true;
    }
    const save = await dialog.showSaveDialog({
      title: 'Export diagnostics (no code text, no credentials)',
      defaultPath: 'codepull-diagnostics.zip',
      filters: [{ name: 'ZIP archive', extensions: ['zip'] }],
    });
    if (save.canceled || !save.filePath) return false;
    const zip = new JSZip();
    for (const [name, content] of Object.entries(await this.diagnosticsFiles())) zip.file(name, content);
    this.log('app', 'diagnostics.exported', {});
    await fs.writeFile(
      save.filePath,
      await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }),
    );
    return true;
  }
  /**
   * The files of a diagnostics export: a summary of each run, the queue, saved pulls' checks,
   * Claude's runs, the problems logged and the activity log. No code text and no credentials.
   */
  async diagnosticsFiles(): Promise<Record<string, string>> {
    const state = await this.state();
    return diagnosticsFiles(this.store, {
      app: app.getVersion(),
      adapter: this.adapter.version,
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      platform: process.platform + ' ' + process.arch,
      settings: { ...state.settings },
      automation: state.automation,
      keyStorage: state.keyStorage,
      startedAt: this.startedAt,
      ...(this.upgradedFrom && { upgradedFrom: this.upgradedFrom }),
      pace: (accountId) => this.pacing.snapshot(accountId),
    });
  }
  async dismiss(list: 'requests' | 'pulls', entry?: string) {
    const which = z.enum(['requests', 'pulls']).parse(list);
    this.store.dismiss(which, entry === undefined ? undefined : id.parse(entry));
    this.changed();
  }
  /**
   * Delete every pull, document, plan, queued job, request, bundle record and log line, without a
   * restart. Settings, the API key, accounts, their saved passwords and their sign-in sessions stay,
   * and so do the site catalog and any stop on an account. Files exported elsewhere are not touched.
   */
  async clearContent(confirm: 'DELETE') {
    z.literal('DELETE').parse(confirm);
    // Nothing starts while the content goes: the queue holds, every pull in flight and every Claude
    // run stops, and the files go only after the rows that name them.
    this.scheduler.hold(true);
    try {
      if (!(await this.scheduler.settle()))
        throw Error('A pull is still finishing. Try again in a moment.');
      await this.runtime.stopAll();
      // A section Claude read but has not saved is held in a staging folder the file sweep skips.
      await this.agent.dispose();
      // The rows, then the copies of the database made before an update, which hold the same text.
      const backupsLeft = this.store.clearContent();
      // Every document folder that can be removed is. One another program holds is reported
      // after the rest has gone, and removed at the next start.
      let filesLeft: unknown;
      await this.libraryService.clearFiles().catch((e) => (filesLeft = e));
      this.log('app', 'content.cleared', {
        backupsLeft: backupsLeft.length,
        filesLeft: !!filesLeft,
      });
      if (filesLeft) throw filesLeft;
    } finally {
      this.scheduler.hold(false);
      this.changed();
    }
  }
  /** Remove everything this app stored on this computer, then quit. */
  async wipeAll(confirm: 'WIPE') {
    z.literal('WIPE').parse(confirm);
    const quietly = (step: () => void) => {
      try {
        step();
      } catch {
        // Already gone, or held by another program: the rest still goes.
      }
    };
    // From here every step is best effort and the app always restarts. A step that cannot finish,
    // as when another program has a document open, must not leave the app running on a closed
    // database with the library still on disk.
    try {
      await this.stop().catch(() => {});
      // Nothing before the removal of the data may keep it from being reached.
      let accounts: Record<string, unknown>[] = [];
      quietly(() => (accounts = this.store.all('SELECT id FROM accounts')));
      for (const a of accounts) {
        try {
          const profile = session.fromPartition(partitionFor(String(a.id)));
          await profile.clearData();
          await profile.clearCache();
        } catch {
          // A profile that was never opened has nothing to clear.
        }
      }
      quietly(() => this.store.db.close());
      // The database goes straight after it is closed, then the key and the saved passwords, then
      // the documents. A document that is open elsewhere is tried for a few seconds and then
      // left: the next start finds no row for it and removes it.
      await wipeDataFolder(this.dataDir, {
        afterDatabase: () => {
          quietly(() => rmSync(this.keyFile, { force: true }));
          this.memoryKey = undefined;
          quietly(() => this.sitePasswords.removeAll());
        },
      });
    } finally {
      app.relaunch();
      app.exit(0);
    }
  }
}
