/**
 * The contract between the Claude tool loop and the rest of the app.
 *
 * Tools are thin: validate arguments, call one method here, bound and sanitize the result. Every
 * method returns metadata only. None accepts or returns document text, a URL chosen by the model,
 * a credential, or page HTML. Site-derived strings are in fields named `untrusted_*`.
 */
import type { AgentRun, Fact, ModelPrice, RunQuestion, Settings } from '../shared/bridge';
import type { ProjectFacts } from '../shared/project-facts';

export type ServiceErrorCode =
  | 'invalid_args'
  | 'not_found'
  | 'blocked'
  | 'needs_user'
  | 'budget_exceeded'
  | 'not_approved'
  | 'account_unavailable'
  | 'internal';
/** The only error a service throws on purpose. Anything else is reported to the model as `internal`. */
export class ServiceError extends Error {
  constructor(
    public readonly code: ServiceErrorCode,
    message: string,
    public readonly retryable = false,
    /** Whitelisted scalars for the model, e.g. `{ blocked_reason: 'session_expired' }`. */
    public readonly detail: Record<string, string | number | boolean> = {},
  ) {
    super(message);
    this.name = 'ServiceError';
  }
}

export type TextBasis = 'jurisdiction_adopted' | 'model_via_unamended_page';
export type ScopeKind = 'section' | 'subsection' | 'article' | 'chapter';
export type AdoptionStatus = 'with_amendments' | 'without_amendments' | 'unknown';

/** What Claude may know about an account. Never a login hint, cookie or credential. */
export interface AccountView {
  account_id: string;
  label: string;
  site_id: string;
  status: 'ok' | 'needs_login' | 'expired' | 'blocked' | 'unconfirmed';
  is_default: boolean;
  last_verified_at?: string;
}

export interface LibraryHit {
  pull_id: string;
  site_id: string;
  jurisdiction: string;
  code_id: string;
  edition: string;
  section: string;
  scope_kind: string;
  pulled_at: string;
  age_days: number;
  verify_status: string;
  needs_review: boolean;
  is_model_text: boolean;
  account_label: string;
  stale: boolean;
}
export interface SearchLibraryArgs {
  query?: string;
  site_id?: string;
  jurisdiction?: string;
  code_id?: string;
  edition?: string;
  section?: string;
  limit?: number;
}

export interface SiteCode {
  jurisdiction: string;
  code_id: string;
  edition: string;
  untrusted_title: string;
}
export interface ListSiteCodesArgs {
  site_id: string;
  jurisdiction: string;
  account_id?: string;
  refresh?: boolean;
}
export interface ListSiteCodesResult {
  jurisdiction: string;
  codes: SiteCode[];
  fetched_at?: string;
  from_cache: boolean;
  /** True when this call loaded the site's index page (one paced page load). */
  browsed: boolean;
}

export interface ResolveCodeArgs {
  site_id?: string;
  code_name: string;
  edition?: string;
  jurisdiction?: string;
  section: string;
  scope?: { kind: ScopeKind };
  text_basis?: TextBasis;
}
export interface TargetCandidate {
  /** Opaque, server-issued. The only way to name a page to another tool. */
  ref: string;
  site_id: string;
  jurisdiction: string;
  code_id: string;
  edition: string;
  section: string;
  scope_kind: ScopeKind;
  text_basis: TextBasis;
  untrusted_title: string;
  /** `unverified_banner` until a page of this code has been opened. */
  banner_status: 'unverified_banner' | AdoptionStatus;
  /** How the page address is known. `needs_toc` costs one extra page load to read the contents. */
  location: 'exact' | 'catalog' | 'guess' | 'needs_toc';
  in_library?: LibraryHit;
}
export interface ResolveCodeResult {
  candidates: TargetCandidate[];
  /** Why more than one candidate remains, in words the model can relay as one question. */
  ambiguity?: string;
  /** What to call next when nothing resolved, e.g. list_site_codes for a jurisdiction. */
  hint?: string;
}

export interface PageIdentity {
  ref: string;
  source_url: string;
  jurisdiction: string;
  code_id: string;
  edition: string;
  untrusted_title: string;
  adoption_status: AdoptionStatus;
  untrusted_adoption_banner?: string;
  untrusted_chapter_label?: string;
  untrusted_article_label?: string;
  /** Up to 60 section markers printed on the page, in order. Markers only. */
  heading_markers: string[];
  /** Whether the candidate's own section heading is on the page. */
  section_found: boolean;
}

