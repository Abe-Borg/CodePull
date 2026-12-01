import Anthropic from '@anthropic-ai/sdk';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Model } from '../shared/bridge';
import { containsSecret, scrub, SecretScanError } from './safety';
import type { ModelPrice, Pricing } from './services';

export type ClientFactory = (key: string) => Anthropic;
export type ModelRole = 'agent' | 'planner';
export type Effort = NonNullable<Model['efforts']>[number];
/** Every effort level, lowest first. */
export const EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
/** What a model list saved before levels were recorded is read as offering. */
const EARLIER_EFFORTS: readonly Effort[] = ['low', 'medium', 'high'];

/** Shipped preferences. The user's own pick in Settings always wins over these. */
export interface ModelDefaults {
  roles: Record<ModelRole, { prefer: string[]; effort: Effort }>;
  /** One look at a page (the screenshot fallback): pointing at a number is a short, checked step. */
  look: { effort: Effort };
  /** Per-model request options that only some model families accept. */
  models: Record<string, { fallbacks?: boolean }>;
}
export interface AgentAssets {
  modelDefaults: ModelDefaults;
  pricing: Pricing;
  siteNotes: string;
  systemPrompt: string;
}

/** The SDK retries 408, 409, 429, 5xx and connection errors with backoff. A 401 is never retried. */
export function clientFor(key: string): Anthropic {
  return new Anthropic({ apiKey: key, baseURL: 'https://api.anthropic.com', maxRetries: 4 });
}

const positive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

/** Every Claude model this key may call now, newest first as the Models API lists them. */
export async function listModels(
  key: string,
  clientFactory: ClientFactory = clientFor,
): Promise<Model[]> {
  const models: Model[] = [];
  const seen = new Set<string>();
  for await (const info of clientFactory(key).models.list({ limit: 100, lifecycle: ['active'] })) {
    // Deprecated models are closed to new adopters and retired ones fail every request.
    if ((info.lifecycle && info.lifecycle !== 'active') || seen.has(info.id)) continue;
    seen.add(info.id);
    const model: Model = { id: info.id, name: info.display_name || info.id };
    if (positive(info.max_tokens)) model.maxOutputTokens = info.max_tokens;
    const effort = info.capabilities?.effort;
    if (effort?.supported === true) {
      model.effort = true;
      const levels = EFFORTS.filter((level) => effort[level]?.supported === true);
      if (levels.length) model.efforts = levels;
    }
    const strict = info.capabilities?.structured_outputs?.supported;
    if (typeof strict === 'boolean') model.structuredOutputs = strict;
    models.push(model);
  }
  return models;
}

export function pickModel(role: ModelRole, available: Model[], defaults: ModelDefaults): string {
  for (const id of defaults.roles[role]?.prefer ?? [])
    if (available.some((model) => model.id === id)) return id;
  return available[0]?.id ?? '';
}

/**
 * The model a role uses: the user's own pick while the key offers it, otherwise the automatic
 * choice. An empty pick means automatic (`Settings.model`).
 */
export function resolveModel(
  role: ModelRole,
  chosen: string,
  available: Model[],
  defaults: ModelDefaults,
): string {
  return chosen && available.some((model) => model.id === chosen)
    ? chosen
    : pickModel(role, available, defaults);
}

/**
 * The effort to send for a wanted level: the highest level the model offers that is not above it.
 * Nothing for a model without the effort control, which is then left at its own default.
 */
export function effortFor(
  model: Pick<Model, 'effort' | 'efforts'> | undefined,
  wanted: Effort,
): Effort | undefined {
  if (!model?.effort) return undefined;
  const offered = model.efforts?.length ? model.efforts : EARLIER_EFFORTS;
  for (let rank = EFFORTS.indexOf(wanted); rank >= 0; rank--)
    if (offered.includes(EFFORTS[rank]!)) return EFFORTS[rank];
  return undefined;
}

/** A message that is safe to show and to log. */
export function sanitizeError(err: unknown): string {
  const message = err instanceof Error ? err.message : 'Operation failed.';
  return containsSecret(message)
    ? 'A credential-bearing message was suppressed.'
    : scrub(message).slice(0, 600);
}

