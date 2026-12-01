import Anthropic from '@anthropic-ai/sdk';
import { randomUUID } from 'node:crypto';
import type { Model, Settings } from '../shared/bridge';
import {
  addUsage,
  budgetStop,
  type BudgetStop,
  describeStop,
  emptyUsage,
  type Limits,
  limitsFor,
  type SpendState,
  spendStopMessage,
} from './budget';
import {
  type AgentAssets,
  type ClientFactory,
  clientFor,
  effortFor,
  loadAgentAssets,
  publicApiError,
  resolveModel,
} from './client';
import { buildSystemPrompt, firstUserMessage, promptHash } from './prompts';
import {
  containsSecret,
  holdsSecret,
  type RunKind,
  sanitizeUntrusted,
  scanOutbound,
  scrub,
  scrubDeep,
  SecretScanError,
} from './safety';
import type { AgentDeps, CallCtx, RunRecord } from './services';
import {
  apiTools,
  checkCall,
  executeTool,
  failure,
  findTool,
  type ToolCtx,
  type ToolOutcome,
  type ToolResult,
} from './tools';

type Beta = typeof Anthropic.Beta;
type ApiMessage = Anthropic.Beta.BetaMessageParam;
type ResponseBlock = Anthropic.Beta.BetaContentBlock;
type ToolUse = Anthropic.Beta.BetaToolUseBlock;
type ToolResultBlock = Anthropic.Beta.BetaToolResultBlockParam;
type StreamParams = Parameters<InstanceType<Beta>['messages']['stream']>[0];

export interface RunSpec {
  kind: RunKind;
  userText: string;
  /** JSON-serializable data placed after the request in the first user message (e.g. previous facts). */
  context?: Record<string, unknown>;
  options: RunRecord['options'];
  /**
   * Default: the user's pick for the kind of run (`settings().model`, or `plannerModel` for a
   * project plan) while the key offers it, otherwise the automatic choice.
   */
  model?: string;
  /** The queue job the run works for, so what it costs shows on that job. */
  jobId?: string;
}
export interface AgentRuntime {
  start(spec: RunSpec): { runId: string; done: Promise<RunRecord> };
  /** Resume a run that is waiting for the user, with their answer. */
  answer(runId: string, answer: string): { done: Promise<RunRecord> };
  stop(runId: string): void;
  /** At startup: `running` becomes `failed` ("interrupted"). `awaiting_user` stays resumable. */
  recover(): void;
  active(): string[];
  stopAll(): Promise<void>;
}
export type RuntimeDeps = AgentDeps & {
  clientFactory?: ClientFactory;
  /** The system prompt template and model preferences. Default: the bundled assets. */
  assets?: Pick<AgentAssets, 'systemPrompt' | 'modelDefaults'>;
  /** The models the saved key can call. Without it, model limits and effort support are unknown. */
  models?: () => Model[];
  /**
   * The month's spending against the user's limit, read before a run starts and before every call
   * to Claude. While it is reached, nothing is sent. Without it there is no limit.
   */
  spend?: () => SpendState;
  /**
   * A line in the app's log about a run: that it started, each call to Claude and each tool it
   * ran, when it waited, and how it ended. Codes, counts, times and tokens only: never what the
   * user typed, what Claude wrote or what a tool returned.
   */
  logEvent?: (
    event: string,
    data: Record<string, unknown>,
    refs: { runId: string; jobId?: string },
    level?: 'info' | 'warn' | 'error',
  ) => void;
};

/** Why a run ended, as a code the log keeps. */
export type EndReason =
  | 'finished'
  | 'refusal'
  | 'max_tokens'
  | 'model_context_window_exceeded'
  | 'tool_errors'
  | 'sharing_lowered'
  | 'no_key'
  | 'no_model'
  | 'empty_request'
  | 'credential'
  | 'spend_limit'
  | 'secret_scan'
  | 'api_error'
  | 'stopped'
  | 'stopped_at_limit'
  | 'unanswerable'
  | 'interrupted';

/**
 * Which tools a run called and which of their calls failed, by code, read from its transcript.
 * A finished transcript keeps older results as digests (`[digest] name: error code`), which say
 * the same.
 */
