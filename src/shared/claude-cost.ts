/**
 * What Claude has cost while the queue works, and what it may still cost. Pure functions, shared by
 * the main process and the screens.
 *
 * Most pulls never call Claude: the catalog and the page reader find and read the page by
 * themselves. Claude is asked for one pull only when CodePull cannot place it: once to search the
 * code's contents (a `fallback_nav` run within `QUEUE_SEARCH_TOKENS` in `src/agent/budget.ts`), then,
 * if the user allowed it, once to look at the page (`VISUAL_LIMITS` in `src/agent/visual.ts`). Both
 * budgets are fixed, unlike requests and plans, which have no token limits. Each call stops at its
 * budget, so what one pull can cost has a ceiling, and what the queue can still cost is that ceiling
 * times the pulls still to run.
 *
 * Every figure is an estimate from the price list in the app (`assets/pricing.json`), never a bill.
 */
import type { ClaudeOutlook, ClaudeSpend, Job, ModelPrice } from './bridge';

/** How many finished pulls the projection looks back over. */
export const HISTORY_PULLS = 200;
/** Fewer finished pulls than this say too little to project from. */
export const HISTORY_MIN = 10;

const PER_MILLION = 1_000_000;

/** The dearest rate an input token can be billed at: plain input, a cache write or a cache read. */
const inputRate = (price: ModelPrice) => Math.max(price.input, price.cacheWrite, price.cacheRead);

/**
 * The most one run can cost when it sends at most these tokens and receives at most these. Every
 * input token is priced at the dearest input rate: a search's requests may miss the cache, and are
 * then billed as cache writes.
 */
export function runCeiling(price: ModelPrice, inputTokens: number, outputTokens: number): number {
  return (
    (Math.max(0, inputTokens) * inputRate(price) + Math.max(0, outputTokens) * price.output) /
    PER_MILLION
  );
}

export interface PullCeiling {
  /** A search of the code's contents for the page, within its fixed budgets. */
  search: number;
  /** A look at the page, at its fixed limits. Part of `total` only while the setting is on. */
  look: number;
  lookOn: boolean;
  /** The most Claude can cost on one pull. 0 when the queue cannot call Claude at all. */
  total: number;
}

/** A model's listed price. Undefined when the price list has none for it. */
export const priceOf = (outlook: ClaudeOutlook, model = outlook.model): ModelPrice | undefined =>
  Object.hasOwn(outlook.prices, model) ? outlook.prices[model] : undefined;

/**
 * What Claude can cost on one pull, from the fixed budgets and the model's prices (the queue's model
 * unless another is named). Undefined when the price list has no price for the model: the cost is
 * then unknown, not nothing.
 */
export function pullCeiling(
  outlook: ClaudeOutlook,
  lookOn: boolean,
  model = outlook.model,
): PullCeiling | undefined {
  const price = priceOf(outlook, model);
  if (!price) return undefined;
  // A search runs with `limitsFor('fallback_nav')`. Its input budget is checked against each request
  // before it is sent, so its input never passes the budget. Its output budget is checked before each
  // request too, so the last reply may cross it by up to one whole reply. The look checks its input
  // the same way, and asks for no more than its step limit times its output for one step.
  const search = runCeiling(
    price,
    outlook.search.inputTokens,
    outlook.search.outputTokens + outlook.search.perCall,
  );
  const look = runCeiling(price, outlook.look.inputTokens, outlook.look.outputTokens);
  return { search, look, lookOn, total: outlook.available ? search + (lookOn ? look : 0) : 0 };
}

/** What Claude cost per pull over the last finished pulls. Undefined with too few of them. */
export function averagePerPull(outlook: ClaudeOutlook): number | undefined {
  const { pulls, estCostUsd } = outlook.history;
  return pulls >= HISTORY_MIN ? estCostUsd / pulls : undefined;
}

export interface Projection {
  /** The most Claude can cost on these pulls. Undefined when the model has no listed price. */
  ceilingUsd?: number;
  /**
   * What these pulls would cost at the average of the last finished pulls, never above the ceiling.
   * Undefined without enough history, or without a price.
   */
  likelyUsd?: number;
}

/** What Claude may cost on this many pulls that have not run yet. */
export function project(
  pulls: number,
  outlook: ClaudeOutlook,
  ceiling: PullCeiling | undefined,
): Projection {
  if (!ceiling) return {};
  const ceilingUsd = Math.max(0, pulls) * ceiling.total;
  const average = averagePerPull(outlook);
  return {
    ceilingUsd,
    ...(average !== undefined && { likelyUsd: Math.min(ceilingUsd, Math.max(0, pulls) * average) }),
  };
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

export interface QueueOutlook extends Projection {
  /** Recorded so far on these jobs. */
  spent: ClaudeSpend;
  /** Jobs still to run, each of which may call Claude. */
  remaining: number;
  /** Jobs Claude is working on right now. */
  working: Job[];
}

/**
 * Spent and still possible on a set of jobs. A job that is running counts in full toward what is
 * still possible, although part of it may already be spent: the ceiling errs high, never low.
 */
export function queueOutlook(
  jobs: readonly Job[],
  outlook: ClaudeOutlook,
  ceiling: PullCeiling | undefined,
): QueueOutlook {
  const unique = uniqueJobs(jobs);
  const remaining = unique.filter(stillToRun).length;
  return {
    spent: spentOn(unique),
    remaining,
    working: unique.filter(claudeWorking),
    ...project(remaining, outlook, ceiling),
  };
}
