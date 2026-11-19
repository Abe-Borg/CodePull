import { canonicalSection } from './section';
export { canonicalSection } from './section';
import { z } from 'zod';

export const id = z.uuid();
const slug = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/,
    'Use the jurisdiction or code slug from the UpCodes viewer URL.',
  );
export const section = z
  .string()
  .transform(canonicalSection)
  .pipe(
    z
      .string()
      .regex(
        /^[A-Z]*\d+[A-Z]?(?:[.-]\d+[A-Z]?)*(?:\([a-z0-9]+\))*$/i,
        'Enter a section identifier such as 695.3 or 695.4(B).',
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
  reviewedReferenceKeys: z.array(z.string()).optional(),
  bundlePath: z.string().optional(),
});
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
export const settingsPatch = z
  .object({
    model: z.string(),
    plannerModel: z.string(),
    stalenessDays: z.number().int().min(0).max(3650),
    autoRefreshStale: z.boolean(),
    acceptedTerms: z.boolean(),
  })
  .partial()
  .strict();
