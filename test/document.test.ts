import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import JSZip from 'jszip';
import { describeVerification } from '../src/document/review';
import {
  loadReference,
  normalizeForCompare,
  normalizeStored,
  renderDocx,
  segments,
  treeSchema,
  treeToHtml,
  validateTree,
  verifyDocx,
  verifySource,
  type Block,
  type SectionTree,
} from '../src/document';

const reference = loadReference(path.resolve('reference'));
const provenance = { accountLabel: 'Local reference', appVersion: 'test', boundaryConfirmed: true };
test('verification distinguishes child headings from empty siblings and locates historical gaps', async () => {
  const { tree } = await reference;
  const heading = (id: string, depth: number, marker: string, text: string): Block => ({
    id,
    depth,
    type: 'heading',
    marker,
    text,
    spans: [],
  });
  const gap = (id: string): Block => ({
    id,
    depth: 1,
    type: 'gap',
    reason: 'extraction_unsupported_node',
    detail:
      'A displayed list marker was unavailable as DOM text or literal computed content. The item text follows.',
  });
  const paragraph = (id: string, text: string): Block => ({
    id,
    depth: 1,
    type: 'paragraph',
    text,
    variant: 'body',
    spans: [],
  });
  const sample = {
    ...tree,
    blocks: [
      heading('section', 0, '695.1', 'Scope'),
      heading('a', 1, '(A)', 'Covered'),
      gap('g1'),
      paragraph('p1', 'First clause'),
      gap('g2'),
      paragraph('p2', 'Second clause'),
      heading('b', 1, '(B)', 'Excluded'),
      heading('c', 1, '(C)', 'Other'),
      paragraph('p3', 'Third clause'),
    ],
  };
  const report = verifySource({
    tree: sample,
    rawLines: [
      '695.1 Scope',
      '(A) Covered',
      'First clause',
      'Second clause',
      '(B) Excluded',
      '(C) Other',
      'Third clause',
    ],
    ...provenance,
  });
  assert.deepEqual(
    report.warnings.filter((w) => w.code === 'heading_without_body').map((w) => w.blockId),
    ['b'],
  );
  report.warnings.push({
    code: 'heading_without_body',
    blockId: 'section',
    message: 'A heading is immediately followed by another heading.',
  });
  const display = describeVerification(sample, report);
  assert.deepEqual(
    display.checks.filter((c) => c.gap).map((c) => [c.count, c.locations]),
    [[2, ['§ 695.1(A) · “First clause”', '§ 695.1(A) · “Second clause”']]],
  );
  assert.match(display.gaps[0]!, /First clause/);
  assert.match(display.gaps[1]!, /Second clause/);
  assert.deepEqual(
    display.checks.filter((c) => c.label === 'Heading without body text').map((c) => c.count),
    [1],
  );
});
test('committed SectionTree JSON Schema matches the runtime validation schema', async () => {
  const checkedIn = JSON.parse(await readFile(path.resolve('src/shared/tree.schema.json'), 'utf8'));
  assert.deepEqual(checkedIn, z.toJSONSchema(treeSchema));
});
test('consecutive and trailing gaps keep their positions and original diagnostics', async () => {
  const { tree } = await reference;
  const gaps: Block[] = ['one', 'two', 'three'].map((item, index) => ({
    id: item,
    type: 'gap',
    depth: 0,
    reason: 'extraction_unsupported_node',
    detail: 'Source list marker unavailable at fixture item ' + (index + 1) + '.',
  }));
  const paragraph: Block = {
    id: 'p',
    type: 'paragraph',
    variant: 'body',
    depth: 0,
    spans: [],
    text: 'Unrelated prose',
  };
  const sample = { ...tree, blocks: [tree.blocks[0]!, gaps[0]!, gaps[1]!, paragraph, gaps[2]!] };
  const report = verifySource({ tree: sample, rawLines: [], ...provenance });
  report.warnings.push({
    code: 'extraction_unsupported_node',
    blockId: 'three',
    message: 'Archived detail for the last item.',
  });
  const view = describeVerification(sample, report);
  assert.deepEqual(
    view.checks.filter((c) => c.gap).map((c) => c.count),
    [3],
  );
  ['capture block 2', 'capture block 3', 'capture block 5'].forEach((position, i) => {
    assert.ok(view.gaps[i]!.includes(position));
    assert.ok(view.gaps[i]!.includes('fixture item ' + (i + 1)));
    assert.ok(!view.gaps[i]!.includes('Unrelated prose'));
  });
  assert.match(view.gaps[2]!, /Archived detail for the last item/);
});
test('rule_R2_gap_not_filled', async () => {
  const { tree, rawLines } = await reference;
  const corrupted = structuredClone(tree);
  const body = corrupted.blocks.find((b) => b.type === 'paragraph')!;
  body.text += ' Additional invented words.';
  assert.equal(verifySource({ tree: corrupted, rawLines, ...provenance }).checks.V1.ok, false);
});
test('rule_R3_misspelling_preserved', async () => {
  const { tree, rawLines } = await reference;
  assert.match(treeToHtml(tree, { embedFonts: false }), /Envelpoe/);
  const report = verifySource({ tree, rawLines, ...provenance });
  assert.equal(report.checks.V1.ok, true);
  assert.equal(report.status, 'verified');
});
test('rule_R4_whole_section_default', async () => {
  const { tree } = await reference;
  assert.deepEqual(
    tree.blocks
      .filter((b) => b.type === 'heading' && b.depth === 1)
      .map((b) => b.type === 'heading' && b.marker),
    [...'ABCDEFGHI'].map((c) => '(' + c + ')'),
  );
});
test('rule_R4_custom_scope_has_gap_marker', async () => {
  const { tree } = await reference;
  const copy = structuredClone(tree);
  copy.meta.scope = {
    kind: 'custom',
    reason: 'Only include the first source heading',
    includeBlockIds: [copy.blocks[0]!.id],
  };
  assert.throws(() => validateTree(copy), /visible gap/);
  copy.blocks = [
    copy.blocks[0]!,
    { id: 'gap', depth: 0, type: 'gap', reason: 'skipped_by_request', detail: 'private skip reason' },
  ];
  assert.doesNotThrow(() => validateTree(copy));
  const html = treeToHtml(copy, { embedFonts: false });
  assert.ok(html.includes('· · ·'));
  assert.ok(!html.includes('private skip reason'));
});
test('rule_R7_provenance_required', async () => {
  const { tree, rawLines } = await reference;
  assert.equal(verifySource({ tree, rawLines, ...provenance, accountLabel: ' ' }).status, 'failed');
  assert.throws(() => validateTree({ ...tree, meta: { ...tree.meta, sourceUrl: '' } }));
});
test('rule_R13_model_text_requires_banner', async () => {
  const { tree, rawLines } = await reference;
  const identity = {
    jurisdiction: tree.meta.jurisdiction,
    codeId: tree.meta.codeId,
    edition: tree.meta.edition,
    section: tree.meta.targetCanonical,
    textBasis: 'model_via_unamended_page' as const,
  };
  assert.equal(verifySource({ tree, rawLines, identity, ...provenance }).checks.V5.ok, false);
  const adopted = {
    ...tree,
    meta: { ...tree.meta, adoptionBannerRaw: 'Adopts Without Amendments NFPA 70, 2020' },
  };
  assert.equal(verifySource({ tree: adopted, rawLines, identity, ...provenance }).checks.V5.ok, true);
});
test('normalization preserves punctuation, case and overlapping emphasis', () => {
  assert.equal(normalizeStored('  A\u00a0\u2009“ﬁ”\u00ad\t— §½  '), 'A “ﬁ” — §½');
  assert.equal(normalizeForCompare('ofﬁce'), 'office');
  assert.deepEqual(
    segments('abcd', [
      { start: 0, end: 3, marks: ['i'] },
      { start: 2, end: 4, marks: ['b'] },
    ]),
    [
      { text: 'ab', marks: ['i'] },
      { text: 'c', marks: ['i', 'b'] },
      { text: 'd', marks: ['b'] },
    ],
  );
});
test('DOCX roundtrip uses literal markers, source cells and exact runs, detects residual text', async () => {
  const { tree } = await reference;
  const extra: Block[] = [
    {
      id: 'x1',
      type: 'paragraph',
      depth: 1,
      variant: 'titled',
      marker: '(a)',
      title: 'Title',
      titleTerminator: '.',
      text: 'Text < &.',
      spans: [],
    },
    { id: 'x2', type: 'list_item', depth: 1, level: 2, marker: 'a.', text: 'First point.', spans: [] },
    {
      id: 'x3',
      type: 'table',
      depth: 0,
      caption: 'Table 1',
      header: [[{ text: 'Left' }, { text: 'Right' }]],
      rows: [[{ text: 'L' }, { text: 'R' }]],
    },
  ];
  const doc: SectionTree = { ...tree, blocks: [tree.blocks[0]!, ...extra] };
  const word = await renderDocx(doc);
  assert.equal((await verifyDocx(word, doc)).ok, true);
  const zip = await JSZip.loadAsync(word);
  const xml = await zip.file('word/document.xml')!.async('string');
  zip.file('word/document.xml', xml.replace('First point.', 'First point. Extra'));
  assert.equal((await verifyDocx(await zip.generateAsync({ type: 'nodebuffer' }), doc)).ok, false);
});
test('HTML escapes private page markup and never emits link targets into the output', async () => {
  const { tree } = await reference;
  const copy = structuredClone(tree);
  copy.blocks.push({
    id: 'untrusted',
    depth: 0,
    type: 'paragraph',
    variant: 'body',
    text: '<script>bad()</script>',
    spans: [{ start: 0, end: 2, marks: ['term'], href: 'https://example.org/private' }],
  });
  const html = treeToHtml(copy, { embedFonts: false });
  assert.ok(!html.includes('<script>') && !html.includes('example.org'));
});
