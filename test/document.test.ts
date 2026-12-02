import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import JSZip from 'jszip';
import { describeVerification } from '../src/document/review';
import {
  cellRegions,
  readSplitRows,
  UNPRINTED,
  VerificationError,
  explainFailure,
  failedChecks,
  loadReference,
  normalizeForCompare,
  normalizeStored,
  printed,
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
test('characters that print nothing are left out of comparisons and of both documents', async () => {
  // Soft hyphen, zero-width space and joiners, left-to-right mark, word joiner, the invisible
  // operators of equation markup, byte-order mark.
  const hidden = '\u00AD\u200B\u200C\u200D\u200E\u2060\u2061\u2062\u2063\u2064\uFEFF';
  assert.equal(printed('sepa\u00ADrated' + hidden), 'separated');
  assert.equal(normalizeStored('place' + hidden + 'holder'), 'placeholder');
  assert.equal(normalizeForCompare('x\u2062y'), 'xy');
  // A mark that turns text from right to left changes what is printed, so it is kept.
  for (const kept of ['\u200F', '\u202E', '\u2067', '-', '\u2010', '\u2011', '\u00A0'])
    assert.equal(printed(kept), kept);
  // The page reader cannot import: it repeats the class, and the two must be the same.
  const reader = await readFile(path.resolve('src/extract/page.ts'), 'utf8');
  const repeated = /const UNPRINTED = (\/\[[^\]]+\]\/g);/.exec(reader)?.[1];
  assert.equal(repeated, String(UNPRINTED));

  const { tree } = await reference;
  const doc: SectionTree = {
    ...tree,
    blocks: [
      tree.blocks[0]!,
      {
        id: 'p',
        depth: 0,
        type: 'paragraph',
        variant: 'body',
        text: 'Sepa\u00ADrated place\u2060holder.',
        spans: [{ start: 0, end: 10, marks: ['i'] }],
      },
      {
        id: 't',
        depth: 0,
        type: 'table',
        caption: 'Table 1 Classi\u00ADfications',
        header: [[{ text: 'Occu\u00ADpancy' }]],
        rows: [[{ text: 'Assem\u00ADbly\u200E' }]],
      },
    ],
  };
  const html = treeToHtml(doc, { embedFonts: false });
  assert.ok(!UNPRINTED.test(html), 'the print page holds none');
  UNPRINTED.lastIndex = 0;
  assert.ok(html.includes('<i>Separated</i> placeholder.') && html.includes('Classifications'));
  const word = await renderDocx(doc);
  const xml = await (await JSZip.loadAsync(word)).file('word/document.xml')!.async('string');
  assert.ok(!UNPRINTED.test(xml), 'the Word document holds none');
  UNPRINTED.lastIndex = 0;
  assert.ok(xml.includes('Occupancy') && xml.includes('Assembly'));
  assert.equal((await verifyDocx(word, doc)).ok, true);
});
test('a failed check says which document, which block, which page and which character, never the text', async () => {
  const { tree, rawLines } = await reference;
  const report = verifySource({ tree, rawLines, ...provenance });
  report.status = 'failed';
  report.checks.V2 = {
    ok: false,
    details: {
      firstDifferentCharacter: 4120,
      actualCharacters: 9001,
      expectedCharacters: 9000,
      expected: 'letter',
      printed: 'U+002D',
      page: 7,
      blockId: 'b0412',
      blockType: 'table',
      footerOk: true,
    },
  };
  const error = new VerificationError(report);
  assert.equal(
    error.message,
    'Document verification failed (V2). The PDF does not read back as the text read from the page. ' +
      'The first difference is on page 7 of the PDF, in block b0412 (a table): the page has a letter ' +
      'where the PDF has a hyphen (U+002D).',
  );
  assert.deepEqual(Object.keys(failedChecks(report)), ['V2']);
  // Pictures and page numbers are named the same way.
  report.checks.V2 = {
    ok: false,
    details: { footerOk: false, footerPage: 3, images: 2, imagesPrinted: 3 },
  };
  assert.equal(
    explainFailure(report),
    'Page 3 of the PDF does not carry its page number alone in the bottom margin. ' +
      'The PDF draws 3 picture(s) where the section holds 2.',
  );
  // The Word check places its difference in a block too, and repeats no text.
  const changed = structuredClone(tree);
  const last = changed.blocks.findLast((b) => b.type === 'paragraph')!;
  const word = await renderDocx(tree);
  if (last.type === 'paragraph') last.text = last.text + ' Zzz';
  const check = await verifyDocx(word, changed);
  assert.equal(check.ok, false);
  assert.deepEqual(
    [check.details?.blockId, check.details?.blockType, check.details?.expected, check.details?.printed],
    [last.id, 'paragraph', 'space', 'end'],
  );
  assert.ok(!JSON.stringify(check.details).includes('Zzz'));
});
test('a table row cut across pages reads cell by cell, and only that', async () => {
  const { tree } = await reference;
  const doc: SectionTree = {
    ...tree,
    blocks: [
      tree.blocks[0]!,
      {
        id: 't',
        depth: 0,
        type: 'table',
        caption: 'Table 1 Samples',
        header: [[{ text: 'Left' }, { text: 'Right' }]],
        rows: [
          [{ text: 'a1 a2 a3 a4 a5 a6' }, { text: 'b1 b2 b3 b4 b5 b6' }],
          [{ text: 'c1' }, { text: 'd1' }],
        ],
      },
      { id: 'p', depth: 0, type: 'paragraph', variant: 'body', text: 'After.', spans: [] },
    ],
  };
  const first = tree.blocks[0]!;
  const heading = first.type === 'heading' ? first.marker + ' ' + first.text : '';
  const before = [tree.meta.headerLine, heading, 'Table 1 Samples', 'Left Right'].map(
    normalizeForCompare,
  );
  const expected = [...before, 'a1 a2 a3 a4 a5 a6 b1 b2 b3 b4 b5 b6', 'c1 d1', 'After.'].join(' ');
  const regions = cellRegions(doc, false, expected)!;
  assert.ok(regions, 'the cells add up to the text');
  const heads = ['Left Right'];
  const read = (...pages: string[][]) => readSplitRows(pages, heads, expected, regions);

  // The row cut over two pages: part of each cell on each, the header rows repeated.
  assert.equal(
    read([...before, 'a1 a2 a3', 'b1 b2 b3'], ['Left Right', 'a4 a5 a6', 'b4 b5 b6', 'c1 d1', 'After.']),
    1,
  );
  // Over three pages.
  assert.equal(
    read(
      [...before, 'a1 a2', 'b1 b2'],
      ['Left Right', 'a3 a4', 'b3 b4'],
      ['Left Right', 'a5 a6', 'b5 b6', 'c1 d1', 'After.'],
    ),
    1,
  );
  // The last lines of both cells on one baseline, read as one line.
  assert.equal(
    read([...before, 'a1 a2 a3', 'b1 b2 b3'], ['Left Right', 'a4 a5 a6 b4 b5 b6', 'c1 d1', 'After.']),
    1,
  );
  // One cell ends on the first page; only the other runs on.
  assert.equal(
    read([...before, 'a1 a2 a3', 'b1 b2 b3 b4 b5 b6'], ['Left Right', 'a4 a5 a6', 'c1 d1', 'After.']),
    1,
  );

  // Refused: text read in order needs no second reading, so this one has nothing to say.
  assert.equal(
    read([...before, 'a1 a2 a3 a4 a5 a6', 'b1 b2 b3 b4 b5 b6', 'c1 d1', 'After.']),
    undefined,
  );
  // A cell left unfinished and taken up again on the same page.
  assert.equal(
    read([...before, 'a1 a2 a3', 'b1 b2 b3 b4 b5 b6', 'a4 a5 a6', 'c1 d1', 'After.']),
    undefined,
  );
  // The rest of a cell never printed.
  assert.equal(
    read([...before, 'a1 a2 a3', 'b1 b2 b3'], ['Left Right', 'b4 b5 b6', 'c1 d1', 'After.']),
    undefined,
  );
  // The rest printed after something else of the later page.
  assert.equal(
    read([...before, 'a1 a2 a3', 'b1 b2 b3 b4 b5 b6'], ['Left Right', 'c1 d1', 'a4 a5 a6', 'After.']),
    undefined,
  );
  // The rest printed a page late, after the next row: no row is read before the rest of an earlier one.
  assert.equal(
    read([...before, 'a1 a2 a3', 'b1 b2 b3 b4 b5 b6'], ['Left Right', 'c1 d1'], ['a4 a5 a6', 'After.']),
    undefined,
  );
  // Nor is a page of the other cell alone read while the first is unfinished.
  assert.equal(
    read(
      [...before, 'a1 a2 a3', 'b1 b2'],
      ['Left Right', 'b3 b4'],
      ['Left Right', 'a4 a5 a6', 'b5 b6', 'c1 d1', 'After.'],
    ),
    undefined,
  );
  // A word that is not the text's.
  assert.equal(
    read([...before, 'a1 a2 a3', 'b1 b2 b3'], ['Left Right', 'a4 a5 a7', 'b4 b5 b6', 'c1 d1', 'After.']),
    undefined,
  );
  // The cells the other way round on the page.
  assert.equal(
    read([...before, 'b1 b2 b3', 'a1 a2 a3'], ['Left Right', 'b4 b5 b6', 'a4 a5 a6', 'c1 d1', 'After.']),
    undefined,
  );
  // Text outside a table is never read this way.
  assert.equal(
    read([
      ...before.slice(0, 1),
      before[2]!,
      before[1]!,
      ...before.slice(3),
      'a1 a2 a3 a4 a5 a6 b1 b2 b3 b4 b5 b6',
      'c1 d1',
      'After.',
    ]),
    undefined,
  );
  // Two cells that hold the same line: a line can be read as either cell's, and the first way
  // tried must not decide. Regions are given directly; the pieces are joined by single spaces.
  const laid = (...pieces: (string | [string])[]) => {
    let text = '';
    const places: { start: number; end: number; table?: string }[] = [];
    for (const piece of pieces) {
      const [words, table] = typeof piece === 'string' ? [piece, undefined] : [piece[0], 't'];
      if (text) text += ' ';
      places.push({ start: text.length, end: text.length + words.length, table });
      text += words;
    }
    return (...pages: string[][]) => readSplitRows(pages, [], text, places);
  };
  const same = laid('Head', ['a1 same same same a4'], ['b1 same b3 b4'], 'After.');
  // The third "same" of the second page is the second cell's, though the first cell could take it.
  assert.equal(
    same(['Head', 'a1', 'b1'], ['same', 'same', 'same', 'b3'], ['same', 'a4', 'b4', 'After.']),
    1,
  );
  assert.equal(same(['Head', 'a1', 'b1'], ['same', 'same', 'same', 'b3'], ['same a4 b4', 'After.']), 1);
  // A line that could go on with its cell begins the next one instead.
  const begins = laid('Head', ['a1 same a3'], ['same b2'], 'After.');
  assert.equal(begins(['Head', 'a1', 'same'], ['same', 'a3', 'b2', 'After.']), 1);
  // Reading a line another way never lets a word go missing or change places.
  assert.equal(
    same(['Head', 'a1', 'b1'], ['same', 'same', 'b3'], ['same', 'a4', 'b4', 'After.']),
    undefined,
  );
  assert.equal(
    same(['Head', 'a1', 'b1'], ['same', 'same', 'same', 'b3'], ['a4', 'same', 'b4', 'After.']),
    undefined,
  );
  // Many cells of the same lines end in an answer, and soon: the ways tried are counted.
  const many = Array.from({ length: 14 }, (): [string] => [Array(12).fill('same').join(' ')]);
  const flood = laid('Head', ...many, 'After.');
  const page = () => Array<string>(40).fill('same');
  const started = Date.now();
  assert.equal(flood(['Head', ...page()], page(), page(), [...page(), 'Never.']), undefined);
  assert.ok(Date.now() - started < 5000, 'the search is bounded');
  // Text that does not add up from its cells gives no regions to read by.
  assert.equal(cellRegions(doc, false, expected + ' more'), undefined);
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
test('the page reader names a printed marker as the identifier canonicalSection makes', async () => {
  // The page reader cannot import: it repeats the rule, and the two must agree on every marker
  // it compares (section numbers and chapter designations, as printed).
  const { canonicalSection } = await import('../src/shared/section');
  const reader = await readFile(path.resolve('src/extract/page.ts'), 'utf8');
  const body = /const unitKey = \(marker: string\) =>([\s\S]*?);\n/.exec(reader)?.[1];
  assert.ok(body, 'the reader names markers with unitKey');
  const unitKey = new Function('marker', 'return (' + body + ');') as (marker: string) => string;
  for (const marker of [
    '903.2',
    '903.2*',
    '695.4(B)',
    'R301.2',
    'AJ102.1',
    'A',
    '8b',
    'IV',
    'SPS 381',
    'SPS 381.01',
    'SPS 382.30(11)',
    'SPS 382 Appendix',
    'SPS 382 APPENDIX',
  ])
    assert.equal(unitKey(marker), canonicalSection(marker.replace(/\*$/, '')).toUpperCase(), marker);
});
