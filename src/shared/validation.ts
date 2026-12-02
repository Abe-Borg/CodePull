import { canonicalSection } from './section';
export { canonicalSection } from './section';
import { z } from 'zod';
import type { Budgets, Pacing, Settings } from './bridge';
import { COMBINE_MAX } from './combine';

export const id = z.uuid();
const slug = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/,
    'Use the jurisdiction or code slug from the UpCodes viewer URL.',
  );
/**
 * A model code's own name in front of a section number ("IBC 903.2") is the code, not part of the
 * number. A state code's word in front ("SPS 381.01") is part of it (`canonicalSection`).
 */
const MODEL_CODE_NAME =
  /^(?:IBC|IFC|IMC|IPC|IRC|IECC|IEBC|IFGC|IPMC|IZC|IGCC|NEC|NFPA|UPC|UMC|CBC|CFC|CMC|CPC|CEC|CRC|ASCE|ASME|ANSI)\d/i;
export const section = z
  .string()
  .transform(canonicalSection)
  .pipe(
    z
      .string()
      .regex(
        // A section, the letter of an appendix pulled whole, or the appendix a state code lists
        // beside one of its chapters ("SPS382-APPENDIX").
        /^(?:[A-Z]*\d+[A-Z]?(?:[.-]\d+[A-Z]?)*(?:\([a-z0-9]+\))*|[A-Z]{1,2}|[A-Z]{2,4}\d+[A-Z]?-APPENDIX)$/i,
        'Enter a section identifier such as 695.3 or 695.4(B).',
      )
      .refine(
        (s) => !MODEL_CODE_NAME.test(s),
        'Enter the section number without the code’s name, such as 903.2.',
      ),
  );
export const target = z.object({
  jurisdiction: slug,
  codeId: slug,
  edition: z.string().regex(/^(?:19|20)\d{2}$/),
  section,
  scope: z.enum(['section', 'subsection', 'article', 'chapter']),
  textBasis: z.enum(['jurisdiction_adopted', 'model_via_unamended_page']),
});
export const viewerUrl = z.string().refine((s) => {
  try {
    const u = new URL(s);
    return (
      u.protocol === 'https:' &&
      ['up.codes', 'www.up.codes'].includes(u.hostname) &&
      !u.username &&
      !u.password &&
      !u.port &&
      u.pathname.startsWith('/viewer/') &&
      !u.search
    );
  } catch {
    return false;
  }
}, 'Use an HTTPS UpCodes viewer URL without query parameters.');
export const item = target.extend({
  id,
  reason: z.string().trim().min(1),
  included: z.boolean(),
  forceRefresh: z.boolean(),
  sourceUrl: viewerUrl.optional(),
  factIds: z.array(z.string()).optional(),
  origin: z.enum(['user', 'project_fact', 'xref', 'agent_suggestion']).optional(),
});
export const fact = z.object({
  id: z.string().min(1),
  label: z.string(),
  value: z.string(),
  quote: z.string(),
  confidence: z.enum(['stated', 'inferred', 'unknown']),
});
export const plan = z.object({
  id,
  title: z.string().trim().min(1),
  mode: z.enum(['quick', 'project']),
  request: z.string(),
  status: z.enum(['draft', 'approved', 'complete']),
  createdAt: z.string(),
  accountId: id.or(z.literal('')),
  items: z.array(item),
  facts: z.array(fact),
  questions: z.array(z.string()),
  includeDocx: z.boolean(),
  maxXrefDepth: z.number().int().min(0).max(2).optional(),
  maxXrefTotal: z.number().int().min(0).max(40).optional(),
  maxXrefPerParent: z.number().int().min(0).max(10).optional(),
  reviewedReferenceKeys: z.array(z.string()).optional(),
  bundlePath: z.string().optional(),
  harvest: z
    .object({
      jurisdiction: slug,
      codeId: slug,
      edition: z.string().regex(/^(?:19|20)\d{2}$/),
      readAt: z.string(),
      chapters: z
        .array(
          z.object({
            designation: z.string().max(24).optional(),
            title: z.string().max(200),
            url: viewerUrl,
            contents: z.enum(['text', 'reserved', 'deleted', 'gap']),
            unlinked: z.boolean().optional(),
            itemId: z.string().optional(),
          }),
        )
        .max(400),
    })
    .optional(),
});
export const harvestRequest = z.object({
  jurisdiction: slug,
  codeId: slug,
  edition: z.string().regex(/^(?:19|20)\d{2}$/),
  textBasis: z.enum(['jurisdiction_adopted', 'model_via_unamended_page']),
  accountId: id,
  includeDocx: z.boolean(),
});
/** Pulls to combine into one PDF, in the order the PDF holds them. */
export const combineRequest = z
  .object({
    pullIds: z
      .array(id)
      .min(2)
      .max(COMBINE_MAX)
      .refine((ids) => new Set(ids).size === ids.length, 'names a pull twice'),
    order: z.enum(['code', 'ticked', 'custom']),
    format: z.enum(['pdf', 'folder']),
    name: z.string().trim().min(1).max(100),
  })
  .strict();
export const draft = z.object({
  mode: z.enum(['quick', 'project']),
  request: z.string().trim(),
  accountId: id.or(z.literal('')),
  includeDocx: z.boolean(),
  forceRefresh: z.boolean(),
  target: target.optional(),
  sourceUrl: viewerUrl.optional(),
  previousPlanId: id.optional(),
});
export const runRequest = draft;
/** An error the screens report for the activity log. Long values are cut, not refused. */
export const screenProblem = z
  .object({
    where: z.enum(['screen', 'window', 'promise']),
    screen: z
      .string()
      .max(40)
      .regex(/^[\w ]*$/)
      .optional(),
    kind: z.string().max(60).optional(),
    message: z.string().transform((value) => value.slice(0, 1000)),
    stack: z
      .string()
      .transform((value) => value.slice(0, 8000))
      .optional(),
    components: z
      .string()
      .transform((value) => value.slice(0, 4000))
      .optional(),
  })
  .strict();