export function toolTally(messages: readonly unknown[]): {
  calls: Record<string, number>;
  errors: Record<string, number>;
} {
  const calls: Record<string, number> = {};
  const errors: Record<string, number> = {};
  const count = (into: Record<string, number>, key: string) => {
    if (/^[a-z_]{1,40}$/.test(key)) into[key] = (into[key] ?? 0) + 1;
  };
  for (const message of messages) {
    const content = (message as { content?: unknown })?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content as { type?: string; name?: string; content?: unknown }[]) {
      if (block?.type === 'tool_use' && typeof block.name === 'string') count(calls, block.name);
      if (block?.type !== 'tool_result' || typeof block.content !== 'string') continue;
      const digest = /^\[digest\] [a-z_]+: error (\w+)$/.exec(block.content);
      if (digest) count(errors, digest[1]!);
      else if (!block.content.startsWith('[digest]'))
        try {
          const parsed = JSON.parse(block.content) as { ok?: boolean; error?: { code?: unknown } };
          if (parsed.ok === false) count(errors, String(parsed.error?.code ?? 'internal'));
        } catch {
          // Not JSON: nothing to count.
        }
    }
  }
  return { calls, errors };
}

/**
 * `RunRecord.messages` holds this header first and the API transcript after it. The header keeps
 * what a suspended run needs to continue after a restart. It is never sent to the API.
 */
interface Header {
  role: 'codepull.meta';
  v: 1;
  /** Budget allowances granted so far. The user grants one more each time they choose to continue. */
  allowances: number;
  /** Time spent working, excluding time waiting for the user. */
  activeMs: number;
  /** Consecutive failed tool calls. */
  errorStreak: number;
  /** The one account this run browses with when the form named none. */
  pinnedAccountId?: string;
  /** Set when the API rejected the fallback opt-in, so later calls leave it out. */
  fallbacksOff?: boolean;
  /** The run is waiting at the month's spending limit, not at a limit of its own. */
  spendStop?: boolean;
  /** A turn that asked the user: its other results, in call order, with a gap for the answer. */
  pending?: { toolUseId: string; results: (ToolResultBlock | null)[] };
  /** The transcript was reduced after the run ended and can no longer be resumed. */
  compacted?: boolean;
  /** The most text sharing this run has worked under. Its transcript may hold text shared then. */
  sharing?: Settings['textSharing'];
}
const sharingRank: Record<Settings['textSharing'], number> = { none: 0, outline: 1, excerpts: 2 };
interface Live {
  run: RunRecord;
  header: Header;
  api: ApiMessage[];
  controller: AbortController;
  /** When the current stretch of work began, for the wall-clock limit. */
  since: number;
}

const fallbackBeta = 'server-side-fallback-2026-07-01';
const keptTurns = 6;
const maxLogLines = 200;
const isHeader = (value: unknown): value is Header =>
  !!value && typeof value === 'object' && (value as Header).role === 'codepull.meta';

function split(run: RunRecord): { header: Header; api: ApiMessage[] } {
  const [first, ...rest] = run.messages;
  if (isHeader(first)) return { header: { ...first }, api: rest as ApiMessage[] };
  return {
    header: { role: 'codepull.meta', v: 1, allowances: 1, activeMs: 0, errorStreak: 0 },
    api: run.messages as ApiMessage[],
  };
}

function toolResult(id: string, result: ToolResult): ToolResultBlock {
  return {
    type: 'tool_result',
    tool_use_id: id,
    content: JSON.stringify(result),
    ...(result.ok ? {} : { is_error: true }),
  };
}

/**
 * What to send back and what to run from one response. When a fallback model took over mid-turn,
 * reasoning and tool calls from before the last hand-over are left out and never executed, and the
 * hand-over marker stays where it was.
 */
export function readTurn(content: readonly ResponseBlock[]) {
  let boundary = -1;
  content.forEach((block, index) => {
    if (block.type === 'fallback') boundary = index;
  });
  const echo = content.filter(
    (block, index) => index >= boundary || block.type === 'text' || block.type === 'fallback',
  );
  const calls = content.filter(
    (block, index): block is ToolUse => block.type === 'tool_use' && index > boundary,
  );
  const text = content
    .filter(
      (block, index): block is Anthropic.Beta.BetaTextBlock => block.type === 'text' && index > boundary,
    )
    .map((block) => block.text)
    .join('\n')
    .trim();
  return { echo, calls, text };
}

const isReasoning = (block: { type: string }) =>
  block.type === 'thinking' || block.type === 'redacted_thinking';

