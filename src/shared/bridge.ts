/** View-model contract between the trusted main process and the sandboxed renderer. No secrets cross it. */
import type { CombinePreview, CombineRequest, CombineResult } from './combine';

export type TextSharing = 'none' | 'outline' | 'excerpts';
export type TextBasis = 'jurisdiction_adopted' | 'model_via_unamended_page';
export type ScopeKind = 'section' | 'subsection' | 'article' | 'chapter' | 'custom';
export type BlockReason =
  | 'paywall'
  | 'challenge'
  | 'rate_limited'
  | 'session_expired'
  | 'not_found'
  | 'layout_changed'
  | 'network'
  | 'verification_failed'
  | 'user_action_required';

export interface Target {
  jurisdiction: string;
  codeId: string;
  edition: string;
  section: string;
  scope: ScopeKind;
  selection?: { includeBlockIds: string[]; reason: string };
  textBasis: TextBasis;
}
export interface PlanItem extends Target {
  id: string;
  reason: string;
  included: boolean;
  forceRefresh: boolean;
  sourceUrl?: string;
  factIds?: string[];
  origin?: 'user' | 'project_fact' | 'xref' | 'agent_suggestion';
}
export interface KnownReference {
  key: string;
  target: Target;
  fromSection: string;
}
export interface Fact {
  id: string;
  label: string;
  value: string;
  quote: string;
  confidence: 'stated' | 'inferred' | 'unknown';
}
/** One chapter or appendix of a code, as its contents list it. */
export interface HarvestChapter {
  /** The printed designation the pull uses, e.g. "3" or "A". Absent when the contents give none. */
  designation?: string;
  /** The label as the contents print it, e.g. "Chapter 3 Mechanical Systems". */
  title: string;
  /** The chapter's page. */
  url: string;
  /**
   * What the contents say: a chapter to pull, a reserved one (no document), one they strike through
   * as deleted from the code this jurisdiction adopted (no document), or one CodePull cannot place.
   */
  contents: 'text' | 'reserved' | 'deleted' | 'gap';
  /**
   * The contents list it with no page link: the site does not host it. A gap, never loaded; its
   * `url` is the contents page that lists it.
   */
  unlinked?: boolean;
  /** The plan item that pulls it, for a chapter to pull. */
  itemId?: string;
}
/** A whole code pulled chapter by chapter, from its contents read once. */
export interface Harvest {
  jurisdiction: string;
  codeId: string;
  edition: string;
  readAt: string;
  chapters: HarvestChapter[];
}
export interface HarvestRequest {
  jurisdiction: string;
  codeId: string;
  edition: string;
  textBasis: TextBasis;
  accountId: string;
  includeDocx: boolean;
}
/** An error in the screens, for the activity log. Bounded and checked in the main process. */
export interface ScreenProblem {
  /** A screen that failed while drawing, an error nothing caught, or a promise nobody awaited. */
  where: 'screen' | 'window' | 'promise';
  /** Which screen, by its tab's name. */
  screen?: string;
  kind?: string;
  message: string;
  stack?: string;
  /** React's component stack: which components were drawing. Only their names are kept. */
  components?: string;
}
export interface Plan {
  id: string;
  title: string;
  mode: 'quick' | 'project';
  request: string;
  status: 'draft' | 'approved' | 'complete';
  createdAt: string;
  accountId: string;
  items: PlanItem[];
  facts: Fact[];
  questions: string[];
  includeDocx: boolean;
  maxXrefDepth?: number;
  maxXrefTotal?: number;
  maxXrefPerParent?: number;
  reviewedReferenceKeys?: string[];
  bundlePath?: string;
  /** Set for a whole-code plan: every chapter the contents list, in order. */
  harvest?: Harvest;
  /** What Claude cost to draft this plan. Its pulls carry their own (`Job.claude`). */
  claude?: ClaudeSpend;
}
export interface AccountPace {
  /** ISO time of the next permitted page load, when one is being waited for. */
  nextLoadAt?: string;
  loadsLastHour: number;
  loadsToday: number;
}
export interface Account {
  id: string;
  siteId: string;
  label: string;
  isDefault: boolean;
  /** needs_login | ok | expired | blocked | unconfirmed */
  status: string;
  checkedAt?: string;
  /** When a page last proved this account signed in, while nothing since has said otherwise. */
  confirmedAt?: string;
  sessionCheckReason?: string;
  /** True while the sign-in window for this account is visible. */
  windowOpen?: boolean;
  /** True while a queue worker is pulling with this account. */
  working?: boolean;
  pace?: AccountPace;
  /** A site password is saved for this account. The password itself never leaves the main process. */
  hasSavedPassword?: boolean;
  /** When CodePull last signed this account in with its saved password. */
  autoSignedInAt?: string;
}
export type JobStatus =
  'queued' | 'searching' | 'extracting' | 'checking' | 'complete' | 'blocked' | 'failed' | 'cancelled';
