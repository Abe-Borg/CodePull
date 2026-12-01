/**
 * The Claude tool loop. Claude decides what to pull and where; the app's services retrieve, verify
 * and render. See `services.ts` for the contract this module calls.
 */
export * from './services';
export {
  type AgentAssets,
  type ClientFactory,
  clientFor,
  defaultAssetsDir,
  type Effort,
  effortFor,
  EFFORTS,
  listModels,
  loadAgentAssets,
  type ModelDefaults,
  type ModelRole,
  pickModel,
  publicApiError,
  readModelDefaults,
  readPricing,
  resolveModel,
  sanitizeError,
} from './client';
export {
  allowedTools,
  containsSecret,
  type RunKind,
  sanitizeUntrusted,
  sanitizeUntrustedFields,
  scanOutbound,
  scrub,
  SecretScanError,
  toolAllowed,
  type ToolName,
} from './safety';
export {
  addUsage,
  budgetStop,
  type BudgetStop,
  emptyUsage,
  estimateCost,
  type Limits,
  limitsFor,
  maxToolErrorsInARow,
  wallClockMs,
} from './budget';
export {
  boundSiteNotes,
  buildSystemPrompt,
  describeLimits,
  firstUserMessage,
  promptHash,
} from './prompts';
export {
  type AnyTool,
  apiTools,
  boundResult,
  checkCall,
  executeTool,
  findTool,
  type SideEffects,
  type ToolCtx,
  type ToolDef,
  type ToolFailure,
  type ToolOutcome,
  type ToolResult,
  tools,
  toolsFor,
} from './tools';
export {
  type AgentRuntime,
  compactTranscript,
  createRuntime,
  readTurn,
  type RunSpec,
  type RuntimeDeps,
} from './runtime';