/** Reasoning blocks are sealed to the prompt and tools they were produced under. */
function stripReasoning(api: ApiMessage[]): ApiMessage[] {
  return api.map((message) => {
    if (message.role !== 'assistant' || typeof message.content === 'string') return message;
    const content = message.content.filter((block) => !isReasoning(block));
    return { ...message, content: content.length ? content : [{ type: 'text', text: '…' }] };
  });
}

/**
 * The stored form of a finished run: reasoning removed, and tool results older than the last six
 * turns reduced to one line each. Only a finished transcript is reduced. A live one is append-only.
 */
export function compactTranscript(api: readonly ApiMessage[]): ApiMessage[] {
  const names = new Map<string, string>();
  for (const message of api)
    if (message.role === 'assistant' && typeof message.content !== 'string')
      for (const block of message.content)
        if (block.type === 'tool_use') names.set(block.id, block.name);
  const digest = (block: ToolResultBlock): ToolResultBlock => {
    let outcome = 'done';
    try {
      const parsed = JSON.parse(typeof block.content === 'string' ? block.content : '{}') as {
        ok?: boolean;
        error?: { code?: string };
      };
      outcome = parsed.ok === false ? 'error ' + (parsed.error?.code ?? 'internal') : 'ok';
    } catch {
      // A result that is not JSON is summarized without its content.
    }
    return {
      type: 'tool_result',
      tool_use_id: block.tool_use_id,
      content: `[digest] ${names.get(block.tool_use_id) ?? 'tool'}: ${outcome}`,
      ...(block.is_error ? { is_error: true } : {}),
    };
  };
  const cutoff = api.length - keptTurns;
  return stripReasoning([...api]).map((message, index) => {
    if (index >= cutoff || message.role !== 'user' || typeof message.content === 'string')
      return message;
    return {
      ...message,
      content: message.content.map((block) => (block.type === 'tool_result' ? digest(block) : block)),
    };
  });
}

const refusalMessage =
  'Claude declined this request. Rephrase it, or enter the code, edition and section exactly to pull it without Claude.';
/** Rule 5: what the user typed is checked before it is stored, shown or sent. */
const credentialInRequest =
  'Your request held a credential: a key, a token, a password or a saved sign-in. CodePull left it out of what it keeps and shows, where [redacted] now stands, and sent nothing. Remove the credential from the request before sending it to Claude.';
const credentialInAnswer =
  'Your answer held a credential: a key, a token, a password or a saved sign-in. CodePull did not keep it and sent nothing to Claude. Answer again without it.';
const interrupted = 'Interrupted when CodePull closed. Start the request again.';

