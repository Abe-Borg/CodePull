import { z } from 'zod';
import { ServiceError } from '../services';
import { defineTool, handle } from './types';

export const listAccounts = defineTool({
  name: 'list_accounts',
  description:
    "List the user's saved site accounts (labels and status only; no credentials). Call this before the first tool that needs an account_id, unless the request already names the account to use.",
  schema: z.strictObject({
    site_id: handle.optional().describe("e.g. 'upcodes'. Omit to list every site."),
  }),
  maxResultBytes: 16000,
  sideEffects: 'none',
  // Only these fields ever reach Claude. A login hint, cookie or credential is never one of them.
  run: (args, ctx) => ({
    accounts: ctx.services.listAccounts(args.site_id).map((account) => ({
      account_id: account.account_id,
      label: account.label,
      site_id: account.site_id,
      status: account.status,
      is_default: account.is_default,
      ...(account.last_verified_at ? { last_verified_at: account.last_verified_at } : {}),
    })),
  }),
  progress: () => 'Checking your accounts…',
});

export const searchLibrary = defineTool({
  name: 'search_library',
  description:
    'Search previously verified pulls in the local library. Exact-key lookups are preferred: give jurisdiction, code_id, edition and section together. Free-text search matches section number and code title. Returns metadata only. Always check here before browsing.',
  schema: z.strictObject({
    query: z.string().trim().max(200).optional(),
    site_id: handle.optional(),
    jurisdiction: handle.optional(),
    code_id: handle.optional(),
    edition: handle.optional(),
    section: handle.optional(),
    limit: z.number().int().min(1).max(25).default(10),
  }),
  maxResultBytes: 48000,
  sideEffects: 'none',
  run: (args, ctx) => ({ hits: ctx.services.searchLibrary(args) }),
  progress: () => 'Checking the library…',
});

export const listXrefs = defineTool({
  name: 'list_xrefs',
  description:
    'List cross-reference candidates found in a saved pull: section references in the same code, NFPA extract locators and external standards. Context around each reference is included only when the user enabled text sharing. Extract locators and external standards are listed for the reader and are never followed.',
  schema: z.strictObject({ pull_id: handle }),
  maxResultBytes: 48000,
  sideEffects: 'none',
  run: (args, ctx) => {
    const refs = ctx.services.listXrefs(args.pull_id);
    if (ctx.settings.textSharing === 'excerpts') return { ...refs };
    // Reference context is section text. It leaves the machine only at the `excerpts` setting.
    return {
      ...refs,
      section_refs: refs.section_refs.map(({ untrusted_context: _withheld, ...ref }) => ref),
    };
  },
  progress: () => 'Listing cross references…',
});

export const readExcerpt = defineTool({
  name: 'read_excerpt',
  description:
    "Return a bounded excerpt (at most 800 characters) of a saved pull's text by block range, ONLY if the user enabled text sharing. Use it for relevance judgments, never for reproduction. Returns an error if text sharing is off.",
  schema: z.strictObject({ pull_id: handle, from_block: handle, to_block: handle }),
  maxResultBytes: 16000,
  sideEffects: 'none',
  run: (args, ctx) => {
    if (ctx.settings.textSharing !== 'excerpts')
      throw new ServiceError(
        'invalid_args',
        'Text sharing is off, so excerpts are unavailable. The text is in the pulled document.',
      );
    return { ...ctx.services.readExcerpt(args) };
  },
  progress: () => 'Reading an excerpt…',
});
