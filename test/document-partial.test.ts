import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadReference, treeToHtml, verifySource, type Block, type SectionTree } from '../src/document';
import { derivePartialSection } from '../src/document/partial';

const reference = loadReference(path.resolve('reference'));
async function example() {
  const { tree: fixture } = await reference;
  const blocks: Block[] = [
    {
      id: 'title',
      type: 'heading',
      depth: 0,
      marker: '1.1',
      text: 'Example',
      spans: [],
      domRef: { index: 0, path: 'header' },
    },
    {
      id: 'summary',
      type: 'paragraph',
      variant: 'body',
      depth: 0,
      text: 'Summary',
      spans: [],
      domRef: { index: 1 },
    },
    {
      id: 'a',
      type: 'heading',
      depth: 1,
      marker: '(A)',
      text: 'First',
      spans: [],
      domRef: { index: 2 },
    },
    {
      id: 'n',
      type: 'heading',
      depth: 2,
      marker: '(1)',
      text: 'Nested',
      spans: [],
      domRef: { index: 3 },
    },
    {
      id: 'table',
      type: 'table',
      depth: 2,
      caption: 'Table 1',
      header: [[{ text: 'A' }, { text: 'B' }]],
      rows: [[{ text: 'One' }, { text: 'Two' }]],
      domRef: { index: 4 },
    },
    {
      id: 'existing',
      type: 'gap',
      depth: 2,
      reason: 'figure_not_captured',
      detail: 'Figure unavailable.',
      domRef: { index: 7 },
    },
    {
      id: 'last',
      type: 'paragraph',
      depth: 2,
      variant: 'body',
      text: 'End',
      spans: [],
      domRef: { index: 7 },
    },
  ];
  return {
    tree: { ...fixture, meta: { ...fixture.meta, targetCanonical: '1.1' }, blocks } as SectionTree,
    rawLines: [
      '1.1  Example',
      'Summary',
      '(A) First',
      '(1) Nested',
      'Table 1',
      'A\tB',
      'One\u00a0Two',
      'End',
    ],
  };
}
test('partial section preserves source strings, original provenance, and all existing gaps', async () => {
  const { tree, rawLines } = await example();
  const { tree: excerpt, rawLines: evidence } = derivePartialSection(
    tree,
    rawLines,
    ['table', 'n', 'title'],
    'Only the nested table.',
  );
  assert.deepEqual(evidence, ['1.1  Example', '(1) Nested', 'Table 1', 'A\tB', 'One\u00a0Two']);
  assert.deepEqual(excerpt.meta, {
    ...tree.meta,
    scope: {
      kind: 'custom',
      includeBlockIds: ['title', 'n', 'table'],
      reason: 'Only the nested table.',
    },
  });
  assert.deepEqual(
    excerpt.blocks.map((b) => b.type),
    ['heading', 'gap', 'heading', 'table', 'gap', 'gap'],
  );
  assert.deepEqual(excerpt.blocks[2], tree.blocks[3]);
  assert.deepEqual(excerpt.blocks[4], tree.blocks[5]);
  assert.equal(excerpt.blocks[1]?.type === 'gap' && excerpt.blocks[1].reason, 'skipped_by_request');
  assert.match(
    excerpt.blocks[1]?.type === 'gap' ? excerpt.blocks[1].detail! : '',
    /summary through \(A\) \(a\)/,
  );
  const html = treeToHtml(excerpt, { embedFonts: false });
  assert.ok(!html.includes('Only the nested table.') && !html.includes('Figure unavailable.'));
  const report = verifySource({
    tree: excerpt,
    rawLines: evidence,
    accountLabel: 'Example',
    appVersion: 'test',
    boundaryConfirmed: true,
  });
  assert.equal(report.checks.V1.ok, true);
  assert.equal(report.stats.gaps, 3);
  assert.equal(tree.meta.scope.kind, 'section');
});
test('partial section checks removed content and every table line, rejecting broken maps or corrupt evidence', async () => {
  const { tree, rawLines } = await example();
  const keep = ['title', 'summary'];
  for (const bad of [
    rawLines.slice(0, 7),
    rawLines.concat('Unexpected text'),
    rawLines.map((v, i) => (i === 6 ? 'One Three' : v)),
  ]) {
    assert.throws(() => derivePartialSection(tree, bad, keep, 'Excerpt'), /source|offset/i);
  }
  const broken = structuredClone(tree);
  broken.blocks[3]!.domRef!.index = 9;
  assert.throws(() => derivePartialSection(broken, rawLines, keep, 'Excerpt'), /offset|source/i);
  assert.throws(
    () => derivePartialSection(tree, rawLines, ['table'], 'Excerpt'),
    /first section heading/,
  );
  assert.throws(() => derivePartialSection(tree, rawLines, ['title', 'foreign'], 'Excerpt'), /outside/);
  assert.throws(
    () =>
      derivePartialSection(
        tree,
        rawLines,
        tree.blocks.map((b) => b.id),
        'Excerpt',
      ),
    /Omit at least/,
  );
  assert.throws(() => derivePartialSection(tree, rawLines, keep, ' '), /reason/);
});
test('older trees without offsets align against the entire independent baseline before a partial pull', async () => {
  const { tree, rawLines } = await reference;
  const selected = [tree.blocks[0]!.id, tree.blocks[3]!.id, tree.blocks[4]!.id];
  const result = derivePartialSection(tree, rawLines, selected, 'Request selected passages.');
  assert.equal(result.tree.meta.pulledAt, tree.meta.pulledAt);
  assert.deepEqual(result.rawLines, [rawLines[0], rawLines[3], rawLines[4]]);
  assert.throws(() => derivePartialSection(tree, rawLines.slice(0, -1), selected, 'Excerpt'), /source/i);
  assert.throws(
    () => derivePartialSection(result.tree, result.rawLines, selected, 'Again'),
    /whole section/,
  );
});
