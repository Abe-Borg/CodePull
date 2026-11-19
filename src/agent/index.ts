// Placeholder until the tool loop lands on this branch. Replaced wholesale at integration.
import type { Model } from '../shared/bridge';
import type { AgentDeps, Pricing, RunRecord } from './services';

export interface RunSpec {
  kind: 'request' | 'project_plan' | 'xref_expand' | 'fallback_nav';
  userText: string;
  context?: Record<string, unknown>;
  options: RunRecord['options'];
  model?: string;
}
export interface AgentRuntime {
  start(spec: RunSpec): { runId: string; done: Promise<RunRecord> };
  answer(runId: string, answer: string): { done: Promise<RunRecord> };
  stop(runId: string): void;
  recover(): void;
  active(): string[];
  stopAll(): Promise<void>;
}
export interface ModelDefaults {
  roles: Record<'agent' | 'planner', { models: string[]; effort?: string }>;
}
export interface AgentAssets {
  models: ModelDefaults;
  pricing: Pricing;
  siteNotes: string;
  systemPrompt: string;
}
export function createRuntime(
  _deps: AgentDeps & { clientFactory?: (key: string) => unknown },
): AgentRuntime {
  const missing = () => {
    throw new Error('Claude planning is not available in this build.');
  };
  return {
    start: missing,
    answer: missing,
    stop() {},
    recover() {},
    active: () => [],
    stopAll: async () => {},
  };
}
export async function listModels(
  _key: string,
  _clientFactory?: (key: string) => unknown,
): Promise<Model[]> {
  return [];
}
export function pickModel(
  _role: 'agent' | 'planner',
  available: Model[],
  _defaults: ModelDefaults,
): string {
  return available[0]?.id ?? '';
}
export function loadAgentAssets(_assetsDir: string): AgentAssets {
  return {
    models: { roles: { agent: { models: [] }, planner: { models: [] } } },
    pricing: {},
    siteNotes: '',
    systemPrompt: '',
  };
}
export function sanitizeError(err: unknown): string {
  return (err instanceof Error ? err.message : 'Operation failed.').slice(0, 600);
}
export function publicApiError(e: unknown): Error {
  return Error(sanitizeError(e));
}
export function scrub(text: string): string {
  return text;
}