/**
 * Pacing mimics one person reading the site. The hard limits here are enforced in the browser
 * layer for every page load and cannot be raised by a setting, a tool argument or a plan.
 */
export const pacingLimits = {
  minDelaySec: { min: 6, max: 600, initial: 12 },
  jitterSec: { min: 0, max: 120, initial: 8 },
  maxPerHour: { min: 1, max: 120, initial: 40 },
  maxPerDay: { min: 1, max: 600, initial: 250 },
  intraChapterDelayMs: { min: 500, max: 60_000, initial: 1500 },
  activeWorkers: { min: 1, max: 4, initial: 2 },
} as const satisfies Record<keyof Pacing, { min: number; max: number; initial: number }>;
/**
 * Claude's working limits. Tokens are not capped by the app: a run ends when Claude is done, at its
 * step limit, or at its time limit, and at a limit it asks whether to continue. The defaults are
 * generous on purpose (1 December 2026): a normal request or plan should never reach one.
 */
export const budgetLimits = {
  requestIterations: { min: 2, max: 200, initial: 40 },
  planIterations: { min: 2, max: 200, initial: 60 },
  maxPlanItems: { min: 1, max: 60, initial: 60 },
} as const satisfies Record<keyof Budgets, { min: number; max: number; initial: number }>;
/**
 * The month's spending limit for Claude, in whole US dollars. 0 means no limit. When the month's
 * estimated cost reaches it, nothing calls Claude until the user raises it or the month ends.
 */
export const spendLimit = { min: 0, max: 100_000, initial: 200 } as const;

const bounded = <K extends string>(limits: Record<K, { min: number; max: number }>) =>
  z
    .object(
      Object.fromEntries(
        Object.entries<{ min: number; max: number }>(limits).map(([key, limit]) => [
          key,
          z.number().int().min(limit.min).max(limit.max),
        ]),
      ) as Record<K, z.ZodNumber>,
    )
    .partial()
    .strict();
const initial = <K extends string>(limits: Record<K, { initial: number }>) =>
  Object.fromEntries(
    Object.entries<{ initial: number }>(limits).map(([key, limit]) => [key, limit.initial]),
  ) as Record<K, number>;

export const defaultSettings: Settings = {
  model: '',
  plannerModel: '',
  stalenessDays: 0,
  autoRefreshStale: false,
  keepVersions: 3,
  textSharing: 'outline',
  // On by default since 1 December 2026 (the owner's decision, R9): a section the reader cannot
  // place is found by looking at the page, without the user having to turn anything on.
  visualFallback: true,
  spendLimitUsd: spendLimit.initial,
  pacing: initial(pacingLimits),
  budgets: initial(budgetLimits),
  showBrowser: false,
  includeAdoptionTable: false,
};
export const settingsPatch = z
  .object({
    model: z.string(),
    plannerModel: z.string(),
    stalenessDays: z.number().int().min(0).max(3650),
    autoRefreshStale: z.boolean(),
    keepVersions: z.number().int().min(1).max(50),
    textSharing: z.enum(['none', 'outline', 'excerpts']),
    visualFallback: z.boolean(),
    spendLimitUsd: z.number().int().min(spendLimit.min).max(spendLimit.max),
    pacing: bounded(pacingLimits),
    budgets: bounded(budgetLimits),
    showBrowser: z.boolean(),
    includeAdoptionTable: z.boolean(),
  })
  .partial()
  .strict();
export type SettingsPatch = z.infer<typeof settingsPatch>;

/** Stored preferences may predate a setting or hold a value outside a limit that has since tightened. */
export function readSettings(saved: unknown): Settings {
  const record = saved && typeof saved === 'object' ? (saved as Record<string, unknown>) : {};
  const result: Settings = {
    ...defaultSettings,
    pacing: { ...defaultSettings.pacing },
    budgets: { ...defaultSettings.budgets },
  };
  for (const [key, schema] of Object.entries(settingsPatch.shape)) {
    if (key === 'pacing' || key === 'budgets') continue;
    const parsed = schema.safeParse(record[key]);
    if (parsed.success && parsed.data !== undefined)
      (result as unknown as Record<string, unknown>)[key] = parsed.data;
  }
  const clamp = (
    into: Record<string, number>,
    limits: Record<string, { min: number; max: number }>,
    from: unknown,
  ) => {
    if (!from || typeof from !== 'object') return;
    for (const [key, limit] of Object.entries(limits)) {
      const value = (from as Record<string, unknown>)[key];
      if (typeof value === 'number' && Number.isFinite(value))
        into[key] = Math.min(limit.max, Math.max(limit.min, Math.round(value)));
    }
  };
  clamp(result.pacing as unknown as Record<string, number>, pacingLimits, record.pacing);
  clamp(result.budgets as unknown as Record<string, number>, budgetLimits, record.budgets);
  return result;
}
export function mergeSettings(current: Settings, patch: SettingsPatch): Settings {
  return readSettings({
    ...current,
    ...patch,
    pacing: { ...current.pacing, ...patch.pacing },
    budgets: { ...current.budgets, ...patch.budgets },
  });
}
