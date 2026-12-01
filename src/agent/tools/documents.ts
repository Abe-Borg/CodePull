import { z } from 'zod';
import { defineTool, handle } from './types';

const oneId = <T extends { candidate_id?: string; pull_id?: string }>(args: T) =>
  !!args.candidate_id !== !!args.pull_id;
const oneIdMessage = { message: 'Give exactly one of candidate_id or pull_id.' };

export const verify = defineTool({
  name: 'verify',
  description:
    'Run (or re-run) the software verification on a candidate or a saved pull: tree against the page text, document coverage, structure and identity. Give exactly one of candidate_id or pull_id. Returns a summary report. You cannot waive a failure.',
  schema: z
    .strictObject({ candidate_id: handle.optional(), pull_id: handle.optional() })
    .refine(oneId, oneIdMessage),
  maxResultBytes: 24000,
  sideEffects: 'none',
  run: (args, ctx) => ({ ...ctx.services.verify(args) }),
  progress: () => 'Verifying…',
});

export const renderDocument = defineTool({
  name: 'render_document',
  description:
    "Render PDF and/or DOCX from the stored tree of a verified candidate or a saved pull. Give exactly one of candidate_id or pull_id. Takes no text input. The output contains only code text, the header line and page numbers. PDF is the default; add 'docx' only when the user asked for a Word document.",
  schema: z
    .strictObject({
      candidate_id: handle.optional(),
      pull_id: handle.optional(),
      formats: z
        .array(z.enum(['pdf', 'docx']))
        .min(1)
        .max(2)
        .default(['pdf']),
      // Left out, the documents stay as they are. A default here would render every saved pull
      // again without its adopting-agency table, whatever the user's setting printed.
      include_adoption_table: z.boolean().optional(),
    })
    .refine(oneId, oneIdMessage),
  maxResultBytes: 12000,
  sideEffects: 'writes_library',
  run: async (args, ctx) => ({ ...(await ctx.services.renderDocument(args, ctx.call)) }),
  progress: () => 'Rendering the document…',
});

export const savePull = defineTool({
  name: 'save_pull',
  description:
    "Commit a verified candidate to the library, superseding any older pull with the same exact key. The software refuses a candidate whose verification failed. Call it only after you checked that the outline's first heading and the code, edition and jurisdiction match the request, and set identity_confirmed to true.",
  schema: z.strictObject({
    candidate_id: handle,
    identity_confirmed: z
      .boolean()
      .describe(
        "true only if the outline's first heading and code/edition/jurisdiction match the request",
      )
      .refine((confirmed) => confirmed === true, {
        message:
          'identity_confirmed must be true. Compare the outline with the request first; if they differ, do not save.',
      }),
    note: z
      .string()
      .trim()
      .max(300)
      .optional()
      .describe('A short remark for the library. Never document text.'),
  }),
  maxResultBytes: 8000,
  sideEffects: 'writes_library',
  run: async (args, ctx) => ({
    // `identity_confirmed` is a gate for Claude, not something the service stores.
    ...(await ctx.services.savePull(
      { candidate_id: args.candidate_id, ...(args.note ? { note: args.note } : {}) },
      ctx.call,
    )),
  }),
  progress: () => 'Saving to the library…',
});
