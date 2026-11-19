import { flattenBlock, normalizeForCompare, validateTree, type Block, type SectionTree } from './tree';

/** Map each original block to observed raw lines. Known DOM offsets take precedence over sequential alignment. */
function alignSource(blocks: Block[], raw: readonly string[]): string[][] {
  if (raw.some((line) => typeof line !== 'string'))
    throw new Error('Source evidence contains a non-text line.');
  const normalized = raw.map(normalizeForCompare);
  const hasOffsets = blocks.every((block) => block.domRef !== undefined);
  if (hasOffsets) {
    const boundaries = [...blocks.map((b) => b.domRef!.index), raw.length];
    if (normalized.slice(0, boundaries[0]).some(Boolean))
      throw new Error('Source evidence precedes the first mapped block.');
    return blocks.map((b, index) => {
      const start = boundaries[index]!,
        end = boundaries[index + 1]!;
      if (start > end || end > raw.length) throw new Error('Invalid source offsets for block ' + b.id);
      const actual = normalized.slice(start, end).filter(Boolean);
      const expected = flattenBlock(b).map(normalizeForCompare).filter(Boolean);
      if (actual.length !== expected.length || expected.some((text, i) => text !== actual[i])) {
        throw new Error('Stored source evidence does not match block ' + b.id);
      }
      return raw.slice(start, end);
    });
  }
  // Older verified trees omit DOM indices. Check the entire ordered sequence, including subsequently omitted blocks.
  let cursor = 0;
  const slices = blocks.map((b) => {
    const start = cursor;
    for (const expected of flattenBlock(b).map(normalizeForCompare).filter(Boolean)) {
      while (cursor < raw.length && !normalized[cursor]) cursor++;
      if (normalized[cursor] !== expected)
        throw new Error('Stored source evidence does not match block ' + b.id);
      cursor++;
    }
    return raw.slice(start, cursor);
  });
  if (normalized.slice(cursor).some(Boolean))
    throw new Error('Unmapped text remains in the source evidence.');
  return slices;
}

function location(b: Block): string {
  return 'marker' in b && b.marker ? b.marker + ' (' + b.id + ')' : b.id;
}

/**
 * Create a read-only excerpt of a verified whole section. Its original URL, capture time, IDs, DOM positions,
 * and inline offsets continue to identify the parent capture. Only the scope and ordered block selection change.
 */
export function derivePartialSection(
  original: SectionTree,
  originalRawLines: readonly string[],
  retainedBlockIds: readonly string[],
  reason: string,
): { tree: SectionTree; rawLines: string[] } {
  const source = validateTree(original);
  if (source.meta.scope.kind !== 'section')
    throw new Error('Choose a verified whole section as the source.');
  const rationale = reason.trim();
  if (!rationale) throw new Error('Enter a reason for omitting part of the section.');
  const selected = new Set(retainedBlockIds);
  const ids = new Set(source.blocks.map((b) => b.id));
  if ([...selected].some((id) => !ids.has(id)))
    throw new Error('The selection contains a block outside the source section.');
  const heading = source.blocks.find((b) => b.type === 'heading')!;
  if (!selected.has(heading.id))
    throw new Error('Retain the first section heading to identify this excerpt.');
  const includeBlockIds = source.blocks
    .filter((b) => selected.has(b.id) && b.type !== 'gap')
    .map((b) => b.id);
  if (!source.blocks.some((b) => b.type !== 'gap' && !selected.has(b.id)))
    throw new Error('Omit at least one source block to create a partial section.');
  const evidence = alignSource(source.blocks, originalRawLines);
  const blocks: Block[] = [];
  const rawLines: string[] = [];
  let omitted: Block[] = [];
  function flushOmissions() {
    if (!omitted.length) return;
    const first = omitted[0]!,
      last = omitted[omitted.length - 1]!;
    const range =
      omitted.length === 1 ? location(first) : location(first) + ' through ' + location(last);
    blocks.push({
      type: 'gap',
      id: first.id,
      depth: first.depth,
      domRef: first.domRef,
      reason: 'skipped_by_request',
      detail: 'Omitted ' + range + '. ' + rationale,
    });
    omitted = [];
  }
  for (const [index, block] of source.blocks.entries()) {
    if (block.type === 'gap' || selected.has(block.id)) {
      flushOmissions();
      blocks.push(block);
      for (const line of evidence[index]!) rawLines.push(line);
    } else {
      omitted.push(block);
    }
  }
  flushOmissions();
  const tree = validateTree({
    ...source,
    blocks,
    meta: { ...source.meta, scope: { kind: 'custom', includeBlockIds, reason: rationale } },
  });
  return { tree, rawLines };
}