export function createRuntime(deps: RuntimeDeps): AgentRuntime {
  const live = new Map<string, { state: Live; done: Promise<RunRecord> }>();
  let bundled: Pick<AgentAssets, 'systemPrompt' | 'modelDefaults'> | undefined;
  const assets = () => deps.assets ?? (bundled ??= loadAgentAssets());
  const now = () => deps.now?.() ?? Date.now();
  const iso = () => new Date(now()).toISOString();
  const notify = () => {
    try {
      deps.changed();
    } catch {
      // A renderer that went away must not stop a run.
    }
  };

  /** Write a line about this run to the app's log. Never throws. */
  function trace(
    run: RunRecord,
    event: string,
    data: Record<string, unknown>,
    level?: 'info' | 'warn' | 'error',
  ) {
    try {
      deps.logEvent?.(event, data, { runId: run.id, ...(run.jobId && { jobId: run.jobId }) }, level);
    } catch {
      // Logging must never break the run it describes.
    }
  }
  function persist(state: Live) {
    state.run.messages = [state.header, ...state.api];
    state.run.updatedAt = iso();
    deps.runs.save(state.run);
    notify();
  }
  /** Add one status line: a single bounded line with credentials removed, newest last. */
  function note(run: RunRecord, text: string) {
    const line = scrub(sanitizeUntrusted(text, 240));
    if (!line) return;
    run.log.push({ at: iso(), text: line });
    if (run.log.length > maxLogLines) run.log.splice(0, run.log.length - maxLogLines);
  }
  function log(state: Live, text: string) {
    note(state.run, text);
    persist(state);
  }
  const activeMs = (state: Live) => state.header.activeMs + Math.max(0, now() - state.since);

  /** End the run for good and reduce its stored transcript. */
  function finish(
    state: Live,
    status: 'complete' | 'failed' | 'cancelled',
    summary: string,
    reason: EndReason,
    extra: Record<string, unknown> = {},
  ) {
    const usage = state.run.usage;
    const tally = toolTally(state.api);
    trace(
      state.run,
      'run.ended',
      {
        kind: state.run.kind,
        status,
        reason,
        model: state.run.model,
        steps: usage.iterations,
        activeMs: activeMs(state),
        allowances: state.header.allowances,
        tokens: {
          input: usage.input,
          output: usage.output,
          cacheRead: usage.cacheRead,
          cacheWrite: usage.cacheWrite,
        },
        costUsd: Math.round(usage.estCostUsd * 10_000) / 10_000,
        tools: tally.calls,
        ...(Object.keys(tally.errors).length && { toolErrors: tally.errors }),
        ...extra,
      },
      status === 'complete' || reason === 'stopped' ? 'info' : reason === 'api_error' ? 'error' : 'warn',
    );
    state.header.activeMs = activeMs(state);
    state.since = now();
    state.header.pending = undefined;
    state.header.compacted = true;
    state.api = compactTranscript(state.api);
    state.run.status = status;
    state.run.question = undefined;
    state.run.summary = scrub(summary).slice(0, 4000);
    note(state.run, status === 'complete' ? 'Finished.' : summary);
    persist(state);
  }
  /** Stop working and wait for the user. The transcript stays whole so the run can continue. */
  function suspend(state: Live, question: NonNullable<RunRecord['question']>, line: string) {
    trace(state.run, 'run.waiting', {
      why: state.header.spendStop
        ? 'spend_limit'
        : question.kind === 'budget'
          ? 'run_limit'
          : 'question',
      steps: state.run.usage.iterations,
      activeMs: activeMs(state),
    });
    state.header.activeMs = activeMs(state);
    state.since = now();
    state.run.status = 'awaiting_user';
    state.run.question = question;
    log(state, line);
  }

  function collect(run: RunRecord, name: string, result: ToolResult) {
    if (!result.ok) return;
    const add = (list: string[], value: unknown) => {
      for (const id of Array.isArray(value) ? value : [value])
        if (typeof id === 'string' && id && !list.includes(id)) list.push(id);
    };
    if (name === 'save_pull') add(run.result.pullIds, result.pull_id);
    if (name === 'get_section' && result.from_cache === true) add(run.result.pullIds, result.pull_id);
    if (name === 'plan_pulls' && typeof result.plan_id === 'string') run.result.planId = result.plan_id;
    if (name === 'enqueue') {
      add(run.result.jobIds, result.job_ids);
      add(run.result.pullIds, result.pull_ids);
    }
  }

  /**
   * Run one turn's tool calls. Read-only tools that sit next to each other run together.
   * Everything else runs alone, in the order Claude gave. Returns undefined when the turn asked the
   * user a question and the run is now suspended.
   */
  async function runTurn(
    state: Live,
    calls: ToolUse[],
    settings: Settings,
  ): Promise<ToolResultBlock[] | undefined> {
    const { run, header } = state;
    const signal = state.controller.signal;
    const callCtx: CallCtx = {
      runId: run.id,
      kind: run.kind,
      signal,
      options: {
        accountId: run.options.accountId,
        includeDocx: run.options.includeDocx,
        forceRefresh: run.options.forceRefresh,
        // The page the user gave with the request. Services apply it; the model cannot name one.
        ...(run.options.sourceUrl ? { sourceUrl: run.options.sourceUrl } : {}),
      },
      progress: (text) => log(state, text),
    };
    const ctx: ToolCtx = {
      services: deps.services,
      call: callCtx,
      settings,
      account: {
        current: () => header.pinnedAccountId,
        set: (accountId) => {
          header.pinnedAccountId = accountId;
        },
      },
    };
    const outcomes: (ToolResult | undefined)[] = calls.map(() => undefined);
    const counted: boolean[] = calls.map(() => true);
    let asked = -1;
    let question: { question: string; options?: string[]; allow_free_text: boolean } | undefined;
    let together: Promise<void>[] = [];
    const settle = async () => {
      const batch = together;
      together = [];
      await Promise.all(batch);
    };
    const execute = async (index: number, call: ToolUse) => {
      const label = labelFor(run.kind, call);
      if (label) log(state, label);
      const began = Date.now();
      const outcome: ToolOutcome = await executeTool(run.kind, call.name, call.input, ctx);
      const result = outcome.result;
      trace(
        run,
        'run.tool',
        {
          tool: call.name,
          ok: result.ok,
          ms: Date.now() - began,
          ...(!result.ok && { code: result.error.code, retryable: result.error.retryable }),
        },
        result.ok ? 'info' : 'warn',
      );
      collect(run, call.name, outcome.result);
      outcomes[index] = outcome.result;
    };
    for (const [index, call] of calls.entries()) {
      signal.throwIfAborted();
      const effects = findTool(call.name)?.sideEffects;
      if (asked >= 0) {
        counted[index] = false;
        outcomes[index] = failure(
          'needs_user',
          'Not run: the run is waiting for the user. Call it again after the answer if it is still needed.',
        );
      } else if (effects === 'asks_user') {
        await settle();
        const checked = checkCall(run.kind, call.name, call.input);
        if (!checked.result.ok) outcomes[index] = checked.result;
        else {
          asked = index;
          counted[index] = false;
          question = checked.args as typeof question;
        }
      } else if (effects === 'none') together.push(execute(index, call));
      else {
        await settle();
        await execute(index, call);
      }
    }
    await settle();
    signal.throwIfAborted();
    outcomes.forEach((outcome, index) => {
      if (!counted[index] || !outcome) return;
      header.errorStreak = outcome.ok ? 0 : header.errorStreak + 1;
    });
    const results = calls.map((call, index) =>
      index === asked ? null : toolResult(call.id, outcomes[index]!),
    );
    if (asked < 0 || !question) return results as ToolResultBlock[];
    header.pending = { toolUseId: calls[asked]!.id, results };
    const options = (question.options ?? []).map((option) => sanitizeUntrusted(option, 120));
    suspend(
      state,
      {
        text: sanitizeUntrusted(question.question, 400),
        options,
        // A question without options can only be answered in the user's own words.
        allowFreeText: question.allow_free_text || !options.length,
        kind: 'question',
      },
      'Waiting for your answer.',
    );
    return undefined;
  }

  function labelFor(kind: RunKind, call: ToolUse): string | undefined {
    const checked = checkCall(kind, call.name, call.input);
    if (!checked.result.ok || !checked.def?.progress) return undefined;
    return checked.def.progress(checked.args as never);
  }

  /**
   * The kill switch: at the month's spending limit the run stops and waits, and nothing is sent.
   * True when it did. Asked before every request, a request sent again included.
   */
  function heldAtSpendLimit(state: Live): boolean {
    const spend = deps.spend?.();
    if (!spend?.reached) return false;
    state.header.spendStop = true;
    suspend(
      state,
      {
        text: spendStopMessage(spend) + ' Then choose Continue.',
        options: ['Continue', 'Stop'],
        allowFreeText: false,
        kind: 'budget',
      },
      'Reached the spending limit for this month. Waiting for your decision.',
    );
    return true;
  }

  /**
   * One model call. Re-issues a turn whose streamed tool input could not be parsed. Resolves to
   * nothing when the month's spending limit was reached before it could be sent again: the run is
   * then waiting for the user.
   */
  async function request(
    state: Live,
    client: Anthropic,
    body: StreamParams,
    pricing: ReturnType<AgentDeps['pricing']>,
  ): Promise<Anthropic.Beta.BetaMessage | undefined> {
    const signal = state.controller.signal;
    for (let attempt = 0; ; attempt++) {
      // A request sent again is a request: the limit may have been reached by the attempt before
      // it, or by other work meanwhile.
      if (attempt > 0 && heldAtSpendLimit(state)) return undefined;
      const { fallbacks: _fallbacks, betas: _betas, ...plain } = body;
      const params = state.header.fallbacksOff ? (plain as StreamParams) : body;
      let stream: ReturnType<typeof client.beta.messages.stream> | undefined;
      const sent = Date.now();
      try {
        stream = client.beta.messages.stream(params, { signal });
        return await stream.finalMessage();
      } catch (error) {
        if (!signal.aborted)
          trace(
            state.run,
            'run.call_failed',
            {
              attempt: attempt + 1,
              ms: Date.now() - sent,
              kind: error instanceof Error ? error.name : 'unknown',
              ...(error instanceof Anthropic.APIError && error.status && { httpStatus: error.status }),
            },
            'warn',
          );
        // An interrupted stream can still carry usage the provider bills. It is recorded at once,
        // so the month's spending counts it before anything else is sent.
        const partial = stream?.currentMessage?.usage;
        if (partial) {
          state.run.usage = addUsage(state.run.usage, partial, state.run.model, pricing);
          persist(state);
        }
        if (signal.aborted) throw error;
        if (
          error instanceof Anthropic.BadRequestError &&
          params.fallbacks &&
          !state.header.fallbacksOff
        ) {
          // The fallback opt-in is a beta that an organization may not have. Continue without it.
          state.header.fallbacksOff = true;
          continue;
        }
        // Only an unparseable streamed input or a dropped connection is worth sending again.
        if (error instanceof Anthropic.APIError) throw error;
        if (attempt >= 2)
          throw Error('Claude’s reply could not be read after three attempts. Try again.');
      }
    }
  }

  async function loop(state: Live): Promise<void> {
    const { run, header } = state;
    const signal = state.controller.signal;
    const settings = deps.settings();
    const limits: Limits = limitsFor(run.kind, settings);
    const key = await deps.apiKey();
    if (!key) return finish(state, 'failed', 'Add your Anthropic API key in Settings.', 'no_key');
    const notes = deps.siteNotes();
    const system = buildSystemPrompt(assets().systemPrompt, notes, settings);
    const toolDefinitions = apiTools(run.kind);
    const hash = promptHash(system, toolDefinitions, notes);
    if (run.promptHash !== hash) {
      // The prompt or the tools changed since this conversation began, so its earlier reasoning
      // no longer verifies. Drop it once and continue under the current prompt.
      if (state.api.length > 1) state.api = stripReasoning(state.api);
      run.promptHash = hash;
    }
    const model = deps.models?.().find((entry) => entry.id === run.model);
    const defaults = assets().modelDefaults;
    const effort = effortFor(
      model,
      defaults.roles[run.kind === 'project_plan' ? 'planner' : 'agent'].effort,
    );
    // No output cap of the app's own: each call may use the model's whole output.
    const maxTokens = model?.maxOutputTokens ?? limits.fallbackTokensPerCall;
    const fallbacks = defaults.models[run.model]?.fallbacks === true;
    const secrets = [key, ...deps.secrets()];
    const pricing = deps.pricing();
    const client = (deps.clientFactory ?? clientFor)(key);
    trace(run, 'run.working', {
      kind: run.kind,
      model: run.model,
      ...(effort && { effort }),
      maxTokens,
      maxSteps: limits.maxIterations * header.allowances,
      steps: run.usage.iterations,
      resumed: state.api.length > 1,
    });

    for (;;) {
      signal.throwIfAborted();
      // The whole transcript goes out with every call. If the user has lowered text sharing since
      // this run began, what it gathered under the old setting must not be sent again.
      const sharing = deps.settings().textSharing;
      const worked = header.sharing ?? sharing;
      if (sharingRank[sharing] < sharingRank[worked])
        return finish(
          state,
          'failed',
          'Text sharing was lowered while this request was running. Start it again: nothing gathered under the old setting is sent again.',
          'sharing_lowered',
        );
      header.sharing = sharing;
      // The kill switch: at the month's spending limit nothing is sent, whatever the run is for.
      if (heldAtSpendLimit(state)) return;
      const stop: BudgetStop | undefined = budgetStop(
        run.usage,
        limits,
        header.allowances,
        activeMs(state),
      );
      if (stop)
        return suspend(
          state,
          {
            text: `This run reached ${describeStop(stop, limits)}. Continue with another allowance of the same size?`,
            options: ['Continue', 'Stop'],
            allowFreeText: false,
            kind: 'budget',
          },
          'Reached a limit. Waiting for your decision.',
        );
      const body: StreamParams = {
        model: run.model,
        max_tokens: maxTokens,
        // One marker on the frozen prefix (tools render before it), and automatic caching for
        // the conversation as it grows.
        system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
        tools: toolDefinitions,
        tool_choice: { type: 'auto' },
        messages: state.api,
        cache_control: { type: 'ephemeral' },
        ...(effort ? { output_config: { effort } } : {}),
        ...(fallbacks ? { fallbacks: 'default' as const, betas: [fallbackBeta] } : {}),
      };
      scanOutbound(body, secrets);
      const sent = Date.now();
      const message = await request(state, client, body, pricing);
      if (!message) return;
      run.usage = addUsage(run.usage, message.usage, run.model, pricing);
      run.usage.iterations += 1;
      const turn = readTurn(message.content);
      trace(run, 'run.call', {
        step: run.usage.iterations,
        ms: Date.now() - sent,
        stop: message.stop_reason,
        // The model that answered: another than the run's when a fallback took over.
        ...(message.model !== run.model && { answeredBy: message.model }),
        ...(message.content.some((block) => block.type === 'fallback') && { fellBack: true }),
        input: message.usage.input_tokens,
        output: message.usage.output_tokens,
        cacheRead: message.usage.cache_read_input_tokens ?? 0,
        cacheWrite: message.usage.cache_creation_input_tokens ?? 0,
        calls: turn.calls.map((call) => call.name),
      });
      if (message.stop_reason === 'refusal') return finish(state, 'failed', refusalMessage, 'refusal');
      if (
        message.stop_reason === 'max_tokens' ||
        message.stop_reason === 'model_context_window_exceeded'
      )
        return finish(
          state,
          'failed',
          'Claude reached its output or context limit before finishing. Split the request and try again.',
          message.stop_reason,
        );
      state.api.push({ role: 'assistant', content: turn.echo });
      if (!turn.calls.length) {
        if (message.stop_reason === 'pause_turn') {
          persist(state);
          continue;
        }
        return finish(state, 'complete', turn.text || 'Finished.', 'finished');
      }
      persist(state);
      const results = await runTurn(state, turn.calls, settings);
      if (!results) return;
      state.api.push({ role: 'user', content: results });
      persist(state);
      if (header.errorStreak >= limits.maxToolErrorsInARow)
        return finish(
          state,
          'failed',
          'Stopped after repeated tool errors. Check the request and the account, then try again.',
          'tool_errors',
        );
    }
  }

  /** Never rejects: every outcome is written to the run. */
  async function drive(state: Live): Promise<RunRecord> {
    try {
      await loop(state);
    } catch (error) {
      try {
        if (state.controller.signal.aborted) finish(state, 'cancelled', 'Stopped.', 'stopped');
        else if (error instanceof SecretScanError) {
          note(state.run, 'secret_scan_blocked');
          finish(state, 'failed', error.message, 'secret_scan');
        } else
          finish(state, 'failed', publicApiError(error).message, 'api_error', {
            error: error instanceof Error ? error.name : 'unknown',
            ...(error instanceof Anthropic.APIError && error.status && { httpStatus: error.status }),
          });
      } catch {
        // The store itself failed. The run is reported as it stands.
        state.run.status = 'failed';
      }
    } finally {
      live.delete(state.run.id);
    }
    return state.run;
  }
  function launch(state: Live): Promise<RunRecord> {
    const done = drive(state);
    live.set(state.run.id, { state, done });
    return done;
  }

  function start(spec: RunSpec) {
    const settings = deps.settings();
    const at = iso();
    const known = deps.models?.();
    const planning = spec.kind === 'project_plan';
    const picked = planning ? settings.plannerModel : settings.model;
    // An empty pick is the automatic choice; so is a pick the key no longer offers.
    const model =
      spec.model ||
      (known
        ? resolveModel(planning ? 'planner' : 'agent', picked, known, assets().modelDefaults)
        : picked || settings.model);
    const toolDefinitions = apiTools(spec.kind);
    const notes = deps.siteNotes();
    const system = buildSystemPrompt(assets().systemPrompt, notes, settings);
    // A credential in what the user typed is taken out before the run is recorded: it reaches
    // neither the database nor the screens, and the run ends without a call to Claude.
    const registered = deps.secrets();
    const credential =
      containsSecret(spec.userText, registered) || holdsSecret(spec.context, registered);
    if (credential)
      spec = {
        ...spec,
        userText: scrub(spec.userText, registered),
        ...(spec.context ? { context: scrubDeep(spec.context, registered) } : {}),
      };
    const run: RunRecord = {
      id: randomUUID(),
      kind: spec.kind,
      status: 'running',
      request: spec.userText,
      model,
      messages: [],
      log: [],
      result: { pullIds: [], jobIds: [] },
      options: { ...spec.options },
      usage: emptyUsage(),
      ...(spec.jobId ? { jobId: spec.jobId } : {}),
      promptHash: promptHash(system, toolDefinitions, notes),
      createdAt: at,
      updatedAt: at,
    };
    const state: Live = {
      run,
      header: { role: 'codepull.meta', v: 1, allowances: 1, activeMs: 0, errorStreak: 0 },
      api: [{ role: 'user', content: firstUserMessage(spec, now()) }],
      controller: new AbortController(),
      since: now(),
    };
    run.messages = [state.header, ...state.api];
    deps.runs.create(run);
    notify();
    const spend = deps.spend?.();
    const noModel = !model || (known && !known.some((entry) => entry.id === model));
    const refusal = credential
      ? credentialInRequest
      : !spec.userText.trim()
        ? 'Enter a request or project description.'
        : noModel
          ? 'No Claude model is available to your API key. Choose Refresh models in Settings.'
          : spend?.reached
            ? spendStopMessage(spend)
            : undefined;
    trace(run, 'run.started', {
      kind: run.kind,
      model: run.model,
      ...(spec.options.sourceUrl && { addressGiven: true }),
    });
    if (refusal) {
      if (credential) note(run, 'secret_scan_blocked');
      finish(
        state,
        'failed',
        refusal,
        credential
          ? 'credential'
          : !spec.userText.trim()
            ? 'empty_request'
            : noModel
              ? 'no_model'
              : 'spend_limit',
      );
      return { runId: run.id, done: Promise.resolve(run) };
    }
    return { runId: run.id, done: launch(state) };
  }

  function answer(runId: string, text: string) {
    if (live.has(runId)) throw Error('This run is already working.');
    const run = deps.runs.get(runId);
    if (!run) throw Error('Run not found.');
    const question = run.question;
    if (run.status !== 'awaiting_user' || !question)
      throw Error('This run is not waiting for an answer.');
    const { header, api } = split(run);
    if (header.compacted) throw Error('This run has ended.');
    const state: Live = { run, header, api, controller: new AbortController(), since: now() };
    const typed = sanitizeUntrusted(String(text ?? ''), 2000);
    const option = question.options.find((entry) => entry.toLowerCase() === typed.toLowerCase());
    const reply = option ?? typed;
    if (!reply) throw Error('Enter an answer.');
    // An answer in the user's own words is checked like a request. Nothing of it is kept: the
    // question stays open for an answer without the credential.
    if (!option && containsSecret(typed, deps.secrets())) throw Error(credentialInAnswer);
    if (question.kind === 'budget') {
      if (reply !== 'Continue') {
        finish(state, 'cancelled', 'Stopped at the limit.', 'stopped_at_limit');
        return { done: Promise.resolve(run) };
      }
      if (header.spendStop) {
        // Nothing of the run's own was used up. The loop checks the month's limit again.
        header.spendStop = undefined;
        note(run, 'Continuing.');
      } else {
        header.allowances += 1;
        note(run, 'Continuing with another allowance.');
      }
    } else {
      if (!question.allowFreeText && !option) throw Error('Choose one of the offered answers.');
      const pending = header.pending;
      if (!pending) {
        finish(
          state,
          'failed',
          'This question can no longer be answered. Start the request again.',
          'unanswerable',
        );
        return { done: Promise.resolve(run) };
      }
      const answered = toolResult(pending.toolUseId, { ok: true, user_answer: reply });
      api.push({ role: 'user', content: pending.results.map((result) => result ?? answered) });
      header.pending = undefined;
      note(run, 'You answered: ' + sanitizeUntrusted(reply, 160));
    }
    run.status = 'running';
    run.question = undefined;
    persist(state);
    return { done: launch(state) };
  }

  function stop(runId: string) {
    const working = live.get(runId);
    if (working) return working.state.controller.abort();
    const run = deps.runs.get(runId);
    if (!run || run.status !== 'awaiting_user') return;
    const { header, api } = split(run);
    finish(
      { run, header, api, controller: new AbortController(), since: now() },
      'cancelled',
      'Stopped.',
      'stopped',
    );
  }

  function recover() {
    for (const run of deps.runs.list(500)) {
      if (run.status !== 'running' || live.has(run.id)) continue;
      const { header, api } = split(run);
      finish(
        { run, header, api, controller: new AbortController(), since: now() },
        'failed',
        interrupted,
        'interrupted',
      );
    }
  }

  return {
    start,
    answer,
    stop,
    recover,
    active: () => [...live.keys()],
    stopAll: async () => {
      const working = [...live.values()];
      for (const { state } of working) state.controller.abort();
      await Promise.allSettled(working.map(({ done }) => done));
    },
  };
}
