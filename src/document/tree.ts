import { canonicalSection as sectionMarker } from '../shared/section';
export { sectionMarker };
import { z } from 'zod';

export const TREE_SCHEMA_VERSION = 1 as const;
const label = z.string().trim().min(1);
const natural = z.number().int().nonnegative();
const mark = z.enum([
  'i',
  'b',
  'amend',
  'amend_tag',
  'xref_extract',
  'xref_section',
  'term',
  'sup',
  'sub',
]);
const span = z.object({
  start: natural,
  end: natural,
  marks: z.array(mark).min(1),
  href: z.string().optional(),
  heuristic: z.boolean().optional(),
});
const scope = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('section') }),
  z.object({ kind: z.literal('chapter') }),
  z.object({ kind: z.literal('article') }),
  z.object({ kind: z.literal('subsection'), marker: label }),
  z.object({ kind: z.literal('custom'), includeBlockIds: z.array(label).min(1), reason: label }),
]);
const meta = z.object({
  headerLine: label,
  codeTitle: label,
  jurisdiction: label,
  codeId: label,
  edition: label,
  chapterLabel: label.optional(),
  articleLabel: label.optional(),
  targetCanonical: label,
  scope,
  sourceUrl: label,
  pulledAt: z.string().datetime(),
  adoptionBannerRaw: z.string().optional(),
  extractorVersion: label,
  heuristicsUsed: z.array(label),
});
const base = {
  id: label,
  depth: natural.max(100),
  domRef: z.object({ index: natural, path: z.string().optional() }).optional(),
  provenance: z
    .object({
      markerSource: z.enum(['dom_text', 'css_counter', 'computed_style', 'reconstructed']).optional(),
    })
    .optional(),
};
const body = { text: z.string(), spans: z.array(span) };
const cell = z.object({
  text: z.string(),
  colspan: natural.min(1).max(100).optional(),
  rowspan: natural.min(1).max(100).optional(),
  spans: z.array(span).optional(),
  /** How the page sets the cell's text across it. Absent: from the left, as most cells are. */
  align: z.enum(['center', 'right']).optional(),
});
const block = z.discriminatedUnion('type', [
  z.object({
    ...base,
    ...body,
    type: z.literal('heading'),
    marker: label,
    /** How the printed marker is set, e.g. italic in amended text. Absent: like the heading. */
    markerMarks: z.array(mark).optional(),
    prefixTags: z.array(label).optional(),
  }),
  z.object({
    ...base,
    ...body,
    type: z.literal('paragraph'),
    variant: z.enum(['body', 'continuation', 'titled']),
    marker: label.optional(),
    markerMarks: z.array(mark).optional(),
    title: z.string().optional(),
    titleTerminator: z.string().optional(),
    /** The page sets the title's closing period or colon in italics, with the title. */
    titleTerminatorItalic: z.boolean().optional(),
  }),
  z.object({
    ...base,
    ...body,
    type: z.literal('list_item'),
    level: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    marker: label,
    markerMarks: z.array(mark).optional(),
  }),
  z.object({
    ...base,
    ...body,
    type: z.literal('note'),
    kind: z.enum(['informational_note', 'exception', 'other']),
  }),
  z.object({
    ...base,
    type: z.literal('table'),
    caption: z.string().optional(),
    header: z.array(z.array(cell)),
    rows: z.array(z.array(cell)),
    provenance2: z.enum(['code_table', 'adoption_table']).optional(),
  }),
  z.object({
    ...base,
    /**
     * A figure, diagram or equation, kept as the picture the page drew. Never retyped, never read
     * by a model or by character recognition. The bytes live beside the tree, named by `sha256`.
     */
    type: z.literal('image'),
    kind: z.enum(['figure', 'equation']),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    mime: z.literal('image/png'),
    /** The size printed on the page, in CSS pixels. Documents print it at this size. */
    width: z.number().positive().max(10_000),
    height: z.number().positive().max(10_000),
    pixelWidth: natural.min(1).max(40_000),
    pixelHeight: natural.min(1).max(40_000),
  }),
  z.object({
    ...base,
    type: z.literal('figure'),
    caption: z.string().optional(),
    imageArtifactId: label.optional(),
  }),
  z.object({
    ...base,
    type: z.literal('gap'),
    reason: z.enum([
      'skipped_by_request',
      'not_visible',
      'figure_not_captured',
      'table_not_parsed',
      'extraction_unsupported_node',
    ]),
    detail: z.string().optional(),
  }),
]);
export const treeSchema = z.object({
  schemaVersion: z.literal(TREE_SCHEMA_VERSION),
  meta,
  blocks: z.array(block).min(1),
});
export type SectionTree = z.infer<typeof treeSchema>;
export type Block = z.infer<typeof block>;
export type TreeMeta = z.infer<typeof meta>;
export type Scope = z.infer<typeof scope>;
export type Span = z.infer<typeof span>;
export type Mark = z.infer<typeof mark>;
export type Cell = z.infer<typeof cell>;