/** Classify a provider failure without echoing request content, which a provider message may quote. */
export function publicApiError(e: unknown): Error {
  if (e instanceof SecretScanError) return e;
  if (e instanceof Anthropic.APIUserAbortError) return Error('Planning stopped.');
  if (e instanceof Anthropic.APIConnectionError)
    return Error(
      'Claude could not be reached. Check the network connection and Anthropic service status.',
    );
  if (!(e instanceof Anthropic.APIError)) return Error(sanitizeError(e));
  const requestId =
    e.requestID && /^req_[A-Za-z0-9_-]{1,100}$/.test(e.requestID)
      ? ' Request ID ' + e.requestID + '.'
      : '';
  // Classify by the SDK's typed errors and stable codes. Provider wording changes and may quote the
  // request, so it is neither matched nor shown.
  if (e instanceof Anthropic.PaymentRequiredError || e.type === 'billing_error')
    return Error(
      'Anthropic rejected billing for this workspace. Check its API credits and billing permissions.' +
        requestId,
    );
  // An invalid key is reported once and never retried.
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError)
    return Error('Anthropic rejected the API key or model access. Check the key and permissions.');
  if (e instanceof Anthropic.NotFoundError)
    return Error(
      'The selected Claude model is not available to this API key. Refresh models in Settings.' +
        requestId,
    );
  if (e instanceof Anthropic.RateLimitError)
    return Error(
      e.errorCode === 'enforced_spend_limit_reached' || e.errorCode === 'contract_spend_limit_reached'
        ? 'This Anthropic workspace reached its spend limit. Raise the limit in the Anthropic Console or wait for it to reset.'
        : 'Anthropic rate or usage limit reached. Try later.',
    );
  if (e instanceof Anthropic.BadRequestError)
    return Error(
      'Anthropic rejected the request (HTTP 400). Shorten very long notes, check the model selected in Settings, and include this error when reporting the issue.' +
        requestId,
    );
  return Error(
    'Claude could not complete the request. Check connectivity and Anthropic service status.',
  );
}

function json(file: string): Record<string, unknown> {
  const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw Error('Invalid asset file: ' + path.basename(file));
  return value as Record<string, unknown>;
}
const rate = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;

/** Keys that begin with an underscore are notes for people who edit the file. */
export function readPricing(raw: Record<string, unknown>): Pricing {
  const pricing: Pricing = {};
  for (const [id, entry] of Object.entries(raw)) {
    if (id.startsWith('_') || !entry || typeof entry !== 'object') continue;
    const row = entry as Record<string, unknown>;
    const price: ModelPrice = {
      input: rate(row.input),
      output: rate(row.output),
      cacheRead: rate(row.cacheRead),
      cacheWrite: rate(row.cacheWrite),
    };
    pricing[id] = price;
  }
  return pricing;
}
export function readModelDefaults(raw: Record<string, unknown>): ModelDefaults {
  const roles = (raw.roles ?? {}) as Record<string, { prefer?: unknown; effort?: unknown }>;
  const level = (value: unknown, fallback: Effort): Effort =>
    EFFORTS.includes(value as Effort) ? (value as Effort) : fallback;
  const role = (name: ModelRole, effort: Effort) => {
    const entry = roles[name] ?? {};
    return {
      prefer: Array.isArray(entry.prefer)
        ? entry.prefer.filter((id): id is string => typeof id === 'string')
        : [],
      effort: level(entry.effort, effort),
    };
  };
  const models: ModelDefaults['models'] = {};
  for (const [id, entry] of Object.entries((raw.models ?? {}) as Record<string, unknown>))
    if (entry && typeof entry === 'object')
      models[id] = { fallbacks: (entry as { fallbacks?: unknown }).fallbacks === true };
  return {
    roles: { agent: role('agent', 'high'), planner: role('planner', 'xhigh') },
    look: { effort: level((raw.look as { effort?: unknown } | undefined)?.effort, 'medium') },
    models,
  };
}

/** The assets directory beside the compiled or source tree, in development and inside the package. */
export function defaultAssetsDir(): string {
  return path.resolve(__dirname, '..', '..', 'assets');
}
export function loadAgentAssets(assetsDir: string = defaultAssetsDir()): AgentAssets {
  return {
    modelDefaults: readModelDefaults(json(path.join(assetsDir, 'models.default.json'))),
    pricing: readPricing(json(path.join(assetsDir, 'pricing.json'))),
    siteNotes: readFileSync(path.join(assetsDir, 'site-notes', 'upcodes.md'), 'utf8'),
    systemPrompt: readFileSync(path.join(assetsDir, 'prompts', 'system.md'), 'utf8'),
  };
}