export interface SearchHit {
  ref: string;
  kind: 'code' | 'chapter' | 'section';
  jurisdiction: string;
  code_id: string;
  section?: string;
  untrusted_title: string;
}
export interface SiteSearchArgs {
  account_id: string;
  query: string;
  jurisdiction?: string;
  code_id?: string;
}

export interface GetSectionArgs {
  account_id: string;
  ref: string;
  section?: string;
  scope?: {
    kind: ScopeKind | 'custom';
    marker?: string;
    skip_markers?: string[];
    reason?: string;
  };
  force_refresh?: boolean;
}
export interface SectionOutlineEntry {
  marker: string;
  untrusted_title: string;
  depth: number;
}
export interface GetSectionResult {
  /** Present for a fresh, unsaved extraction. */
  candidate_id?: string;
  /** Present when the library already holds this exact target and no refresh was asked for. */
  pull_id?: string;
  from_cache: boolean;
  target: {
    jurisdiction: string;
    code_id: string;
    edition: string;
    section: string;
    scope_kind: string;
  };
  source_url: string;
  pulled_at: string;
  adoption_status: AdoptionStatus;
  untrusted_adoption_banner?: string;
  untrusted_header_line: string;
  /** At most 60 entries, titles at most 100 characters. Never body text. */
  outline: SectionOutlineEntry[];
  counts: { blocks: number; headings: number; list_items: number; notes: number; gaps: number };
  verify: {
    status: 'verified' | 'verified_with_warnings' | 'failed';
    warnings: { code: string; message: string }[];
  };
  needs_review: boolean;
  /** A visible remark, e.g. that a deeper target was narrowed to its enclosing subsection. */
  note?: string;
}

export interface VerifySummary {
  id: string;
  status: 'verified' | 'verified_with_warnings' | 'failed';
  checks: Record<string, 'pass' | 'fail' | 'skipped'>;
  warnings: { code: string; message: string }[];
  needs_review: boolean;
}
export interface RenderArgs {
  candidate_id?: string;
  pull_id?: string;
  formats?: ('pdf' | 'docx')[];
  include_adoption_table?: boolean;
}
export interface RenderResult {
  files: { kind: 'pdf' | 'docx'; path_label: string }[];
}
export interface SavePullResult {
  pull_id: string;
  superseded_pull_id?: string;
  pulled_at: string;
  text_changed: boolean;
}

export interface PlanPullItem {
  site_id?: string;
  code_name: string;
  edition?: string;
  jurisdiction?: string;
  section: string;
  scope?: { kind: ScopeKind };
  text_basis?: TextBasis;
  reason: string;
  evidence_fact_ids?: string[];
  priority?: number;
}
export interface PlanPullsResult {
  plan_id: string;
  status: 'awaiting_approval';
  /** How many of the model's own items the plan holds. */
  accepted: number;
  /**
   * Items the user had added to the draft by hand, kept after the model's own. A re-plan never
   * drops them. An item the model also listed is not counted here: it is one of `accepted`.
   */
  carried_over: number;
  /** The user's own items that did not fit within the software's limit for one plan. Absent when all fit. */
  not_carried_over?: number;
  /** The user gave this draft a title of their own, which was kept in place of the one submitted. */
  title_kept?: true;
  items: {
    index: number;
    jurisdiction: string;
    code_id: string;
    edition: string;
    section: string;
    in_library: boolean;
    pulled_at?: string;
  }[];
  /** Items the software refused. The model fixes or drops them and calls plan_pulls again. */
  rejected: {
    index: number;
    code: 'unresolved' | 'ambiguous' | 'duplicate' | 'over_cap' | 'invalid';
    message: string;
  }[];
}
export interface EnqueueArgs {
  plan_id?: string;
  single?: {
    ref: string;
    account_id: string;
    section?: string;
    scope?: { kind: ScopeKind };
    force_refresh?: boolean;
  };
}
export interface EnqueueResult {
  job_ids: string[];
  satisfied_from_cache: number;
  pull_ids: string[];
}
export interface XrefList {
  pull_id: string;
  section_refs: {
    canonical: string;
    raw: string;
    same_code: boolean;
    in_library: boolean;
    /** Only when the text-sharing setting is `excerpts`. */
    untrusted_context?: string;
  }[];
  /** NFPA extract locators such as [20:9.2.3.4]. Listed, never followed. */
  extract_locators: string[];
  /** Other standards named in the text. Listed, never followed. */
  external: string[];
}
export interface ExcerptArgs {
  pull_id: string;
  from_block: string;
  to_block: string;
}
export interface Excerpt {
  pull_id: string;
  from_block: string;
  to_block: string;
  untrusted_excerpt: string;
  truncated: boolean;
}

