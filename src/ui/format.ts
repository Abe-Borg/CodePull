import type {
  AgentRun,
  BlockReason,
  Fact,
  Job,
  JobStatus,
  LibraryOutcome,
  Plan,
  PlanItem,
  ScopeKind,
  Target,
  TextBasis,
} from '../shared/bridge';
import { uniqueJobs } from '../shared/claude-cost';
import { captureDateTime } from '../shared/pull-status';

export type Tone = 'good' | 'warn' | 'bad' | 'info' | 'plain';
export interface Label {
  label: string;
  tone: Tone;
}

export function readable(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).replace(
    /^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/,
    '',
  );
}
export function dateTime(iso?: string) {
  if (!iso || !Number.isFinite(Date.parse(iso))) return '—';
  return captureDateTime(iso);
}
/** A day, written out: "19 November 2026" in the reader's own order. */
export function calendarDate(iso?: string) {
  if (!iso || !Number.isFinite(Date.parse(iso))) return '';
  return new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
}
export function clockTime(iso?: string) {
  if (!iso || !Number.isFinite(Date.parse(iso))) return '';
  return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}
export const compact = (value: number) =>
  Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(value);
export function money(usd: number) {
  if (!Number.isFinite(usd) || usd <= 0) return '$0.00';
  return usd < 0.01 ? 'under $0.01' : '$' + usd.toFixed(2);
}
/** A rough spoken duration: "40 seconds", "3 minutes", "1 hour 20 minutes". */
export function duration(seconds: number) {
  const s = Math.max(0, Math.round(seconds));
  if (s < 90) return s + (s === 1 ? ' second' : ' seconds');
  const minutes = Math.round(s / 60);
  if (minutes < 90) return minutes + ' minutes';
  const hours = Math.floor(minutes / 60),
    rest = minutes % 60;
  return hours + (hours === 1 ? ' hour' : ' hours') + (rest ? ' ' + rest + ' minutes' : '');
}
export const plural = (count: number, one: string, many = one + 's') =>
  count + ' ' + (count === 1 ? one : many);

export const jobStatus: Record<JobStatus, Label> = {
  queued: { label: 'Waiting', tone: 'plain' },
  searching: { label: 'Finding the page', tone: 'info' },
  extracting: { label: 'Reading the section', tone: 'info' },
  checking: { label: 'Checking the documents', tone: 'info' },
  complete: { label: 'Done', tone: 'good' },
  blocked: { label: 'Needs attention', tone: 'warn' },
  failed: { label: 'Failed', tone: 'bad' },
  cancelled: { label: 'Cancelled', tone: 'plain' },
};
export const blockReason: Record<BlockReason, string> = {
  paywall: 'Subscription needed',
  challenge: 'Human check',
  rate_limited: 'Asked to slow down',
  session_expired: 'Sign-in expired',
  not_found: 'Section not found',
  layout_changed: 'Page not recognised',
  network: 'Network problem',
  verification_failed: 'Check failed',
  user_action_required: 'Needs your action',
};
export function accountStatus(status: string): Label {
  switch (status) {
    case 'ok':
      return { label: 'Signed in', tone: 'good' };
    case 'needs_login':
      return { label: 'Sign-in needed', tone: 'warn' };
    case 'expired':
      return { label: 'Sign-in expired', tone: 'warn' };
    case 'blocked':
      return { label: 'Stopped', tone: 'bad' };
    case 'unconfirmed':
      return { label: 'Sign-in not confirmed', tone: 'warn' };
    default:
      return { label: status.replaceAll('_', ' '), tone: 'plain' };
  }
}
export const runStatus: Record<AgentRun['status'], Label> = {
  running: { label: 'Working', tone: 'info' },
  awaiting_user: { label: 'Waiting for you', tone: 'warn' },
  complete: { label: 'Finished', tone: 'good' },
  failed: { label: 'Could not finish', tone: 'bad' },
  cancelled: { label: 'Stopped', tone: 'plain' },
};
export const planStatus: Record<'draft' | 'approved' | 'complete', Label> = {
  draft: { label: 'Draft', tone: 'warn' },
  approved: { label: 'Running', tone: 'info' },
  complete: { label: 'Complete', tone: 'good' },
};
export const confidence: Record<Fact['confidence'], Label & { hint: string }> = {
  stated: { label: 'Stated', tone: 'good', hint: 'Your notes say this.' },
  inferred: { label: 'Inferred', tone: 'warn', hint: 'Claude worked this out. Check it.' },
  unknown: { label: 'Unknown', tone: 'bad', hint: 'Your notes do not say. Fill it in if you know.' },
};
export const originLabel: Record<NonNullable<PlanItem['origin']>, string> = {
  user: 'Added by you',
  project_fact: 'From your notes',
  xref: 'Cross-reference',
  agent_suggestion: 'Suggested by Claude',
};
export const scopeLabel: Record<ScopeKind, string> = {
  section: 'Whole section',
  subsection: 'Subsection',
  article: 'Article',
  chapter: 'Chapter',
  custom: 'Selected parts',
};
export const basisLabel: Record<TextBasis, string> = {
  jurisdiction_adopted: 'As adopted',
  model_via_unamended_page: 'Model text',
};
export const sectionLabel = (t: Pick<Target, 'section' | 'scope'>) =>
  (t.scope === 'article' ? 'Article ' : t.scope === 'chapter' ? 'Chapter ' : '§ ') + (t.section || '—');

