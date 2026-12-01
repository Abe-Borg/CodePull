/** Test doubles for the Claude tool loop: scripted services, an in-memory run store and a scripted model. */
import Anthropic from '@anthropic-ai/sdk';
import type { Model, Settings } from '../../src/shared/bridge';
import { flattenFacts, type ProjectFacts } from '../../src/shared/project-facts';
import { defaultSettings } from '../../src/shared/validation';
import { loadAgentAssets } from '../../src/agent/client';
import type { RuntimeDeps } from '../../src/agent/runtime';
import {
  type AccountView,
  type AgentServices,
  type CallCtx,
  type GetSectionResult,
  type LibraryHit,
  type PageIdentity,
  type RunRecord,
  type RunStore,
  ServiceError,
  type TargetCandidate,
} from '../../src/agent/services';

export const pulledAt = '2026-11-18T21:45:00.000Z';

export function libraryHit(patch: Partial<LibraryHit> = {}): LibraryHit {
  return {
    pull_id: 'p-lib',
    site_id: 'upcodes',
    jurisdiction: 'california',
    code_id: 'ca-electric-code-2022',
    edition: '2022',
    section: '695.3',
    scope_kind: 'section',
    pulled_at: '2026-11-02T10:00:00.000Z',
    age_days: 16,
    verify_status: 'verified',
    needs_review: false,
    is_model_text: false,
    account_label: 'Work UpCodes',
    stale: false,
    ...patch,
  };
}
export function candidate(patch: Partial<TargetCandidate> = {}): TargetCandidate {
  return {
    ref: 'r_1',
    site_id: 'upcodes',
    jurisdiction: 'california',
    code_id: 'ca-electric-code-2022',
    edition: '2022',
    section: '695.3',
    scope_kind: 'section',
    text_basis: 'jurisdiction_adopted',
    untrusted_title: 'California Electrical Code 2022',
    banner_status: 'unverified_banner',
    location: 'catalog',
    ...patch,
  };
}
export function page(patch: Partial<PageIdentity> = {}): PageIdentity {
  return {
    ref: 'r_1',
    source_url: 'ref:r_1',
    jurisdiction: 'california',
    code_id: 'ca-electric-code-2022',
    edition: '2022',
    untrusted_title: 'California Electrical Code 2022',
    adoption_status: 'with_amendments',
    untrusted_adoption_banner: 'Adopts With Amendments NFPA 70, 2020',
    untrusted_chapter_label: 'Chapter 6',
    untrusted_article_label: 'Article 695 Fire Pumps',
    heading_markers: ['695.1', '695.2', '695.3', '695.4'],
    section_found: true,
    ...patch,
  };
}
export function section(patch: Partial<GetSectionResult> = {}): GetSectionResult {
  return {
    candidate_id: 'c1',
    from_cache: false,
    target: {
      jurisdiction: 'california',
      code_id: 'ca-electric-code-2022',
      edition: '2022',
      section: '695.3',
      scope_kind: 'section',
    },
    source_url: 'ref:r_1',
    pulled_at: pulledAt,
    adoption_status: 'with_amendments',
    untrusted_adoption_banner: 'Adopts With Amendments NFPA 70, 2020',
    untrusted_header_line: 'California Electrical Code 2022 · Chapter 6 · Article 695 Fire Pumps',
    outline: [
      {
        marker: '695.3',
        untrusted_title: 'Power Source(s) for Electric Motor-Driven Fire Pumps',
        depth: 0,
      },
      { marker: '(A)', untrusted_title: 'Individual Sources', depth: 1 },
      { marker: '(B)', untrusted_title: 'Multiple Sources', depth: 1 },
    ],
    counts: { blocks: 48, headings: 19, list_items: 0, notes: 3, gaps: 0 },
    verify: { status: 'verified', warnings: [] },
    needs_review: false,
    ...patch,
  };
}

type Method = keyof AgentServices;
type Handler<K extends Method> = (...args: Parameters<AgentServices[K]>) => ReturnType<AgentServices[K]>;

/** Every method records its call. A test replaces a method's behaviour with `on`. */
export class FakeServices implements AgentServices {
  readonly calls: { method: Method; args: unknown }[] = [];
  readonly approvedPlans = new Set<string>();
  accounts: AccountView[] = [
    {
      account_id: 'a1',
      label: 'Work UpCodes',
      site_id: 'upcodes',
      status: 'ok',
      is_default: true,
      last_verified_at: '2026-11-18T10:00:00.000Z',
    },
    { account_id: 'a2', label: 'Second UpCodes', site_id: 'upcodes', status: 'ok', is_default: false },
  ];
  textSharing: Settings['textSharing'] = 'outline';
  private overrides: { [K in Method]?: Handler<K> } = {};