export interface Job {
  id: string;
  planId: string;
  itemId: string;
  accountId: string;
  status: JobStatus;
  blockedReason?: BlockReason;
  target: Target;
  reason: string;
  detail: string;
  /** A visible remark that is never rendered into a document, e.g. a narrowed subsection. */
  note?: string;
  origin?: PlanItem['origin'];
  pullId?: string;
  pull?: PullReview;
  fromCache: boolean;
  attempt: number;
  maxAttempts?: number;
  /** ISO time before which the scheduler will not start this job (pacing or network backoff). */
  notBefore?: string;
  updatedAt: string;
  /** What Claude cost on this job: a search for its page, a look at the page. Absent when Claude was not asked. */
  claude?: ClaudeSpend;
}
/** Claude calls made for one piece of work, as recorded so far. An estimate from the price list. */
export interface ClaudeSpend {
  /** What the priced runs cost. Runs on a model with no listed price add nothing here. */
  estCostUsd: number;
  /** Input (cached or not) and output tokens. */
  tokens: number;
  /** Tokens of runs whose model had no listed price: their cost is unknown, not nothing. */
  unpricedTokens: number;
  /** One of the runs is still working. */
  running: boolean;
}
export interface PullReview {
  id: string;
  pulledAt: string;
  needsReview: boolean;
  reviewedAt?: string;
  gapCount: number;
}
export interface Pull extends PullReview {
  target: Target;
  title: string;
  headerLine: string;
  sourceUrl: string;
  /** The account it was pulled with. Empty for the sample. */
  accountId: string;
  accountLabel: string;
  isSample: boolean;
  isModelText: boolean;
  status: string;
  changed: boolean;
  /** Taken off the home screen's recent list by the user. It stays in the library. */
  dismissed: boolean;
}
/** A pull removed from the library whose documents are still on disk, in the trash. */
export interface TrashedPull extends Pull {
  /** When it was removed. Pulls removed before the trash recorded a time have none. */
  removedAt?: string;
}
/** What a library action did, when there is something to tell the user. */
export interface LibraryOutcome {
  /** Removing the current pull made this earlier revision of the same section current again. */
  restoredPullId?: string;
  /**
   * A pull put back from the trash: `current` when it is the section's current pull again,
   * `earlier` when a newer pull of the section is current and it came back as an earlier version.
   */
  putBack?: 'current' | 'earlier';
  /**
   * The job a refresh put in the queue, or the one already waiting to pull the same section again.
   */
  jobId?: string;
  /** The refresh queued nothing: `jobId` is a job something else put in the queue. */
  alreadyWaiting?: true;
}
export interface Check {
  id: string;
  label: string;
  status: string;
  detail: string;
  locations?: string[];
  count?: number;
  gap?: boolean;
}
export interface PullDetail extends Pull {
  blocks?: { id: string; label: string; required: boolean }[];
  derivedFrom?: string;
  html: string;
  checks: Check[];
  gaps: string[];
  banner: string;
  versions: Pull[];
  references: string[];
  /** Cross references that are listed for the reader and never followed automatically. */
  extractLocators?: string[];
  externalReferences?: string[];
  hasAdoptionTable?: boolean;
}
export interface Pacing {
  /** Minimum seconds between page loads for one account (hard minimum 6). */
  minDelaySec: number;
  /** Uniform random seconds added to every delay. */
  jitterSec: number;
  /** Page loads per rolling hour for one account (hard maximum 120). */
  maxPerHour: number;
  /** Page loads per local day for one account (hard maximum 600). */
  maxPerDay: number;
  /** Pause between extractions from a chapter page that is already loaded (hard minimum 500). */
  intraChapterDelayMs: number;
  /** Accounts that may pull at the same time (hard maximum 4). */
  activeWorkers: number;
}
/**
 * Claude's working limits. Tokens are not capped anywhere: a run is bounded by its steps and its
 * time, and all of Claude's work by the month's spending limit (`Settings.spendLimitUsd`).
 */