/** A reason as a person reads it, without the internal marker of where a citation was found. */
export const plainReason = (reason: string) => reason.replace(/ in source block [\w-]+(?=\.?$)/, '');

export const isRunning = (status: JobStatus) =>
  status === 'searching' || status === 'extracting' || status === 'checking';
/** Work the queue still owes: waiting, running or stopped for the user. */
export const isOpen = (status: JobStatus) =>
  status === 'queued' || status === 'blocked' || isRunning(status);

export function sameTarget(a: Target, b: Target) {
  return (
    a.codeId === b.codeId &&
    a.edition === b.edition &&
    a.jurisdiction === b.jurisdiction &&
    a.section === b.section &&
    a.scope === b.scope &&
    (a.scope !== 'custom' || JSON.stringify(a.selection) === JSON.stringify(b.selection))
  );
}
/** The library's rows while the screen stays open, from `keepPlaces`. */
export interface Places<T> {
  /** The rows in the order the screen shows them. */
  rows: T[];
  /** Each pull just replaced by a newer pull of its section, and the pull that took its place. */
  replaced: Map<string, string>;
  /** Pulls that took an earlier pull's place while the screen was open, so out of date order. */
  kept: Set<string>;
}
/**
 * Where the library's rows go while the screen stays open. A section pulled again takes its
 * earlier row's place instead of jumping to the top, so nothing moves under the user's mouse. Every
 * other row is in the order given (newest first), so a pull new to the screen, such as one put back
 * from the trash, goes before the next of them that follows it there. The screen starts from the
 * given order each time it opens (`before` undefined).
 */
export function keepPlaces<T extends { id: string; target: Target }>(
  before: Places<T> | undefined,
  now: T[],
): Places<T> {
  const listed = new Set(now.map((p) => p.id));
  const seen = new Set(before?.rows.map((p) => p.id));
  const arrived = now.filter((p) => !seen.has(p.id));
  const replaced = new Map<string, string>();
  const order: string[] = [];
  for (const old of before?.rows ?? []) {
    if (listed.has(old.id)) {
      order.push(old.id);
      continue;
    }
    const next = arrived.find(
      (p) => ![...replaced.values()].includes(p.id) && sameTarget(p.target, old.target),
    );
    if (next) {
      replaced.set(old.id, next.id);
      order.push(next.id);
    }
  }
  const kept = new Set([...(before?.kept ?? [])].filter((id) => listed.has(id)));
  for (const id of replaced.values()) kept.add(id);
  for (const p of arrived.filter((p) => !kept.has(p.id))) {
    const next = now.slice(now.indexOf(p) + 1).find((q) => !kept.has(q.id) && order.includes(q.id));
    order.splice(next ? order.indexOf(next.id) : order.length, 0, p.id);
  }
  const byId = new Map(now.map((p) => [p.id, p]));
  return { rows: order.map((id) => byId.get(id)!), replaced, kept };
}
/**
 * Whether a library row offers Undo for its job: only one this screen put in the queue, still
 * waiting, that no other plan waits on. Cancelling a job ends it for every plan that shares it.
 */
export const undoable = (job: Job, jobs: readonly Job[], mine: readonly string[]) =>
  job.status === 'queued' && mine.includes(job.id) && jobs.filter((j) => j.id === job.id).length === 1;
