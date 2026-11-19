import type Anthropic from '@anthropic-ai/sdk';
import {
  allowedTools,
  type RunKind,
  sanitizeUntrustedFields,
  scrub,
  toolAllowed,
  type ToolName,
} from '../safety';
import { ServiceError } from '../services';
import { getSection, openPage, siteSearch } from './browse';
import { listSiteCodes, resolveCode } from './catalog';
import { renderDocument, savePull, verify } from './documents';
import { listAccounts, listXrefs, readExcerpt, searchLibrary } from './library';
import { askUser, enqueue, planPulls, recordProjectFacts } from './planning';
import { boundResult, failure, type ToolCtx, type ToolDef, type ToolResult } from './types';

export * from './types';

/** A tool whose argument type has been erased so tools of different shapes fit in one list. */
export type AnyTool = ToolDef<never>;

/**
 * The whole tool surface, in a fixed order so the request prefix stays byte-identical between
 * calls. No tool takes document text, HTML or a URL: Claude names things by opaque handles only.
 */
export const tools: readonly AnyTool[] = [
  listAccounts,
  searchLibrary,
  listSiteCodes,
  resolveCode,
  openPage,
  siteSearch,
  getSection,
  verify,
  renderDocument,
  savePull,
  askUser,
  recordProjectFacts,
  planPulls,
  enqueue,
  listXrefs,
  readExcerpt,
] as unknown as readonly AnyTool[];

const byName = new Map<string, AnyTool>(tools.map((tool) => [tool.name, tool]));
export function findTool(name: string): AnyTool | undefined {
  return byName.get(name);
}
export function toolsFor(kind: RunKind): AnyTool[] {
  const allowed = new Set<ToolName>(allowedTools(kind));
  return tools.filter((tool) => allowed.has(tool.name));
}

/** Definitions for the Messages API. Inputs stream as generated, so every input is validated here. */
export function apiTools(kind: RunKind): Anthropic.Beta.BetaTool[] {
  return toolsFor(kind).map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.inputSchema,
    eager_input_streaming: true,
  }));
}

export interface ToolOutcome {
  result: ToolResult;
  /** The validated arguments, when validation passed. */
  args?: unknown;
  def?: AnyTool;
}

function invalid(issues: readonly { path: PropertyKey[]; message: string }[]): string {
  return (
    'Invalid arguments: ' +
    issues
      .slice(0, 4)
      .map((issue) => (issue.path.length ? issue.path.join('.') + ': ' : '') + issue.message)
      .join('; ')
  );
}

/** Validate the name, the run's allowlist and the arguments. Nothing runs when any of them fails. */
export function checkCall(kind: RunKind, name: string, input: unknown): ToolOutcome {
  const def = findTool(name);
  if (!def || !toolAllowed(kind, name))
    return {
      result: failure(
        'invalid_args',
        `The tool ${scrub(String(name)).slice(0, 60)} is not available in this run.`,
      ),
    };
  const parsed = def.zod.safeParse(input);
  if (!parsed.success)
    return { def, result: failure('invalid_args', scrub(invalid(parsed.error.issues))) };
  return { def, args: parsed.data, result: { ok: true } };
}

function internalNote(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  return scrub(message).replace(/\s+/g, ' ').slice(0, 160);
}

/**
 * Run one call. A `ServiceError` becomes its code. Anything else is reported as `internal` with a
 * scrubbed message. Website strings are sanitized and the size cap is applied.
 */
export async function executeTool(
  kind: RunKind,
  name: string,
  input: unknown,
  ctx: ToolCtx,
): Promise<ToolOutcome> {
  const checked = checkCall(kind, name, input);
  if (!checked.result.ok || !checked.def) return checked;
  const def = checked.def;
  try {
    const { ok: _ignored, ...fields } = await def.run(checked.args as never, ctx);
    const result = boundResult(
      sanitizeUntrustedFields({ ok: true as const, ...fields }),
      def.maxResultBytes,
    );
    return { def, args: checked.args, result };
  } catch (error) {
    // Cancellation is not a tool failure. The loop ends the run.
    if (ctx.call.signal.aborted) throw error;
    if (error instanceof ServiceError)
      return {
        def,
        args: checked.args,
        result: failure(
          error.code,
          scrub(error.message),
          error.retryable,
          sanitizeUntrustedFields(error.detail),
        ),
      };
    return {
      def,
      args: checked.args,
      result: failure('internal', ('The tool failed inside the app. ' + internalNote(error)).trim()),
    };
  }
}
