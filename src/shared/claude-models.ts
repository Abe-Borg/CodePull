import type { Model } from './bridge';

// In preference order for a new key or a saved selection that is no longer available.
export const planningModels: readonly Model[] = [
  { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
  { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
];

export function isOutputCapacity(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function availablePlanningModels(
  discovered: readonly Pick<Model, 'id' | 'maxOutputTokens'>[],
): Model[] {
  const available: Model[] = [];
  for (const model of planningModels) {
    const entry = discovered.find((m) => m.id === model.id);
    if (entry) {
      available.push(
        isOutputCapacity(entry.maxOutputTokens)
          ? { ...model, maxOutputTokens: entry.maxOutputTokens }
          : { ...model },
      );
    }
  }
  return available;
}