/**
 * The pulls the queue still owes, each counted once. The job list holds a job that two plans share
 * once for each of them, so a count of its rows would count that pull twice.
 */
export const openJobs = (jobs: readonly Job[]) => uniqueJobs(jobs).filter((j) => isOpen(j.status));

/** One row of the queue: a pull, once, however many plans wait on it. */
export interface QueueRow {
  job: Job;
  /** How many plans wait on this pull. More than one when two plans asked for the same pull. */
  plans: number;
}
/**
 * The queue as it is listed: the plans in the order given (newest first), and inside a plan its
 * pulls in the plan's own order, as a whole code lists its chapters. A pull that several plans
 * wait on is listed once, under the first of those plans. `all` is every job, to count the plans
 * that wait on a pull when `jobs` is a filtered part of them.
 */
export function queueRows(
  jobs: readonly Job[],
  plans: readonly Pick<Plan, 'id' | 'items'>[],
  all: readonly Job[] = jobs,
): QueueRow[] {
  const planAt = new Map(plans.map((p, at) => [p.id, at]));
  const itemAt = new Map<string, number>();
  for (const p of plans) p.items.forEach((item, at) => itemAt.set(item.id, at));
  const waiting = new Map<string, Set<string>>();
  for (const j of all) waiting.set(j.id, (waiting.get(j.id) ?? new Set()).add(j.planId));
  const ordered = jobs
    .map((job, at) => ({
      job,
      at,
      plan: planAt.get(job.planId) ?? plans.length,
      item: itemAt.get(job.itemId) ?? Number.MAX_SAFE_INTEGER,
    }))
    // A job whose plan or item is not listed keeps the place it came in, after the others.
    .sort((a, b) => a.plan - b.plan || a.item - b.item || a.at - b.at);
  const rows = new Map<string, QueueRow>();
  for (const { job } of ordered)
    if (!rows.has(job.id)) rows.set(job.id, { job, plans: waiting.get(job.id)?.size ?? 1 });
  return [...rows.values()];
}

/** What a plan is, as the Plans table names it. A whole code is drafted like a quick pull but is not one. */
export const planKind = (plan: Pick<Plan, 'mode' | 'harvest'>) =>
  plan.harvest ? 'Whole code' : plan.mode === 'quick' ? 'Quick pull' : 'Project plan';
/** A plan whose progress the queue shows as a bar: a project plan or a whole code, once approved. */
export const showsProgress = (plan: Pick<Plan, 'mode' | 'harvest' | 'status'>) =>
  (plan.mode === 'project' || !!plan.harvest) && plan.status !== 'draft';

/**
 * A request the user made: a plain-language request or a project plan. The queue's own Claude runs
 * (its search for a page, its look at a page) are part of a pull and are shown with that pull.
 */
export const isUserRun = (run: Pick<AgentRun, 'kind'>) =>
  run.kind === 'request' || run.kind === 'project_plan';
/** The request the home page shows: the one chosen, or else one that is working or waiting. */
export function runToShow(runs: readonly AgentRun[], chosen: string): AgentRun | undefined {
  const own = runs.filter(isUserRun);
  return (
    own.find((r) => r.id === chosen) ??
    own.find((r) => r.status === 'running' || r.status === 'awaiting_user')
  );
}

/**
 * What to say once a pull is removed from the library. Removing the current pull of a section makes
 * the version before it current again, when there is one: the user is told, since the section is
 * still in the library.
 */
export const removedNotice = (outcome: LibraryOutcome | void) =>
  outcome?.restoredPullId
    ? 'Pull moved to the trash. The earlier version of this section is current again.'
    : 'Pull moved to the trash. You can put it back from the Library’s Trash.';
/** What putting a pull back from the trash did. */
export const putBackNotice = (outcome: LibraryOutcome | void) =>
  outcome?.putBack === 'earlier'
    ? 'Pull put back as an earlier version. A newer pull of this section is current.'
    : 'Pull put back in the library.';

/** How far a set of jobs has got. Cancelled jobs are left out of the total. */
export function progress(jobs: Job[]) {
  const counted = jobs.filter((j) => j.status !== 'cancelled');
  return {
    total: counted.length,
    done: counted.filter((j) => j.status === 'complete').length,
    stopped: counted.filter((j) => j.status === 'blocked' || j.status === 'failed').length,
  };
}
