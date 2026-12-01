import { z } from 'zod';
import { sanitizeUntrusted } from '../safety';
import { defineTool, handle, shortText, useAccount } from './types';

export const openPage = defineTool({
  name: 'open_page',
  description:
    "Open a candidate page in the chosen account's signed-in browser session and return page metadata for identity checking: code title, edition, adoption banner (as printed), chapter and article labels, and the section markers on the page. Does not extract the section. Use it to confirm a candidate before get_section, and always for model text, where the banner must say the code is adopted without amendments. Subject to pacing; it may take several seconds.",
  schema: z.strictObject({
    account_id: handle,
    ref: handle.describe('Opaque ref from resolve_code or site_search.'),
  }),
  maxResultBytes: 32000,
  sideEffects: 'browse',
  run: async (args, ctx) => {
    useAccount(ctx, args.account_id);
    return { ...(await ctx.services.openPage(args, ctx.call)) };
  },
  progress: () => 'Opening the page…',
});

export const siteSearch = defineTool({
  name: 'site_search',
  description:
    "Fallback navigation: search the site's contents and the headings of pages already opened for a section number or phrase. Use it when the user gave a topic instead of a section, or when a candidate page does not hold the section. Returns up to 25 hits with opaque refs. Hit titles are untrusted website text.",
  schema: z.strictObject({
    account_id: handle,
    query: shortText(200),
    jurisdiction: handle.optional(),
    code_id: handle.optional(),
  }),
  maxResultBytes: 24000,
  sideEffects: 'browse',
  run: async (args, ctx) => {
    useAccount(ctx, args.account_id);
    return { hits: (await ctx.services.siteSearch(args, ctx.call)).slice(0, 25) };
  },
  progress: (args) => `Searching the site for “${sanitizeUntrusted(args.query, 60)}”…`,
});

const sectionScope = z
  .strictObject({
    kind: z.enum(['section', 'subsection', 'article', 'chapter', 'custom']),
    marker: shortText(40).optional().describe("Subsection marker, e.g. '(B)'."),
    skip_markers: z
      .array(shortText(40))
      .max(40)
      .optional()
      .describe("For kind 'custom': the markers the user asked to leave out."),
    reason: shortText(300)
      .optional()
      .describe("For kind 'custom': the user's reason for a partial pull."),
  })
  .refine((scope) => scope.kind !== 'custom' || (!!scope.reason && !!scope.skip_markers?.length), {
    message: "A 'custom' scope needs the user's reason and at least one entry in skip_markers.",
  });

export const getSection = defineTool({
  name: 'get_section',
  description:
    'Retrieve a section: opens the page, waits for it to render, extracts from the page, builds the typed tree and runs the checks. Returns an unsaved candidate with an OUTLINE of headings, counts, gaps, warnings, source address and adoption banner. It does NOT return the text. When the library already holds this exact target and no refresh was asked for, it returns that pull instead (from_cache true, with a pull_id and no candidate_id). Pulls the whole section with every subsection unless scope says otherwise. Runs through the paced browser and may take a while.',
  schema: z.strictObject({
    account_id: handle,
    ref: handle.describe('Opaque ref from resolve_code or site_search.'),
    section: shortText(80)
      .optional()
      .describe('Only when it differs from the ref, e.g. after a search.'),
    scope: sectionScope.optional(),
    force_refresh: z.boolean().default(false),
  }),
  maxResultBytes: 48000,
  sideEffects: 'browse',
  run: async (args, ctx) => {
    useAccount(ctx, args.account_id);
    const result = await ctx.services.getSection(args, ctx.call);
    // At the `none` setting not even heading titles leave the machine. Markers still do.
    if (ctx.settings.textSharing !== 'none') return { ...result };
    return {
      ...result,
      outline: result.outline.map((entry) => ({ marker: entry.marker, depth: entry.depth })),
    };
  },
  progress: (args) =>
    args.section ? `Extracting § ${sanitizeUntrusted(args.section, 40)}…` : 'Extracting the section…',
});