  on<K extends Method>(method: K, handler: Handler<K>): this {
    (this.overrides as Record<string, unknown>)[method] = handler;
    return this;
  }
  /** Method names in call order. */
  names(): Method[] {
    return this.calls.map((call) => call.method);
  }
  argsOf<T = Record<string, unknown>>(method: Method): T[] {
    return this.calls.filter((call) => call.method === method).map((call) => call.args as T);
  }
  private call<K extends Method>(
    method: K,
    args: Parameters<AgentServices[K]>,
    fallback: Handler<K>,
  ): ReturnType<AgentServices[K]> {
    this.calls.push({ method, args: structuredClone(args[0]) });
    const handler = (this.overrides[method] ?? fallback) as Handler<K>;
    return handler(...args);
  }

  listAccounts(siteId?: string) {
    return this.call('listAccounts', [siteId], (site) =>
      this.accounts.filter((account) => !site || account.site_id === site),
    );
  }
  searchLibrary(args: Parameters<AgentServices['searchLibrary']>[0]) {
    return this.call('searchLibrary', [args], () => []);
  }
  listSiteCodes(args: Parameters<AgentServices['listSiteCodes']>[0], ctx: CallCtx) {
    return this.call('listSiteCodes', [args, ctx], async (input) => ({
      jurisdiction: input.jurisdiction,
      codes: [
        {
          jurisdiction: input.jurisdiction,
          code_id: 'ca-electric-code-2022',
          edition: '2022',
          untrusted_title: 'California Electrical Code 2022',
        },
      ],
      fetched_at: pulledAt,
      from_cache: true,
      browsed: false,
    }));
  }
  resolveCode(args: Parameters<AgentServices['resolveCode']>[0]) {
    return this.call('resolveCode', [args], (input) => ({
      candidates: [
        candidate({
          section: input.section,
          scope_kind: input.scope?.kind ?? 'section',
          text_basis: input.text_basis ?? 'jurisdiction_adopted',
        }),
      ],
    }));
  }
  openPage(args: Parameters<AgentServices['openPage']>[0], ctx: CallCtx) {
    return this.call('openPage', [args, ctx], async (input) => page({ ref: input.ref }));
  }
  siteSearch(args: Parameters<AgentServices['siteSearch']>[0], ctx: CallCtx) {
    return this.call('siteSearch', [args, ctx], async () => [
      {
        ref: 'r_s1',
        kind: 'section' as const,
        jurisdiction: 'california',
        code_id: 'ca-electric-code-2022',
        section: '695.4',
        untrusted_title: 'Continuity of Power',
      },
    ]);
  }
  getSection(args: Parameters<AgentServices['getSection']>[0], ctx: CallCtx) {
    return this.call('getSection', [args, ctx], async () => section());
  }
  verify(args: Parameters<AgentServices['verify']>[0]) {
    return this.call('verify', [args], (input) => ({
      id: input.candidate_id ?? input.pull_id ?? '',
      status: 'verified' as const,
      checks: { V1: 'pass' as const, V2: 'pass' as const, V9: 'skipped' as const },
      warnings: [],
      needs_review: false,
    }));
  }
  renderDocument(args: Parameters<AgentServices['renderDocument']>[0], ctx: CallCtx) {
    return this.call('renderDocument', [args, ctx], async (input) => ({
      files: (input.formats ?? ['pdf']).map((kind) => ({
        kind,
        path_label: 'CEC-2022_695.3_california_20261118.' + kind,
      })),
    }));
  }
  savePull(args: Parameters<AgentServices['savePull']>[0], ctx: CallCtx) {
    return this.call('savePull', [args, ctx], async () => ({
      pull_id: 'p7',
      pulled_at: pulledAt,
      text_changed: false,
    }));
  }
  recordProjectFacts(facts: ProjectFacts, ctx: CallCtx) {
    return this.call('recordProjectFacts', [facts, ctx], (input) => {
      const rows = flattenFacts(input, '');
      return { fact_ids: rows.map((row) => row.id), rows };
    });
  }
  planPulls(args: Parameters<AgentServices['planPulls']>[0], ctx: CallCtx) {
    return this.call('planPulls', [args, ctx], (input) => ({
      plan_id: 'plan-1',
      status: 'awaiting_approval' as const,
      accepted: input.items.length,
      carried_over: 0,
      items: input.items.map((item, index) => ({
        index,
        jurisdiction: item.jurisdiction ?? 'california',
        code_id: 'ca-electric-code-2022',
        edition: item.edition ?? '2022',
        section: item.section,
        in_library: false,
      })),
      rejected: [],
    }));
  }
  enqueue(args: Parameters<AgentServices['enqueue']>[0], ctx: CallCtx) {
    return this.call('enqueue', [args, ctx], (input) => {
      if (input.plan_id && !this.approvedPlans.has(input.plan_id))
        throw new ServiceError('not_approved', 'The user has not approved this plan.');
      return { job_ids: ['job-1'], satisfied_from_cache: 0, pull_ids: [] };
    });
  }
  listXrefs(pullId: string) {
    return this.call('listXrefs', [pullId], (id) => ({
      pull_id: id,
      section_refs: [
        {
          canonical: '695.4(B)',
          raw: '695.4(B)(2)(a)(1)',
          same_code: true,
          in_library: false,
          untrusted_context:
            'in lieu of the overcurrent devices specified in 695.4(B)(2)(a)(1), provided',
        },
      ],
      extract_locators: ['[20:9.2.2(3)]'],
      external: ['NFPA 20-2019'],
    }));
  }
  readExcerpt(args: Parameters<AgentServices['readExcerpt']>[0]) {
    return this.call('readExcerpt', [args], (input) => ({
      ...input,
      untrusted_excerpt: 'Placeholder requirement text for the excerpt.',
      truncated: false,
    }));
  }
}

