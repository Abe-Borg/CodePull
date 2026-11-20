import type { RunUsage, Settings } from '../shared/bridge';
import type { RunKind } from './safety';
import type { Pricing } from './services';

/**
 * Hard stops for one run. A user who chooses to continue is granted one more allowance of the same
 * size. Tokens are not capped here: each call may use the model's whole output, and what a run sends
 * is bounded by its steps (see `docs/adr/0007-claude-tool-loop.md`).
 */
export interface Limits {
  maxIterations: number;
  /** Time the run spends working. Waiting for the user's answer does not count. */
  wallClockMs: number;
  maxToolErrorsInARow: number;
  /** Output ceiling for one model call when the Models API did not report the model's own. */
  fallbackTokensPerCall: number;
  /**
   * Token budgets, only for the queue's search for a page (`fallback_nav`), which nobody watches.
   * Not a setting: they keep what one queued pull can cost bounded, so the queue can show it
   * (`src/shared/claude-cost.ts`). Requests and plans have none. Input is checked against the request
   * about to be sent, so it never passes its budget; output is checked before each request, so the
   * last reply may cross it by up to one reply.
   */
  tokens?: { input: number; output: number };
}

export const wallClockMs = 15 * 60_000;
export const maxToolErrorsInARow = 3;
/** Used only when the Models API reports no output maximum. Calls are streamed, so size is safe. */
export const fallbackTokensPerCall = 64_000;
/** What the queue's search for one page may send and receive in all. The owner's choice, 20 November 2026. */
export const QUEUE_SEARCH_TOKENS = Object.freeze({ input: 150_000, output: 24_000 });

export function limitsFor(kind: RunKind, settings: Settings): Limits {
  const b = settings.budgets;
  return {
    maxIterations: kind === 'project_plan' ? b.planIterations : b.requestIterations,
    wallClockMs,
    maxToolErrorsInARow,
    fallbackTokensPerCall,
    ...(kind === 'fallback_nav' && { tokens: { ...QUEUE_SEARCH_TOKENS } }),
  };
}

export const emptyUsage = (): RunUsage => ({
  iterations: 0,
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  estCostUsd: 0,
});

/** One model attempt as the API reports it. A request that fell back reports several. */
export interface AttemptUsage {
  model?: string | null;
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}
const count = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;

/** An estimate from the editable price list. An unknown model costs nothing here and never throws. */
export function estimateCost(model: string, usage: AttemptUsage, pricing: Pricing | undefined): number {
  const price = pricing?.[model];
  if (!price) return 0;
  return (
    (count(usage.input_tokens) * count(price.input) +
      count(usage.output_tokens) * count(price.output) +
      count(usage.cache_read_input_tokens) * count(price.cacheRead) +
      count(usage.cache_creation_input_tokens) * count(price.cacheWrite)) /
    1_000_000
  );
}

/**
 * Add what one response cost. When the response lists its attempts, those are the source of truth
 * because the top-level figures cover only the attempt that produced the returned message.
 */
export function addUsage(
  total: RunUsage,
  response: AttemptUsage & { iterations?: readonly (AttemptUsage & { type?: string })[] | null },
  model: string,
  pricing: Pricing | undefined,
): RunUsage {
  const sampled = (response.iterations ?? []).filter(
    (entry) => entry.type === 'message' || entry.type === 'fallback_message',
  );
  const attempts: AttemptUsage[] = sampled.length ? sampled : [response];
  const next = { ...total };
  for (const attempt of attempts) {
    next.input += count(attempt.input_tokens);
    next.output += count(attempt.output_tokens);
    next.cacheRead += count(attempt.cache_read_input_tokens);
    next.cacheWrite += count(attempt.cache_creation_input_tokens);
    next.estCostUsd += estimateCost(attempt.model || model, attempt, pricing);
  }
  return next;
}

export type BudgetStop = 'iterations' | 'input_tokens' | 'output_tokens' | 'wall_clock';

/**
 * Which limit, if any, the run has reached with the allowances granted so far. `nextInput` is an
 * upper bound on the input of the request about to be sent, for a run with token budgets.
 */
export function budgetStop(
  usage: RunUsage,
  limits: Limits,
  allowances: number,
  activeMs: number,
  nextInput = 0,
): BudgetStop | undefined {
  const granted = Math.max(1, allowances);
  if (usage.iterations >= limits.maxIterations * granted) return 'iterations';
  if (limits.tokens) {
    const sent = usage.input + usage.cacheRead + usage.cacheWrite;
    if (sent + nextInput > limits.tokens.input * granted) return 'input_tokens';
    if (usage.output >= limits.tokens.output * granted) return 'output_tokens';
  }
  if (activeMs >= limits.wallClockMs * granted) return 'wall_clock';
  return undefined;
}

export function describeStop(stop: BudgetStop, limits: Limits): string {
  const n = (value: number) => value.toLocaleString('en-US');
  switch (stop) {
    case 'iterations':
      return `its limit of ${n(limits.maxIterations)} steps`;
    case 'input_tokens':
      return `its budget of ${n(limits.tokens?.input ?? 0)} input tokens`;
    case 'output_tokens':
      return `its budget of ${n(limits.tokens?.output ?? 0)} output tokens`;
    case 'wall_clock':
      return `its time limit of ${n(Math.round(limits.wallClockMs / 60_000))} minutes`;
  }
}