/** Per-call context the runtime supplies to every service method that browses or writes. */
export interface CallCtx {
  runId: string;
  kind: AgentRun['kind'];
  signal: AbortSignal;
  /**
   * What the user chose on the request form. The model cannot change these. `sourceUrl` is the page
   * address the user gave with the request: the software tries that page first for a ref of the same
   * code that has no page of its own. The model cannot supply one or change it.
   */
  options: { accountId?: string; includeDocx: boolean; forceRefresh: boolean; sourceUrl?: string };
  /** A short status line for the run log, e.g. "Opening California Electrical Code 2022…". */
  progress(text: string): void;
}

export interface AgentServices {
  listAccounts(siteId?: string): AccountView[];
  /** Exact-key lookup when jurisdiction, code_id, edition and section are all given; otherwise full-text. */
  searchLibrary(args: SearchLibraryArgs): LibraryHit[];
  /** Cached catalog. Loads the site's index page once when stale or `refresh` and an account is usable. */
  listSiteCodes(args: ListSiteCodesArgs, ctx: CallCtx): Promise<ListSiteCodesResult>;
  /** Pure lookup against the catalog and library. Never loads a page. */
  resolveCode(args: ResolveCodeArgs): ResolveCodeResult;
  /** One paced page load. Throws ServiceError('blocked') with `blocked_reason` on a stop state. */
  openPage(args: { account_id: string; ref: string }, ctx: CallCtx): Promise<PageIdentity>;
  /** Searches the site's contents and the headings of pages already opened. At most 10 hits. */
  siteSearch(args: SiteSearchArgs, ctx: CallCtx): Promise<SearchHit[]>;
  /** Navigate, extract, build, verify and render. The candidate stays unsaved until savePull. */
  getSection(args: GetSectionArgs, ctx: CallCtx): Promise<GetSectionResult>;
  verify(args: { candidate_id?: string; pull_id?: string }): VerifySummary;
  renderDocument(args: RenderArgs, ctx: CallCtx): Promise<RenderResult>;
  /** Refuses a candidate whose verification failed. */
  savePull(args: { candidate_id: string; note?: string }, ctx: CallCtx): Promise<SavePullResult>;
  recordProjectFacts(facts: ProjectFacts, ctx: CallCtx): { fact_ids: string[]; rows: Fact[] };
  /** Creates or replaces this run's draft plan. It is not executed until the user approves it. */
  planPulls(args: { title: string; items: PlanPullItem[] }, ctx: CallCtx): PlanPullsResult;
  /** Throws ServiceError('not_approved') for a plan the user has not approved. */
  enqueue(args: EnqueueArgs, ctx: CallCtx): EnqueueResult;
  listXrefs(pullId: string): XrefList;
  /** Throws ServiceError('invalid_args') unless the text-sharing setting is `excerpts`. */
  readExcerpt(args: ExcerptArgs): Excerpt;
}

/** A persisted run. `messages` is the exact API transcript needed to resume a suspended run. */
export interface RunRecord {
  id: string;
  kind: AgentRun['kind'];
  status: AgentRun['status'];
  request: string;
  model: string;
  /** Opaque to the store. No secrets and no page HTML. */
  messages: unknown[];
  question?: RunQuestion;
  log: { at: string; text: string }[];
  summary?: string;
  result: { planId?: string; pullIds: string[]; jobIds: string[] };
  options: CallCtx['options'] & { previousPlanId?: string };
  usage: AgentRun['usage'];
  /** The queue job this run worked for (a search for its page, a look at the page), so its cost shows on the job. */
  jobId?: string;
  /** Hash of the system prompt, tool definitions and site notes this run was started with. */
  promptHash: string;
  createdAt: string;
  updatedAt: string;
}
export interface RunStore {
  create(run: RunRecord): void;
  save(run: RunRecord): void;
  get(id: string): RunRecord | undefined;
  list(limit: number): RunRecord[];
}

export type { ModelPrice };
/** US dollars per million tokens, keyed by model ID. An editable estimate, never a bill. */
export type Pricing = Record<string, ModelPrice>;

export interface AgentDeps {
  services: AgentServices;
  runs: RunStore;
  settings(): Settings;
  /** The saved Anthropic key, read at call time. Never logged, never sent to the model. */
  apiKey(): Promise<string | undefined>;
  /** Plain-text notes about the site, loaded from assets. At most 4 KB. */
  siteNotes(): string;
  pricing(): Pricing;
  /** Values the outbound scanner must refuse in addition to its patterns, e.g. account login hints. */
  secrets(): string[];
  /** Tell the renderer that run state changed. */
  changed(): void;
  now?: () => number;
}
