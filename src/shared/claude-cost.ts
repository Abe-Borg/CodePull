/**
 * What Claude has cost while the queue works, and what it may still cost. Pure functions, shared by
 * the main process and the screens.
 *
 * Most pulls never call Claude: the catalog and the page reader find and read the page by
 * themselves. Claude is asked for one pull only when CodePull cannot place it: once to search the
 * code's contents (a `fallback_nav` run), then, unless the user turned it off, once to look at the
 * page (`lookForSection` in `src/agent/visual.ts`).
 *
 * No call has a token budget (the owner's decision, 1 December 2026), so one pull has no ceiling of
 * its own. What bounds all of Claude's work is the month's spending limit
 * (`Settings.spendLimitUsd`): once the month's estimate reaches it, nothing calls Claude. The
 * screens therefore show what was spent, what the rest will likely cost at the rate of the last
 * finished pulls, and what is left under the limit.
 *
 * Every figure is an estimate from the price list in the app (`assets/pricing.json`), never a bill.
 */
import type { ClaudeOutlook, ClaudeSpend, Job, ModelPrice } from './bridge';

/** How many finished pulls the projection looks back over. */
export const HISTORY_PULLS = 200;
/** Fewer finished pulls than this say too little to project from. */
export const HISTORY_MIN = 10;

/** A model's listed price. Undefined when the price list has none for it. */
export const priceOf = (outlook: ClaudeOutlook, model = outlook.model): ModelPrice | undefined =>
  Object.hasOwn(outlook.prices, model) ? outlook.prices[model] : undefined;

/** What Claude cost per pull over the last finished pulls. Undefined with too few of them. */
export function averagePerPull(outlook: ClaudeOutlook): number | undefined {
  const { pulls, estCostUsd } = outlook.history;
  return pulls >= HISTORY_MIN ? estCostUsd / pulls : undefined;
}

/**
 * The month's spending limit as it stands now: the estimate so far and the limit. `reached` is the
 * kill switch: while it is true, nothing calls Claude.
 */
export type SpendState = ClaudeOutlook['spend'];
/** The month's estimate against the limit. A limit of 0 is no limit. */
export function spendState(monthUsd: number, limitUsd: number): SpendState {
  const spent = Number.isFinite(monthUsd) && monthUsd > 0 ? monthUsd : 0;
  const limit = Number.isFinite(limitUsd) && limitUsd > 0 ? limitUsd : 0;
  return { monthUsd: spent, limitUsd: limit, reached: limit > 0 && spent >= limit };
}
/** What the user is told when the limit stops Claude. The same words on runs, pulls and screens. */
export function spendStopMessage(spend: Pick<SpendState, 'limitUsd'>): string {
  return `Claude is stopped: this month's estimated cost reached your limit of $${spend.limitUsd.toLocaleString('en-US')}. Raise the limit in Settings to go on, or wait for next month.`;
}

/**
 * What is left under the month's spending limit. Undefined when no limit is set. This is the most
 * all of Claude's work can still cost this month, give or take the one call that crosses the limit.
 */
export function leftUnderLimit(outlook: ClaudeOutlook): number | undefined {
  const { limitUsd, monthUsd } = outlook.spend;
  return limitUsd > 0 ? Math.max(0, limitUsd - monthUsd) : undefined;
}

/**
 * What this many pulls that have not run yet would cost at the average of the last finished pulls.
 * Undefined without enough history, or when the queue's model has no listed price: the cost is then
 * unknown, not nothing.
 */
export function likelyFor(pulls: number, outlook: ClaudeOutlook): number | undefined {
  if (!priceOf(outlook)) return undefined;
  const average = averagePerPull(outlook);
  return average === undefined ? undefined : Math.max(0, pulls) * average;
}

/** Nothing spent. */
export const noSpend = (): ClaudeSpend => ({
  estCostUsd: 0,
  tokens: 0,
  unpricedTokens: 0,
  running: false,
});

/** The sum of several pieces of work. */
export function addSpend(...spends: (ClaudeSpend | undefined)[]): ClaudeSpend {
  const total = noSpend();
  for (const spend of spends) {
    if (!spend) continue;
    total.estCostUsd += spend.estCostUsd;
    total.tokens += spend.tokens;
    total.unpricedTokens += spend.unpricedTokens;
    total.running ||= spend.running;
  }
  return total;
}

/**
 * One row per queue job. Two plans that ask for the same section share one job, and the job list
 * holds it once for each of them, with the same Claude spend.
 */
export function uniqueJobs(jobs: readonly Job[]): Job[] {
  return [...new Map(jobs.map((job) => [job.id, job])).values()];
}

/** What a set of jobs cost, each job counted once. */
export const spentOn = (jobs: readonly Job[]) => addSpend(...uniqueJobs(jobs).map((job) => job.claude));

/** Running now: the job's own Claude run is working, not a run left over from before a restart. */
export const claudeWorking = (job: Job) =>
  !!job.claude?.running &&
  (job.status === 'searching' || job.status === 'extracting' || job.status === 'checking');

/**
 * A job that may still call Claude without the user doing anything: waiting in the queue or
 * running. A stopped job runs again only when the user retries it.
 */
export const stillToRun = (job: Job) =>
  job.status === 'queued' ||
  job.status === 'searching' ||
  job.status === 'extracting' ||
  job.status === 'checking';

export interface QueueOutlook {
  /** Recorded so far on these jobs. */
  spent: ClaudeSpend;
  /** Jobs still to run, each of which may call Claude. */
  remaining: number;
  /** Jobs Claude is working on right now. */
  working: Job[];
  /** What the jobs still to run would cost at the rate of the last finished pulls. */
  likelyUsd?: number;
}

/** Spent and likely still to come on a set of jobs. */
export function queueOutlook(jobs: readonly Job[], outlook: ClaudeOutlook): QueueOutlook {
  const unique = uniqueJobs(jobs);
  const remaining = unique.filter(stillToRun).length;
  const likelyUsd = likelyFor(remaining, outlook);
  return {
    spent: spentOn(unique),
    remaining,
    working: unique.filter(claudeWorking),
    ...(likelyUsd !== undefined && { likelyUsd }),
  };
}
