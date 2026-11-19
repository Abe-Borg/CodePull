export interface Target {
  jurisdiction: string;
  codeId: string;
  edition: string;
  section: string;
  scope: 'section' | 'subsection' | 'article' | 'chapter' | 'custom';
  selection?: { includeBlockIds: string[]; reason: string };
  textBasis: 'jurisdiction_adopted' | 'model_via_unamended_page';
}
export interface PlanItem extends Target {
  id: string;
  reason: string;
  included: boolean;
  forceRefresh: boolean;
  sourceUrl?: string;
  factIds?: string[];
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
  reviewedReferenceKeys?: string[];
  bundlePath?: string;
}
export interface Account {
  id: string;
  label: string;
  isDefault: boolean;
  status: string;
  checkedAt?: string;
  sessionCheckReason?: string;
}
export interface Job {
  id: string;
  planId: string;
  itemId: string;
  accountId: string;
  status: 'queued' | 'extracting' | 'checking' | 'complete' | 'blocked' | 'failed' | 'cancelled';
  target: Target;
  reason: string;
  detail: string;
  pullId?: string;
  pull?: PullReview;
  fromCache: boolean;
  attempt: number;
  updatedAt: string;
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
  accountLabel: string;
  isSample: boolean;
  isModelText: boolean;
  status: string;
  changed: boolean;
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
}
export interface Settings {
  model: string;
  plannerModel: string;
  stalenessDays: number;
  autoRefreshStale: boolean;
  acceptedTerms: boolean;
}
export interface Model {
  id: string;
  name: string;
  /** Maximum output reported by Anthropic; absent from older catalogs. */
  maxOutputTokens?: number;
}
export interface State {
  accounts: Account[];
  plans: Plan[];
  jobs: Job[];
  pulls: Pull[];
  settings: Settings;
  paused: boolean;
  hasKey: boolean;
  keyStorage: string;
  models: Model[];
  usage: { input: number; output: number };
  version: string;
  sampleAvailable: boolean;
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
export interface Bridge {
  state(): Promise<State>;
  subscribe(listener: () => void): () => void;
  draft(input: DraftRequest, runId?: string): Promise<Plan>;
  stopDraft(runId: string): Promise<void>;
  knownReferences(items: PlanItem[]): Promise<KnownReference[]>;
  savePlan(plan: Plan): Promise<Plan>;
  approve(plan: Plan): Promise<void>;
  account(
    action: 'add' | 'rename' | 'default' | 'check' | 'remove' | 'open',
    id: string,
    label?: string,
  ): Promise<void>;
  job(action: 'open' | 'capture' | 'retry' | 'cancel', id: string): Promise<void>;
  pause(paused: boolean): Promise<void>;
  derivePartial(pullId: string, retainedIds: string[], reason: string): Promise<string>;
  importSample(): Promise<string>;
  pull(id: string): Promise<PullDetail>;
  library(action: 'review' | 'delete' | 'refresh' | 'reveal' | 'rerender', id: string): Promise<void>;
  exportPull(id: string, format: 'pdf' | 'docx'): Promise<boolean>;
  exportIndex(): Promise<boolean>;
  bundle(planId: string): Promise<string | null>;
  revealBundle(planId: string): Promise<void>;
  zipBundle(planId: string): Promise<boolean>;
  settings(patch: Partial<Settings>): Promise<void>;
  key(action: 'set' | 'remove' | 'models', value?: string): Promise<void>;
  search(query: string): Promise<Pull[]>;
}
declare global {
  interface Window {
    codepull: Bridge;
  }
}
