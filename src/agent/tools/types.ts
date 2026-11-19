import type Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import type { Settings } from '../../shared/bridge';
import type { ToolName } from '../safety';
import { type AgentServices, type CallCtx, ServiceError, type ServiceErrorCode } from '../services';

export type SideEffects = 'none' | 'browse' | 'writes_library' | 'writes_queue' | 'asks_user';

/** A run browses with one account. It is the one chosen on the form, or else the first one used. */
export interface AccountPin {
  current(): string | undefined;
  set(accountId: string): void;
}
export interface ToolCtx {
  services: AgentServices;
  call: CallCtx;
  settings: Settings;
  account: AccountPin;
}
export interface ToolFailure {
  ok: false;
  error: {
    code: ServiceErrorCode;
    message: string;
    retryable: boolean;
    detail?: Record<string, string | number | boolean>;
  };
}
export type ToolSuccess = { ok: true } & Record<string, unknown>;
export type ToolResult = ToolSuccess | ToolFailure;

export interface ToolDef<A = unknown> {
  name: ToolName;
  description: string;
  zod: z.ZodType<A>;
  /** Generated from `zod`. This is what Claude sees. */
  inputSchema: Anthropic.Tool.InputSchema;
  /** Validate nothing here: arguments are already parsed. Call one service and return its fields. */
  run(args: A, ctx: ToolCtx): Promise<Record<string, unknown>> | Record<string, unknown>;
  /** Enforced by the registry. Lists are shortened and `truncated: true` is set. */
  maxResultBytes: number;
  sideEffects: SideEffects;
  /** A status line for the run log. */
  progress?(args: A): string;
}

/** JSON Schema for the API. The root is always a plain object without composition keywords. */
export function toInputSchema(schema: z.ZodType): Anthropic.Tool.InputSchema {
  const json = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Record<
    string,
    unknown
  >;
  delete json.$schema;
  for (const banned of ['$ref', 'oneOf', 'anyOf', 'allOf'])
    if (banned in json) throw Error('A tool schema must not use ' + banned + ' at its root.');
  if (json.type !== 'object') throw Error('A tool schema must be an object.');
  return json as Anthropic.Tool.InputSchema;
}

export function defineTool<S extends z.ZodType>(def: {
  name: ToolName;
  description: string;
  schema: S;
  maxResultBytes: number;
  sideEffects: SideEffects;
  run(args: z.infer<S>, ctx: ToolCtx): Promise<Record<string, unknown>> | Record<string, unknown>;
  progress?(args: z.infer<S>): string;
}): ToolDef<z.infer<S>> {
  return {
    name: def.name,
    description: def.description,
    zod: def.schema as z.ZodType<z.infer<S>>,
    inputSchema: toInputSchema(def.schema),
    run: def.run,
    maxResultBytes: def.maxResultBytes,
    sideEffects: def.sideEffects,
    progress: def.progress,
  };
}

/** Identifiers are opaque handles issued by the app. They are never URLs. */
export const handle = z.string().trim().min(1).max(160);
export const shortText = (max: number) => z.string().trim().min(1).max(max);
export const scopeKind = z.enum(['section', 'subsection', 'article', 'chapter']);
export const textBasis = z.enum(['jurisdiction_adopted', 'model_via_unamended_page']);

/**
 * Keep a run on one account (R10). The software refuses a second account, so a block on one
 * account can never be worked around with another.
 */
export function useAccount(ctx: ToolCtx, accountId: string): string {
  const chosen = ctx.call.options.accountId ?? ctx.account.current();
  if (chosen && chosen !== accountId)
    throw new ServiceError(
      'account_unavailable',
      'This run uses one account. Do not switch accounts. Report the problem to the user instead.',
    );
  ctx.account.set(accountId);
  return accountId;
}

const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8');

/**
 * Shorten the longest lists until the result fits. Strings are never cut here, so the JSON stays
 * valid and no value is left half-written.
 */
export function boundResult<T extends Record<string, unknown>>(value: T, maxBytes: number): T {
  if (size(value) <= maxBytes) return value;
  const copy = structuredClone(value) as Record<string, unknown>;
  copy.truncated = true;
  const lists: unknown[][] = [];
  const collect = (node: unknown) => {
    if (Array.isArray(node)) {
      lists.push(node);
      node.forEach(collect);
    } else if (node && typeof node === 'object') Object.values(node).forEach(collect);
  };
  collect(copy);
  while (size(copy) > maxBytes) {
    let longest: unknown[] | undefined;
    let longestBytes = 0;
    for (const list of lists) {
      if (!list.length) continue;
      const bytes = size(list);
      if (bytes > longestBytes) {
        longest = list;
        longestBytes = bytes;
      }
    }
    if (!longest) break;
    longest.length -= Math.max(1, Math.ceil(longest.length / 10));
  }
  if (size(copy) <= maxBytes) return copy as T;
  // Nothing left to shorten: report the overflow instead of sending an oversized result.
  return {
    ok: copy.ok,
    truncated: true,
    note: 'The result was larger than this tool may return.',
  } as unknown as T;
}

export function failure(
  code: ServiceErrorCode,
  message: string,
  retryable = false,
  detail?: Record<string, string | number | boolean>,
): ToolFailure {
  return {
    ok: false,
    error: {
      code,
      message: message.slice(0, 400),
      retryable,
      ...(detail && Object.keys(detail).length ? { detail } : {}),
    },
  };
}