/**
 * Characters that print nothing: a soft hyphen, zero-width spaces and joiners, a left-to-right
 * mark, a word joiner, the invisible operators equation markup puts between its terms, and a
 * byte-order mark. They are left out of what is read, of what is printed and of every comparison.
 * A soft hyphen left in a document prints as a hyphen wherever a line happens to break at it, a
 * hyphen the code does not have; the others print nothing, so a PDF read back never holds them.
 * Marks that turn text from right to left are not here: they change what is printed.
 *
 * The page reader repeats this class (`UNPRINTED` in `src/extract/page.ts`): a page program
 * cannot import. `test/document.test.ts` checks the two are the same.
 */
export const UNPRINTED = /[\u00AD\u200B-\u200E\u2060-\u2064\uFEFF]/g;
/** The text without the characters that print nothing. */
export function printed(s: string): string {
  return s.replace(UNPRINTED, '');
}

export function normalizeStored(s: string): string {
  return printed(s.normalize('NFC'))
    .replace(/[ \u00A0\u202F\u2000-\u200A\t\r\n]+/g, ' ')
    .trim();
}

export function normalizeForCompare(s: string): string {
  return normalizeStored(s).normalize('NFKC').replace(/\s+/gu, ' ').trim();
}

export function validateTree(input: unknown): SectionTree {
  const tree = treeSchema.parse(input);
  const ids = new Set<string>();
  let previousDepth: number | undefined;
  let firstHeading: string | undefined;
  for (const b of tree.blocks) {
    if (ids.has(b.id)) throw new Error('Duplicate document block ID: ' + b.id);
    ids.add(b.id);
    // A user-selected omission can remove any number of enclosing headings. Retained headings keep their source depth.
    if (tree.meta.scope.kind === 'custom' && b.type === 'gap' && b.reason === 'skipped_by_request')
      previousDepth = undefined;
    if (b.type === 'heading') {
      if (previousDepth !== undefined && b.depth > previousDepth + 1)
        throw new Error('Heading depth skips a level at ' + b.id);
      previousDepth = b.depth;
      firstHeading ??= sectionMarker(b.marker.replace(/\*$/, ''));
    }
    if (
      b.type === 'paragraph' &&
      b.variant === 'titled' &&
      (!b.marker || !b.title || b.titleTerminator === undefined)
    ) {
      throw new Error('Incomplete titled paragraph at ' + b.id);
    }
    const parts = b.type === 'table' ? [...b.header, ...b.rows].flat() : 'text' in b ? [b] : [];
    for (const part of parts) {
      for (const s of part.spans ?? []) {
        if (s.end <= s.start || s.end > part.text.length)
          throw new Error('Invalid span offsets at ' + b.id);
      }
    }
    if (
      b.type === 'figure' &&
      !tree.blocks.some((other) => other.type === 'gap' && other.reason === 'figure_not_captured')
    ) {
      throw new Error('A figure requires a recorded capture gap.');
    }
  }
  const requested = tree.meta.scope;
  if (!firstHeading) throw new Error('Section has no heading.');
  if (requested.kind === 'section' || requested.kind === 'subsection') {
    const target = sectionMarker(tree.meta.targetCanonical);
    // A nested subsection such as 695.4(B)(2) begins at its innermost printed marker, (2).
    const subMatch =
      requested.kind === 'subsection' &&
      sectionMarker(requested.marker).endsWith(firstHeading) &&
      target.endsWith(firstHeading);
    if (firstHeading !== target && !subMatch)
      throw new Error('First heading does not match the requested section.');
  }
  if (
    requested.kind === 'custom' &&
    !tree.blocks.some((b) => b.type === 'gap' && b.reason === 'skipped_by_request')
  ) {
    throw new Error('Partial scope requires a visible gap.');
  }
  return tree;
}

export function segments(text: string, spans: Span[]): { text: string; marks: Mark[] }[] {
  const cuts = [...new Set([0, text.length, ...spans.flatMap((s) => [s.start, s.end])])].sort(
    (a, b) => a - b,
  );
  return cuts.slice(1).map((end, index) => {
    const start = cuts[index]!;
    return {
      text: text.slice(start, end),
      marks: [...new Set(spans.filter((s) => s.start <= start && end <= s.end).flatMap((s) => s.marks))],
    };
  });
}

export function flattenBlock(b: Block): string[] {
  switch (b.type) {
    case 'heading':
      return [[...(b.prefixTags ?? []), b.marker, b.text].join(' ')];
    case 'paragraph':
      return b.variant === 'titled'
        ? [[b.marker, b.title! + b.titleTerminator!, b.text].join(' ')]
        : [b.text];
    case 'list_item':
      return [b.marker + ' ' + b.text];
    case 'note':
      return [b.text];
    case 'table':
      return [
        ...(b.caption ? [b.caption] : []),
        ...[...b.header, ...b.rows].map((row) => row.map((c) => c.text).join(' ')),
      ];
    case 'figure':
      return b.caption ? [b.caption] : [];
    case 'image':
    case 'gap':
      return [];
  }
}

export function exportBlocks(tree: SectionTree, includeAdoptionTable = false): Block[] {
  return tree.blocks.filter(
    (b) => includeAdoptionTable || b.type !== 'table' || b.provenance2 !== 'adoption_table',
  );
}
