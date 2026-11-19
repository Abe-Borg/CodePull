import type { Budgets, Pacing } from '../shared/bridge';

export interface Limit {
  min: number;
  max: number;
  initial: number;
}

/**
 * The hard limits the main process enforces, repeated as plain numbers so the sandboxed page does
 * not load the validation library. The source of truth is `src/shared/validation.ts`; the renderer
 * end-to-end test compares every field shown in Settings against it.
 */
export const pacingLimits: Record<keyof Pacing, Limit> = {
  minDelaySec: { min: 6, max: 600, initial: 12 },
  jitterSec: { min: 0, max: 120, initial: 8 },
  maxPerHour: { min: 1, max: 120, initial: 40 },
  maxPerDay: { min: 1, max: 600, initial: 250 },
  intraChapterDelayMs: { min: 500, max: 60_000, initial: 1500 },
  activeWorkers: { min: 1, max: 4, initial: 2 },
};
export const budgetLimits: Record<keyof Budgets, Limit> = {
  requestIterations: { min: 2, max: 40, initial: 14 },
  requestInputTokens: { min: 20_000, max: 2_000_000, initial: 150_000 },
  requestOutputTokens: { min: 2_000, max: 200_000, initial: 24_000 },
  planIterations: { min: 2, max: 60, initial: 24 },
  planInputTokens: { min: 40_000, max: 4_000_000, initial: 400_000 },
  planOutputTokens: { min: 4_000, max: 400_000, initial: 64_000 },
  maxPlanItems: { min: 1, max: 60, initial: 30 },
};
/** Cross-reference caps on a project plan. `initial` is what applies when a plan carries none. */
export const referenceCaps = {
  maxXrefDepth: { min: 0, max: 2, initial: 1 },
  maxXrefTotal: { min: 0, max: 40, initial: 15 },
  maxXrefPerParent: { min: 0, max: 10, initial: 5 },
} as const satisfies Record<string, Limit>;
export const libraryLimits = {
  stalenessDays: { min: 0, max: 3650, initial: 0 },
  keepVersions: { min: 1, max: 50, initial: 3 },
} as const satisfies Record<string, Limit>;

/** True when a pacing value is quicker than the shipped default for that field. */
export function fasterThanDefault(key: keyof Pacing, value: number): boolean {
  const initial = pacingLimits[key].initial;
  // Shorter waits are faster; higher counts are faster.
  return key === 'minDelaySec' || key === 'jitterSec' || key === 'intraChapterDelayMs'
    ? value < initial
    : value > initial;
}
