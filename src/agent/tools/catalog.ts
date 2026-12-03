import { z } from 'zod';
import { sanitizeUntrusted } from '../safety';
import { defineTool, handle, scopeKind, shortText, textBasis, useAccount } from './types';

export const listSiteCodes = defineTool({
  name: 'list_site_codes',
  description:
    'List the codes and editions a site offers for a jurisdiction, with their titles as printed. Uses a cached catalog. When the catalog is missing or stale it loads the site index once, which needs an account_id and counts as a page load. Call this when resolve_code says the catalog for a jurisdiction is missing, or to offer the user real editions to choose from.',
  schema: z.strictObject({
    site_id: handle,
    jurisdiction: handle.describe(
      "State or place, by name or as the site's address writes it, e.g. 'California', 'north_carolina'.",
    ),
    account_id: handle.optional(),
    refresh: z.boolean().default(false),
  }),
  maxResultBytes: 64000,
  sideEffects: 'browse',
  run: async (args, ctx) => {
    // A run stays with one account. Without one named here, use the one it already has.
    const accountId = args.account_id ?? ctx.call.options.accountId ?? ctx.account.current();
    if (accountId) useAccount(ctx, accountId);
    return { ...(await ctx.services.listSiteCodes({ ...args, account_id: accountId }, ctx.call)) };
  },
  progress: (args) => `Listing codes for ${sanitizeUntrusted(args.jurisdiction, 60)}…`,
});

export const resolveCode = defineTool({
  name: 'resolve_code',
  description:
    "Turn a parsed request into concrete target candidates (site, jurisdiction, code_id, edition, canonical section) using the catalog and the library. A pure lookup: it never loads a page. Returns ranked candidates, each with an opaque ref, and says when more than one remains. For model text, set text_basis='model_via_unamended_page' and name a jurisdiction that adopts the code without amendments; candidates stay 'unverified_banner' until a page is opened.",
  schema: z.strictObject({
    site_id: handle.default('upcodes'),
    code_name: shortText(160).describe(
      "e.g. 'IFC', 'International Fire Code', 'NEC', 'California Electrical Code'",
    ),
    edition: handle.optional().describe("e.g. '2024'. Omit if the user did not say."),
    jurisdiction: handle
      .optional()
      .describe('State or place slug or name as the user said it. Omit if the user named none.'),
    section: shortText(80).describe(
      "e.g. '903.4.1', '695.4(B)'. With scope chapter, the chapter's or appendix's designation, e.g. '9' or 'A', not its first section.",
    ),
    scope: z.strictObject({ kind: scopeKind }).optional(),
    text_basis: textBasis.default('jurisdiction_adopted'),
  }),
  maxResultBytes: 32000,
  sideEffects: 'none',
  run: (args, ctx) => ({ ...ctx.services.resolveCode(args) }),
  progress: (args) =>
    `Resolving ${sanitizeUntrusted([args.code_name, args.edition].filter(Boolean).join(' '), 80)} § ${sanitizeUntrusted(args.section, 40)}…`,
});