export interface Budgets {
  /** Model calls one plain-language request may make before it stops and asks to continue. */
  requestIterations: number;
  /** Model calls one project plan may make before it stops and asks to continue. */
  planIterations: number;
  /** Largest plan Claude may draft (hard maximum 60). */
  maxPlanItems: number;
}
export interface Settings {
  /**
   * Model for the request loop and fallback navigation. Empty means automatic: the first model the
   * shipped preferences name that the key offers (`resolveModel` in `src/agent/client.ts`).
   */
  model: string;
  /** Model for project fact extraction and plan drafting. Empty means automatic, as for `model`. */
  plannerModel: string;
  stalenessDays: number;
  autoRefreshStale: boolean;
  /** Superseded revisions kept per exact key. */
  keepVersions: number;
  textSharing: TextSharing;
  /**
   * Let Claude look at screenshots of a page when the reader cannot find a section or its chapter.
   * Screenshots show code text. On by default since 1 December 2026, the owner's decision; the
   * user can turn it off.
   */
  visualFallback: boolean;
  /**
   * The most Claude may cost in one calendar month, in whole US dollars by the app's price list.
   * Once the month's estimate reaches it, no call to Claude is made by anything until the user
   * raises it or the month ends. 0 means no limit.
   */
  spendLimitUsd: number;
  pacing: Pacing;
  budgets: Budgets;
  /** Show the account's browser window while the queue is pulling. */
  showBrowser: boolean;
  /** Render a captured adopting-agency table into documents. */
  includeAdoptionTable: boolean;
}
export interface Model {
  id: string;
  name: string;
  /** Maximum output reported by Anthropic. */
  maxOutputTokens?: number;
  /** Whether the Models API reports support for the effort control. */
  effort?: boolean;
  /**
   * The effort levels the Models API reports for it. Absent in a list saved by an earlier version,
   * which is then read as offering low, medium and high.
   */
  efforts?: ('low' | 'medium' | 'high' | 'xhigh' | 'max')[];
  /** Whether the Models API reports support for strict tool schemas. Absent when not reported. */
  structuredOutputs?: boolean;
}
export interface RunQuestion {
  text: string;
  options: string[];
  allowFreeText: boolean;
  /** `budget` asks whether to continue after a step, time or spending limit was reached. */
  kind: 'question' | 'budget';
}
export interface RunUsage {
  iterations: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  estCostUsd: number;
}
/** US dollars per million tokens for one model. An editable estimate, never a bill. */
export interface ModelPrice {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}
/**
 * What the queue may still spend on Claude, and what it has spent on pulls before. Most pulls never
 * call Claude; it is asked only when CodePull cannot find a page by itself. The screens work out
 * the figures with `src/shared/claude-cost.ts`.
 */
