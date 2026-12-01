import { z } from 'zod';
import { projectFactsSchema } from '../../shared/project-facts';
import { ServiceError } from '../services';
import { defineTool, handle, scopeKind, shortText, textBasis, useAccount } from './types';

/**
 * The runtime intercepts this call: it stores the question, suspends the run and later answers
 * with the user's reply. `run` exists only so every tool has the same shape.
 */
export const askUser = defineTool({
  name: 'ask_user',
  description:
    'Ask the user ONE concise question when jurisdiction, edition, section or scope is ambiguous and the answer changes which page is pulled. Call it alone, not together with other tools. It suspends the run until the user answers, possibly much later. Offer options when you have real ones, for example editions from list_site_codes.',
  schema: z.strictObject({
    question: shortText(400),
    options: z.array(shortText(120)).max(6).optional(),
    allow_free_text: z.boolean().default(true),
  }),
  maxResultBytes: 24000,
  sideEffects: 'asks_user',
  run: () => {
    throw new ServiceError('needs_user', 'The run is waiting for the user.');
  },
  progress: () => 'Asking you a question…',
});

export const recordProjectFacts = defineTool({
  name: 'record_project_facts',
  description:
    "Store structured code-driving facts extracted from the user's project description. Call it once, before drafting a plan. Mark unknowns explicitly and never invent a value. A fact the user stated must quote the user's own words in source_quote; a reasoned conclusion is 'inferred'. Give every fact a short unique id so plan items can cite it.",
  schema: projectFactsSchema,
  maxResultBytes: 24000,
  sideEffects: 'writes_queue',
  run: (facts, ctx) => {
    const { fact_ids } = ctx.services.recordProjectFacts(facts, ctx.call);
    // The rows repeat the user's own words for the review screen. Claude needs only the ids.
    return { fact_ids, recorded: fact_ids.length };
  },
  progress: () => 'Recording project facts…',
});

const planItem = z.strictObject({
  site_id: handle.default('upcodes'),
  code_name: shortText(160),
  edition: handle.optional(),
  jurisdiction: handle.optional(),
  section: shortText(80).describe(
    "A section such as '903.4.1'. With scope chapter, the chapter's or appendix's own designation as the contents print it, such as '9', '11B' or 'A', never the number of its first section.",
  ),
  scope: z.strictObject({ kind: scopeKind }).optional(),
  text_basis: textBasis.default('jurisdiction_adopted'),
  reason: shortText(200).describe('ONE line. Cite the fact id that supports the item.'),
  evidence_fact_ids: z.array(handle).max(20).optional(),
  priority: z.number().int().min(1).max(3).optional(),
});

export const planPulls = defineTool({
  name: 'plan_pulls',
  description:
    'Submit the draft plan of pulls for the user to review. The software validates each target against the catalog, removes duplicates, marks items already in the library and enforces the item cap. Items it rejects come back with the reason: fix or drop them and call plan_pulls again with the full list, which replaces the draft. Sections the user added to the draft by hand are never dropped: the software keeps them after yours and reports how many in carried_over. A title the user typed for the draft is kept too, in place of yours: title_kept says so, and you should not refer to your own title then. Each item needs a ONE-LINE reason tied to a recorded fact. The plan is NOT executed until the user approves it.',
  schema: z.strictObject({
    title: shortText(120),
    items: z.array(planItem).min(1).max(60),
  }),
  maxResultBytes: 48000,
  sideEffects: 'writes_queue',
  run: (args, ctx) => ({ ...ctx.services.planPulls(args, ctx.call) }),
  progress: (args) =>
    `Drafting a plan with ${args.items.length} ${args.items.length === 1 ? 'item' : 'items'}…`,
});

export const enqueue = defineTool({
  name: 'enqueue',
  description:
    'Queue pulls for the paced worker. Give exactly one of plan_id or single. plan_id works only for a plan the user has approved. single queues one directly requested pull the user typed. Returns job ids. Items already in the library are satisfied from it unless force_refresh is set.',
  schema: z
    .strictObject({
      plan_id: handle.optional(),
      single: z
        .strictObject({
          ref: handle.describe('Opaque ref from resolve_code or site_search.'),
          account_id: handle,
          section: shortText(80).optional(),
          scope: z.strictObject({ kind: scopeKind }).optional(),
          force_refresh: z.boolean().optional(),
        })
        .optional(),
    })
    .refine((args) => !!args.plan_id !== !!args.single, {
      message: 'Give exactly one of plan_id or single.',
    }),
  maxResultBytes: 16000,
  sideEffects: 'writes_queue',
  run: (args, ctx) => {
    if (args.single) useAccount(ctx, args.single.account_id);
    return { ...ctx.services.enqueue(args, ctx.call) };
  },
  progress: () => 'Queueing…',
});
