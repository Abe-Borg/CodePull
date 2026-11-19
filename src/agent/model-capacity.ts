import type Anthropic from '@anthropic-ai/sdk';
import type { Store } from '../db/store';
import type { Model } from '../shared/bridge';
import { isOutputCapacity } from '../shared/claude-models';

export async function outputCapacity(
  client: Anthropic,
  store: Store,
  model: Model,
  signal?: AbortSignal,
): Promise<number> {
  if (isOutputCapacity(model.maxOutputTokens)) return model.maxOutputTokens;

  // Catalogs saved before 0.1.3 contain only model IDs and names.
  const info = await client.models.retrieve(model.id, {}, { signal });
  if (info.id !== model.id || !isOutputCapacity(info.max_tokens)) {
    throw Error(
      `Anthropic did not report an output maximum for ${model.name}. Refresh models in Settings and retry.`,
    );
  }
  const maxOutputTokens = info.max_tokens;
  const current = store.models();
  if (current.some((entry) => entry.id === model.id && entry.maxOutputTokens === undefined)) {
    store.setModels(
      current.map((entry) => (entry.id === model.id ? { ...entry, maxOutputTokens } : entry)),
    );
  }
  return maxOutputTokens;
}