/** Saves and loads through JSON, as the database does, so only serializable state survives. */
export class MemoryRuns implements RunStore {
  private rows = new Map<string, string>();
  saves = 0;
  create(run: RunRecord) {
    if (this.rows.has(run.id)) throw Error('Duplicate run.');
    this.rows.set(run.id, JSON.stringify(run));
  }
  save(run: RunRecord) {
    if (!this.rows.has(run.id)) throw Error('Unknown run.');
    this.saves++;
    this.rows.set(run.id, JSON.stringify(run));
  }
  get(id: string): RunRecord | undefined {
    const row = this.rows.get(id);
    return row ? (JSON.parse(row) as RunRecord) : undefined;
  }
  list(limit: number): RunRecord[] {
    return [...this.rows.values()]
      .map((row) => JSON.parse(row) as RunRecord)
      .reverse()
      .slice(0, limit);
  }
}

export interface ToolCall {
  name: string;
  input: unknown;
}
/** One scripted model response. A string is a final answer. An array is a round of tool calls. */
export type Turn =
  | string
  | ToolCall[]
  | {
      text?: string;
      calls?: ToolCall[];
      /** Raw content blocks, used as given. */
      content?: unknown[];
      stop_reason?: string;
      usage?: Record<string, unknown>;
      /** Reject instead of answering. */
      error?: unknown;
      /** Usage the interrupted stream already carried when it was rejected. */
      partial?: Record<string, unknown>;
      /** Never answer until the request is aborted. */
      hang?: boolean;
      /** Runs when the model is asked for this turn. */
      before?: () => void;
    };

export interface ModelCall {
  body: Record<string, unknown>;
  hasSignal: boolean;
}
export const baseUsage = {
  input_tokens: 100,
  output_tokens: 20,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
};