export interface ClaudeOutlook {
  /** The model the queue's Claude runs and requests use: `Settings.model`, or the automatic choice. */
  model: string;
  /** The model project plans use: `Settings.plannerModel`, or the automatic choice. */
  plannerModel: string;
  /** What "Automatic" stands for now, for each role. Empty when the key offers no model. */
  automatic: { model: string; plannerModel: string };
  /**
   * Prices from the price list in the app for the models the key offers, keyed by model ID. A model
   * the list has no price for is missing: its cost is unknown, not nothing.
   */
  prices: Record<string, ModelPrice>;
  /** The queue can call Claude: a key, a model the key offers, and the month's limit not reached. */
  available: boolean;
  /**
   * The month's estimated cost against the user's limit (`Settings.spendLimitUsd`; 0 is no limit).
   * `reached` stops every call to Claude. A model with no listed price counts as nothing here.
   */
  spend: { monthUsd: number; limitUsd: number; reached: boolean };
  /**
   * The last finished pulls (at most `HISTORY_PULLS`), how many Claude helped with, and its cost.
   * A pull Claude worked on with a model that had no listed price is left out: its cost is unknown.
   */
  history: { pulls: number; helped: number; estCostUsd: number };
}
export interface AgentRun {
  id: string;
  kind: 'request' | 'project_plan' | 'xref_expand' | 'fallback_nav';
  status: 'running' | 'awaiting_user' | 'complete' | 'failed' | 'cancelled';
  request: string;
  /** Human-readable progress, newest last. Never contains code text. */
  log: { at: string; text: string }[];
  question?: RunQuestion;
  /** The final message for the user. */
  summary?: string;
  planId?: string;
  pullIds: string[];
  jobIds: string[];
  usage: RunUsage;
  model: string;
  createdAt: string;
  updatedAt: string;
  /** Taken off the home screen's recent list by the user. Its plan, pulls and cost stay. */
  dismissed: boolean;
}
/** The answer to Check for updates. Kept in memory for the session; nothing checks by itself. */
export interface UpdateCheck {
  /**
   * `available`: a newer release is out. `current`: this is the latest release. `ahead`: this copy
   * is newer than the latest release (a build from source). `failed`: see `error`.
   */
  status: 'available' | 'current' | 'ahead' | 'failed';
  checkedAt: string;
  /** This copy's version. */
  current: string;
  latest?: {
    version: string;
    name: string;
    publishedAt?: string;
    /** The release notes as published, as plain text, shortened. */
    notes: string;
    /** The Windows installer's file name, when the release has one attached. */
    installer?: string;
  };
  /** Why the check could not finish, in plain words. */
  error?: string;
}
export interface State {
  accounts: Account[];
  plans: Plan[];
  jobs: Job[];
  pulls: Pull[];
  /** Removed pulls whose documents are still on disk: the trash. */
  trash: TrashedPull[];
  settings: Settings;
  paused: boolean;
  hasKey: boolean;
  keyStorage: string;
  models: Model[];
  usage: { input: number; output: number; estCostUsd: number };
  /** What the queue's Claude calls may cost. */
  claude: ClaudeOutlook;
  version: string;
  /** The last update check this session, if the user asked for one. */
  update?: UpdateCheck;
  sampleAvailable: boolean;
  runs: AgentRun[];
  automation: {
    /** Set after a challenge or rate limit until the user resumes the queue. */
    sitePaused: boolean;
    activeWorkers: number;
    adapterVersion: string;
  };
}
export interface DraftRequest {
  mode: 'quick' | 'project';
  request: string;
  accountId: string;
  includeDocx: boolean;
  forceRefresh: boolean;
  target?: Target;
  sourceUrl?: string;
  previousPlanId?: string;
}
export interface RunRequest {
  mode: 'quick' | 'project';
  request: string;
  accountId: string;
  includeDocx: boolean;
  forceRefresh: boolean;
  /** An exact target typed into the form. It is queued without Claude. */
  target?: Target;
  sourceUrl?: string;
  /** Re-plan a draft with its edited facts as context. */
  previousPlanId?: string;
}
export interface CatalogJurisdiction {
  slug: string;
  name: string;
}
export interface CatalogCode {
  jurisdiction: string;
  codeId: string;
  title: string;
  edition: string;
}
export interface Bridge {
  state(): Promise<State>;
  subscribe(listener: () => void): () => void;
  /**
   * Draft a plan that pulls a whole code: its contents are read (one paced page load, or the saved
   * list) and every chapter and appendix becomes one item, in order. Reserved chapters, and those
   * the contents strike through as deleted, get no item. Nothing is pulled until the plan is approved.
   */
  harvest(input: HarvestRequest): Promise<Plan>;
  /** Draft a plan for an exact target or viewer URL without Claude, or revise a draft. */
  draft(input: DraftRequest, runId?: string): Promise<Plan>;
  stopDraft(runId: string): Promise<void>;
  /**
   * Start a request or a project plan. Exact requests are queued without Claude. Everything else
   * starts a Claude run whose progress appears in `State.runs`. Resolves to the run ID at once.
   */
  startRun(input: RunRequest): Promise<string>;
  answerRun(runId: string, answer: string): Promise<void>;
  stopRun(runId: string): Promise<void>;
  knownReferences(items: PlanItem[]): Promise<KnownReference[]>;
  savePlan(plan: Plan): Promise<Plan>;
  approve(plan: Plan): Promise<void>;
  account(
    action:
      | 'add'
      | 'rename'
      | 'default'
      | 'check'
      | 'remove'
      | 'open'
      /** Close the sign-in window and confirm the session. */
      | 'done'
      /** Clear cookies and site data for the account. */
      | 'clear'
      /** Resume an account that stopped on a block. */
      | 'resume',
    id: string,
    label?: string,
  ): Promise<void>;
  job(
    action:
      | 'open'
      | 'capture'
      | 'retry'
      | 'cancel'
      /** Move a blocked job to another of the user's own accounts. `accountId` is required. */
      | 'reassign',
    id: string,
    accountId?: string,
  ): Promise<void>;
  /**
   * Save the account's site sign-in, encrypted by the operating system, or forget it with `null`.
   * With a saved password CodePull signs the account in again when the site signs it out.
   */
  sitePassword(
    accountId: string,
    credentials: { username: string; password: string } | null,
  ): Promise<void>;
  pause(paused: boolean): Promise<void>;
  derivePartial(pullId: string, retainedIds: string[], reason: string): Promise<string>;
  importSample(): Promise<string>;
  pull(id: string): Promise<PullDetail>;
  /**
   * `delete` moves a pull to the trash. When it was the current revision of its section and an
   * earlier revision is kept, that one becomes current again and the answer names it. `putBack`
   * returns a pull from the trash to the library and says whether it is current again.
   * `emptyTrash` deletes the documents of every pull in the trash; `prune` deletes those of
   * earlier versions beyond the number kept, and leaves the trash alone. `refresh` queues a fresh
   * pull of the section with the account it was pulled with and names its job; while one is still
   * waiting, it names that one and queues nothing more.
   */
  library(
    action: 'review' | 'delete' | 'putBack' | 'refresh' | 'reveal' | 'rerender' | 'prune' | 'emptyTrash',
    id: string,
  ): Promise<LibraryOutcome | void>;
  exportPull(id: string, format: 'pdf' | 'docx'): Promise<boolean>;
  exportIndex(): Promise<boolean>;
  /** Each ticked pull as a combined PDF would hold it, and how long its contents page is. */
  combinePreview(pullIds: string[]): Promise<CombinePreview>;
  /**
   * Ticked pulls in one PDF, in the order given, after a contents page: each section's verified
   * pages unchanged, checked page for page. The user chooses where. Null when they cancel.
   */
  combine(request: CombineRequest): Promise<CombineResult | null>;
  /** Show the combined PDF or folder made last in the file manager. */
  revealCombined(): Promise<void>;
  bundle(planId: string): Promise<string | null>;
  /**
   * Render every document of the plan's last bundle again from its saved capture, with no page
   * loads, and write a new bundle beside the delivered one. Only documents whose content changed
   * are rebuilt; the delivered bundle is left as it is. Resolves to the new bundle's folder.
   */
  reissue(planId: string): Promise<string>;
  revealBundle(planId: string): Promise<void>;
  zipBundle(planId: string): Promise<boolean>;
  settings(patch: Partial<Settings>): Promise<void>;
  key(action: 'set' | 'remove' | 'models', value?: string): Promise<void>;
  search(query: string): Promise<Pull[]>;
  /** Jurisdictions are bundled. Codes come from the cached site index and may browse one page. */
  catalog(action: 'jurisdictions'): Promise<CatalogJurisdiction[]>;
  catalog(
    action: 'codes',
    jurisdiction: string,
    accountId?: string,
    refresh?: boolean,
  ): Promise<CatalogCode[]>;
  /**
   * `export` saves redacted logs and environment details. `outline` saves the structure of the
   * page open in an account window (tags, classes, computed styles and text lengths, never text).
   */
  diagnostics(action: 'export' | 'outline', accountId?: string): Promise<boolean>;
  /**
   * Record in the activity log that a screen failed while drawing, or that the screens met an
   * error nothing caught. The log keeps the error's kind, its message without credentials or
   * quoted text, and where it was thrown; a few a minute at most.
   */
  reportProblem(problem: ScreenProblem): Promise<void>;
  /** Remove the database rows, documents, browser profiles and saved key, then quit. */
  wipeAll(confirm: 'WIPE'): Promise<void>;
  /**
   * Delete every pull, document, plan, queued job, request, bundle, catalog entry and log line.
   * Settings, the API key, accounts, their saved passwords and their sign-in sessions stay.
   */
  clearContent(confirm: 'DELETE'): Promise<void>;
  /**
   * Take one entry, or every entry, off the home screen's recent list. Nothing is deleted: a pull
   * stays in the library, and a request keeps its plan, its pulls and its cost.
   */
  dismiss(list: 'requests' | 'pulls', id?: string): Promise<void>;
  /**
   * Ask GitHub for the latest release and compare it with this copy. Only on the user's request.
   * Never rejects for a network problem: the answer says why the check could not finish.
   */
  checkForUpdates(): Promise<UpdateCheck>;
  /**
   * Open the release page of the version the last check found, or the latest release, in the
   * default browser. The address is built by the main process; the screens cannot choose it.
   */
  openDownloadPage(): Promise<void>;
}
declare global {
  interface Window {
    codepull: Bridge;
  }
}