/** A stand-in for the Anthropic client that plays a script and records each request body. */
export function scriptedClient(script: Turn[], calls: ModelCall[] = []) {
  let index = 0;
  const factory = () =>
    ({
      beta: {
        messages: {
          stream(body: Record<string, unknown>, options?: { signal?: AbortSignal }) {
            const turnIndex = index++;
            calls.push({ body: structuredClone(body), hasSignal: !!options?.signal });
            const turn = script[turnIndex];
            const finalMessage = async () => {
              if (turn === undefined) throw Error('The script has no turn ' + turnIndex + '.');
              if (typeof turn === 'object' && !Array.isArray(turn)) {
                turn.before?.();
                if (turn.error) throw turn.error;
                if (turn.hang)
                  return new Promise<never>((_resolve, reject) => {
                    const fail = () => reject(new Anthropic.APIUserAbortError());
                    if (options?.signal?.aborted) fail();
                    options?.signal?.addEventListener('abort', fail, { once: true });
                  });
              }
              const spec =
                typeof turn === 'string' ? { text: turn } : Array.isArray(turn) ? { calls: turn } : turn;
              const content = spec.content ?? [
                ...(spec.text ? [{ type: 'text', text: spec.text }] : []),
                ...(spec.calls ?? []).map((call, i) => ({
                  type: 'tool_use',
                  id: `toolu_${turnIndex}_${i}`,
                  name: call.name,
                  input: call.input,
                })),
              ];
              const usesTools = content.some(
                (block) => (block as { type?: string }).type === 'tool_use',
              );
              return {
                id: 'msg_' + turnIndex,
                type: 'message',
                role: 'assistant',
                model: String(body.model),
                content,
                stop_reason: spec.stop_reason ?? (usesTools ? 'tool_use' : 'end_turn'),
                stop_sequence: null,
                usage: { ...baseUsage, ...(spec.usage ?? {}) },
              };
            };
            const partial =
              turn && typeof turn === 'object' && !Array.isArray(turn) ? turn.partial : undefined;
            return { finalMessage, currentMessage: partial ? { usage: partial } : undefined };
          },
        },
      },
    }) as unknown as Anthropic;
  return Object.assign(factory, { calls, remaining: () => script.length - index });
}

export const testModels: Model[] = [
  { id: 'model-agent', name: 'Agent model', maxOutputTokens: 64_000, effort: true },
  { id: 'model-planner', name: 'Planner model', maxOutputTokens: 128_000, effort: true },
  { id: 'model-plain', name: 'Plain model' },
];

export function settingsWith(patch: Partial<Settings> = {}): Settings {
  return {
    ...defaultSettings,
    model: 'model-agent',
    plannerModel: 'model-planner',
    ...patch,
    pacing: { ...defaultSettings.pacing, ...patch.pacing },
    budgets: { ...defaultSettings.budgets, ...patch.budgets },
  };
}

const bundled = loadAgentAssets();

export interface Harness {
  services: FakeServices;
  runs: MemoryRuns;
  settings: Settings;
  changes: number;
  clock: { now: number };
  deps(client: ReturnType<typeof scriptedClient>, patch?: Partial<RuntimeDeps>): RuntimeDeps;
}
/** Everything a runtime needs, with real bundled assets and scripted collaborators. */
export function harness(patch: Partial<Settings> = {}): Harness {
  const h: Harness = {
    services: new FakeServices(),
    runs: new MemoryRuns(),
    settings: settingsWith(patch),
    changes: 0,
    clock: { now: Date.parse('2026-11-19T12:00:00.000Z') },
    deps(client, extra = {}) {
      return {
        services: h.services,
        runs: h.runs,
        settings: () => h.settings,
        // Assembled at run time so no key-shaped literal sits in the repository.
        apiKey: async () => ['sk', 'ant', 'api03', 'fixture' + '0'.repeat(22)].join('-'),
        siteNotes: () => bundled.siteNotes,
        pricing: () => ({
          'model-agent': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
          'model-fallback': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
        }),
        secrets: () => ['person@example.test'],
        changed: () => {
          h.changes++;
        },
        now: () => h.clock.now,
        clientFactory: client,
        assets: {
          systemPrompt: bundled.systemPrompt,
          modelDefaults: {
            roles: {
              agent: { prefer: ['model-agent'], effort: 'medium' },
              planner: { prefer: ['model-planner'], effort: 'high' },
            },
            look: { effort: 'medium' },
            models: { 'model-agent': { fallbacks: false }, 'model-safe': { fallbacks: true } },
          },
        },
        models: () => [...testModels, { id: 'model-safe', name: 'Safe model', effort: true }],
        ...extra,
      };
    },
  };
  return h;
}

/** Tool results the model was sent in a request, parsed, in order. */
export function toolResults(call: ModelCall): { id: string; isError: boolean; value: any }[] {
  const messages = call.body.messages as { role: string; content: unknown }[];
  const last = messages.at(-1);
  if (!last || last.role !== 'user' || !Array.isArray(last.content)) return [];
  return last.content
    .filter((block) => (block as { type?: string }).type === 'tool_result')
    .map((block) => {
      const b = block as { tool_use_id: string; is_error?: boolean; content: string };
      return { id: b.tool_use_id, isError: !!b.is_error, value: JSON.parse(b.content) };
    });
}
