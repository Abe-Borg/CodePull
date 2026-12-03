// What the page prints is what the documents print. Each check reads an invented fixture page
// through the real driver and site module, writes the verified PDF and Word documents, and reads
// both back: the PDF with pdf.js (fonts, sizes and positions), the Word file as its XML.
// Run after compiling: node test/run-electron.cjs test/fidelity.electron.cjs
const { app, BrowserWindow, nativeImage, session, webContents } = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const crypto = require('node:crypto');
const JSZip = require('jszip');
const { DOMParser } = require('@xmldom/xmldom');
const { ElectronViewDriver, pacedDriver } = require('../dist/browser/driver.js');
const { Pacing } = require('../dist/browser/pacing.js');
const { getSiteAdapter } = require('../dist/sites/registry.js');
const { writeVerifiedArtifacts, treeToHtml, printPage, verifyPdf } = require('../dist/document');
const { BlockedError, PageTimeout, PICTURE_LIMIT } = require('../dist/sites/adapter.js');
const { Store } = require('../dist/db/store');
const { Library } = require('../dist/main/library');
const { reservedChapter } = require('../dist/pull/pull-service');
const site = require('./fixtures/site.cjs');

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'codepull-fidelity-'));
app.setPath('userData', path.join(work, 'profile'));
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});

const adapter = getSiteAdapter('upcodes');
const M = { jurisdiction: 'nevada', codeId: 'example-mechanical-code-2024', edition: '2024' };
const checks = [];
/** A named check. The name says what it proves. */
const check = (name, fn) => checks.push({ name, fn });

// ───────── Reading the documents back ─────────

let pdfjs;
/** Every text item of a PDF with its font, size and position (y from the top of the page). */
async function readPdf(source) {
  pdfjs ??= await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({
    data: new Uint8Array(Buffer.isBuffer(source) ? source : fs.readFileSync(source)),
    verbosity: 0,
    fontExtraProperties: true,
  });
  const doc = await task.promise;
  const pages = [];
  try {
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const viewport = page.getViewport({ scale: 1 });
      const ops = await page.getOperatorList();
      const content = await page.getTextContent();
      const items = content.items
        .filter((item) => 'str' in item && item.str)
        .map((item) => {
          let font = '';
          try {
            font = page.commonObjs.get(item.fontName).name ?? '';
          } catch {
            // A font pdf.js could not describe.
          }
          return {
            s: item.str,
            x: item.transform[4],
            w: item.width,
            y: viewport.height - item.transform[5],
            size: Math.hypot(item.transform[0], item.transform[1]),
            font,
            italic: /Italic|Oblique/.test(font),
            bold: /Bold/.test(font),
          };
        });
      // Each picture's printed size: the transform in force when it is painted, in points.
      const pictures = [];
      let matrix = [1, 0, 0, 1, 0, 0];
      const saved = [];
      ops.fnArray.forEach((fn, i) => {
        if (fn === pdfjs.OPS.save) saved.push(matrix);
        else if (fn === pdfjs.OPS.restore) matrix = saved.pop() ?? [1, 0, 0, 1, 0, 0];
        else if (fn === pdfjs.OPS.transform) {
          const [a, b, c, d, e, f] = ops.argsArray[i];
          const [A, B, C, D, E, F] = matrix;
          matrix = [
            a * A + b * C,
            a * B + b * D,
            c * A + d * C,
            c * B + d * D,
            e * A + f * C + E,
            e * B + f * D + F,
          ];
        } else if (fn === pdfjs.OPS.paintImageXObject || fn === pdfjs.OPS.paintInlineImageXObject)
          pictures.push({
            width: Math.hypot(matrix[0], matrix[1]),
            height: Math.hypot(matrix[2], matrix[3]),
          });
      });
      pages.push({
        width: viewport.width,
        height: viewport.height,
        items,
        images: pictures.length,
        pictures,
      });
    }
  } finally {
    await task.destroy();
  }
  return pages;
}
/** The page's body text items, without the page number in the bottom margin. */
const body = (page) => page.items.filter((i) => i.y < page.height - 61 && i.s.trim());
/** The page's body lines, top to bottom; the items of one line in reading order. */
function pageLines(page) {
  const rows = [];
  for (const item of body(page)) {
    const row = rows.find((r) => Math.abs(r.y - item.y) < 3);
    if (row) row.items.push(item);
    else rows.push({ y: item.y, items: [item] });
  }
  return rows
    .sort((a, b) => a.y - b.y)
    .map((r) =>
      r.items
        .sort((a, b) => a.x - b.x)
        // Items set apart on the line, such as a list marker and its text, read with a space.
        .map((i, n, all) => (n && i.x > all[n - 1].x + all[n - 1].w + 1.5 ? ' ' : '') + i.s)
        .join('')
        .replace(/\s+/g, ' ')
        .trim(),
    );
}
const allText = (pages) => pages.flatMap((p) => p.items.map((i) => i.s)).join('');
/**
 * Runs of consecutive items that satisfy `test`, joined into their text. A run that wraps onto
 * the next line is joined with a space, as it reads.
 */
function runsWhere(items, test) {
  const runs = [];
  let open = false,
    previous;
  for (const item of items) {
    if (test(item)) {
      const wrapped = previous && Math.abs(item.y - previous.y) > previous.size * 0.8;
      if (open) runs[runs.length - 1] += (wrapped && !/\s$/.test(previous.s) ? ' ' : '') + item.s;
      else runs.push(item.s);
      open = true;
    } else if (item.s.trim()) open = false;
    previous = item;
  }
  return runs.map((r) => r.trim()).filter(Boolean);
}

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
/** Word paragraphs as runs with their formatting, in document order. */
async function readDocx(file) {
  const zip = await JSZip.loadAsync(fs.readFileSync(file));
  const xml = await zip.file('word/document.xml').async('string');
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const on = (props, name) => {
    const el = props && props.getElementsByTagNameNS(W, name)[0];
    return !!el && el.getAttributeNS(W, 'val') !== 'false' && el.getAttributeNS(W, 'val') !== '0';
  };
  const paragraphs = Array.from(doc.getElementsByTagNameNS(W, 'p')).map((p) =>
    Array.from(p.getElementsByTagNameNS(W, 'r')).map((r) => {
      const props = r.getElementsByTagNameNS(W, 'rPr')[0];
      const align = props?.getElementsByTagNameNS(W, 'vertAlign')[0]?.getAttributeNS(W, 'val');
      return {
        text: Array.from(r.getElementsByTagNameNS(W, 't'))
          .map((t) => t.textContent)
          .join(''),
        i: on(props, 'i'),
        b: on(props, 'b'),
        sup: align === 'superscript',
        sub: align === 'subscript',
      };
    }),
  );
  return { zip, xml, paragraphs, runs: paragraphs.flat() };
}

// ───────── Pulling a fixture section ─────────

let ctx;
/** The driver and pacing under `ctx`, for a check that needs its own paced driver. */
let views, pacer;
/** The synthetic site, for a check that looks at what it was asked and when. */
let pages;
async function pull(chapter, section, extra = {}, context = ctx) {
  const chapterUrl = site.origin + chapter;
  const opened = await adapter.openSection(
    context,
    { url: chapterUrl + '#' + section, chapterUrl, confidence: 'exact_pattern' },
    { reuseLoadedChapter: true, wholeChapter: extra.scope?.kind === 'chapter' },
  );
  const target = {
    ...M,
    section,
    scope: { kind: 'section' },
    textBasis: 'jurisdiction_adopted',
    ...extra,
  };
  const capture = await adapter.extractSection(context, opened, target);
  const capturedAt = Date.now();
  const result = await writeVerifiedArtifacts({
    ...capture,
    review: capture.review && {
      flagged: capture.review.flagged,
      kept: Object.keys(capture.review.crops).length,
    },
    identity: target,
    accountLabel: 'Fixture account',
    appVersion: 'test',
    outputDir: path.join(work, 'out', section.replace(/\W+/g, '_') + '-' + Date.now()),
  });
  return {
    capture,
    capturedAt,
    tree: capture.tree,
    result,
    pdf: await readPdf(result.pdfPath),
    docx: await readDocx(result.docxPath),
  };
}
const textOf = (block) => block.text ?? '';
const spanTexts = (block, mark) =>
  block.spans.filter((s) => s.marks.includes(mark)).map((s) => block.text.slice(s.start, s.end));
const blockWith = (tree, words) =>
  tree.blocks.find((b) => 'text' in b && textOf(b).includes(words)) ??
  assert.fail('No block contains “' + words + '”.');

// ───────── 1. The formatting checklist ─────────

check(
  'formatting: a defined term stays one italic run over the whole phrase and its plural',
  async () => {
    const { tree, pdf, docx } = await pull(site.mech2, '201.1');
    const p = blockWith(tree, 'public way');
    assert.deepEqual(spanTexts(p, 'i'), ['public way', 'public ways', 'sample landing']);
    // The definition link is its own run and does not split the italic phrase.
    assert.deepEqual(spanTexts(p, 'xref_section'), ['public way']);
    assert.deepEqual(
      runsWhere(body(pdf[0]), (i) => i.italic),
      ['public way', 'public ways', 'sample landing'],
    );
    assert.deepEqual(
      docx.runs.filter((r) => r.i).map((r) => r.text),
      ['public way', 'public ways', 'sample landing'],
      'one italic Word run per phrase',
    );
  },
);

check(
  'formatting: a mixed fraction keeps its superscript and subscript; a printed ½ stays ½',
  async () => {
    const { tree, pdf, docx } = await pull(site.mech2, '201.2');
    const p = blockWith(tree, 'sample units');
    assert.match(p.text, /gap of 11\/2 sample units, or ½ unit/, 'the characters stay as printed');
    assert.match(p.text, /and 33\/4 units/);
    assert.deepEqual(spanTexts(p, 'sup'), ['1', '3']);
    assert.deepEqual(spanTexts(p, 'sub'), ['2', '4']);
    const items = body(pdf[0]);
    const baseline = items.find((i) => i.s.includes('Keep a gap'));
    for (const [digit, kind] of [
      ['1', 'sup'],
      ['3', 'sup'],
      ['2', 'sub'],
      ['4', 'sub'],
    ]) {
      const item = items.find(
        (i) => i.s === digit && Math.abs(i.y - baseline.y) > 1 && Math.abs(i.y - baseline.y) < 8,
      );
      assert.ok(item, 'the ' + kind + ' ' + digit + ' is set off the baseline in the PDF');
      assert.ok(item.size < baseline.size, 'and smaller');
      assert.equal(kind === 'sup' ? item.y < baseline.y : item.y > baseline.y, true, kind + ' ' + digit);
    }
    assert.ok(allText(pdf).includes('½'));
    const runs = docx.runs;
    assert.deepEqual(
      runs
        .filter((r) => r.sup && /^\d$/.test(r.text))
        .map((r) => r.text)
        .slice(0, 2),
      ['1', '3'],
    );
    assert.deepEqual(
      runs.filter((r) => r.sub).map((r) => r.text),
      ['2', '4'],
    );
    assert.ok(runs.some((r) => r.text.includes('½')));
  },
);

check(
  'formatting: m², m³, ft³ and cm² keep their superscripts, as markup or as characters, in text and tables',
  async () => {
    const { tree, pdf, docx } = await pull(site.mech2, '201.2');
    const p = blockWith(tree, 'Rooms of');
    assert.equal(p.text, 'Rooms of 2 m2 and 4 m³ hold ducts of 6 ft3 and grilles of 8 cm².');
    assert.deepEqual(spanTexts(p, 'sup'), ['2', '3']);
    const table = tree.blocks.find((b) => b.type === 'table');
    const cell = (row, col) => row[col];
    const head = cell(table.header[0], 1);
    assert.equal(head.text, 'Area (m2)');
    assert.deepEqual(
      head.spans.filter((s) => s.marks.includes('sup')).map((s) => head.text.slice(s.start, s.end)),
      ['2'],
      'a superscript inside a header cell is kept',
    );
    const ft = cell(table.rows[1], 1);
    assert.equal(ft.text, '9 ft3');
    assert.deepEqual(
      ft.spans.filter((s) => s.marks.includes('sup')).map((s) => ft.text.slice(s.start, s.end)),
      ['3'],
    );
    assert.equal(cell(table.rows[0], 1).text, '12 m²');
    const text = allText(pdf);
    for (const unit of ['m³', 'cm²', '12 m²'])
      assert.ok(text.includes(unit), unit + ' prints as printed');
    const items = body(pdf[0]);
    const rooms = items.find((i) => i.s.includes('Rooms of'));
    const raised = items.filter((i) => /^[23]$/.test(i.s) && rooms.y - i.y > 1 && rooms.y - i.y < 8);
    assert.equal(raised.length, 2, 'both marked-up exponents are raised in the PDF');
    const supText = docx.runs.filter((r) => r.sup).map((r) => r.text);
    assert.ok(supText.filter((t) => t === '2').length >= 2, 'm2 in text and in the header cell');
    assert.ok(supText.filter((t) => t === '3').length >= 2, 'ft3 in text and in the table');
    assert.ok(docx.runs.some((r) => r.text.includes('m³')));
  },
);

check(
  "formatting: a line with a fraction or a unit keeps the paragraph's even line spacing",
  async () => {
    const words =
      'Placeholder words fill this sample line so that it wraps across the column width here. ';
    const text =
      words + words + 'A gap of 11/2 units beside 2 m2 of sample area. ' + words + words + words;
    const f = text.indexOf('11/2'),
      m = text.indexOf(' m2') + 2;
    const tree = {
      schemaVersion: 1,
      meta: longMeta(),
      blocks: [
        heading401(),
        {
          id: id('p'),
          depth: 0,
          type: 'paragraph',
          variant: 'body',
          text,
          spans: [
            { start: f + 1, end: f + 2, marks: ['sup'] },
            { start: f + 3, end: f + 4, marks: ['sub'] },
            { start: m, end: m + 1, marks: ['sup'] },
          ],
        },
      ],
    };
    const [page] = await readPdf(
      await printPage(treeToHtml(tree), fs.mkdtempSync(path.join(work, 'lines-'))),
    );
    // Baselines of the paragraph's lines: items at full size, from its first line down.
    const top = body(page).find((i) => i.s.startsWith('Placeholder')).y - 1;
    const baselines = [
      ...new Set(
        body(page)
          .filter((i) => i.size > 9 && i.y >= top)
          .map((i) => i.y.toFixed(1)),
      ),
    ]
      .map(Number)
      .sort((a, b) => a - b);
    const gaps = baselines.slice(1).map((y, i) => y - baselines[i]);
    assert.ok(gaps.length >= 4, 'the paragraph wraps: ' + gaps.length);
    // Chromium snaps lines to whole pixels (0.75 pt); anything more is a line pushed apart.
    assert.ok(
      Math.max(...gaps) - Math.min(...gaps) <= 1,
      'line gaps ' + gaps.map((g) => g.toFixed(2)).join(', '),
    );
  },
);

check(
  'formatting: ® and ™ print as the page shows them, small and raised, upright inside italics',
  async () => {
    const { tree, pdf, docx } = await pull(site.mech2, '201.3');
    const p = blockWith(tree, 'Sample Standard');
    assert.deepEqual(spanTexts(p, 'sup'), ['®', '™', '®']);
    const amended = p.spans.find((s) => s.marks.includes('sup') && s.start > p.text.indexOf('Amended'));
    assert.ok(!amended.marks.includes('i'), 'the page sets the amended ® upright');
    const items = body(pdf[0]);
    const marks = items.filter((i) => i.s === '®' || i.s === '™');
    assert.equal(marks.length, 3);
    for (const m of marks) {
      // The word the mark follows, set on the line's baseline.
      const before = items[items.indexOf(m) - 1];
      assert.ok(m.size < before.size, m.s + ' is smaller than the text');
      assert.ok(m.y < before.y - 1, m.s + ' is raised above the baseline');
    }
    assert.equal(marks[2].italic, false, 'the amended ® is upright in the PDF');
    assert.equal(
      runsWhere(items, (i) => i.italic).some((r) => r.includes('Amended devices bear the Sample Mark')),
      true,
    );
    const wordMarks = docx.runs.filter((r) => /[®™]/.test(r.text));
    assert.deepEqual(
      wordMarks.map((r) => [r.text, r.sup, r.i]),
      [
        ['®', true, false],
        ['™', true, false],
        ['®', true, false],
      ],
    );
  },
);

check(
  'formatting: italic amendments, agency tags, italic titles and amended markers print as on the page',
  async () => {
    const { tree, pdf, docx } = await pull(site.mech2, '201.4');
    const p = blockWith(tree, 'Amended sample text');
    // Both agency tags are recorded; only the italic run is amendment text.
    assert.deepEqual(spanTexts(p, 'amend_tag'), ['[SFM]', '[BSC]']);
    assert.deepEqual(spanTexts(p, 'i'), ['[SFM] Amended sample text is printed in italics.']);
    assert.deepEqual(spanTexts(p, 'amend'), ['[SFM] Amended sample text is printed in italics.']);
    const heading = tree.blocks.find((b) => b.type === 'heading' && b.marker === '(A)');
    assert.deepEqual(heading.markerMarks, ['i', 'b'], 'the amended heading marker is italic');
    const titled = tree.blocks.filter((b) => b.type === 'paragraph' && b.variant === 'titled');
    assert.deepEqual(
      titled.map((b) => [b.marker, b.title, b.titleTerminator, !!b.titleTerminatorItalic]),
      [
        ['(a)', 'General', '.', true],
        ['(b)', 'Feeder Samples', '.', false],
      ],
    );
    const items = tree.blocks.filter((b) => b.type === 'list_item');
    assert.deepEqual(
      items.map((b) => [b.marker, b.markerMarks]),
      [
        ['(1)', ['i']],
        ['(2)', ['i']],
        ['3.', ['i']],
      ],
      'CSS-counter markers and a printed number keep the italics of the amended items',
    );
    const all = pdf.flatMap(body);
    const pdfItalic = runsWhere(all, (i) => i.italic);
    assert.ok(pdfItalic.includes('[SFM] Amended sample text is printed in italics.'));
    assert.ok(!pdfItalic.some((r) => r.includes('[BSC]')), 'the tag after it is upright');
    assert.ok(all.find((i) => i.s.startsWith('(A)'))?.italic, '(A) prints italic');
    assert.ok(pdfItalic.includes('General.'), 'the period sits inside the italic title');
    assert.ok(pdfItalic.includes('Feeder Samples'));
    assert.ok(!pdfItalic.some((r) => r.startsWith('Feeder Samples.')));
    for (const marker of ['(1)', '(2)', '3.'])
      assert.ok(all.find((i) => i.s.trim() === marker)?.italic, marker + ' prints italic');
    const word = docx.runs;
    assert.ok(word.find((r) => r.text === '(A)').i);
    assert.ok(word.find((r) => r.text === 'General.').i);
    assert.ok(word.find((r) => r.text === 'Feeder Samples').i);
    assert.ok(!word.find((r) => r.text.startsWith('. ')).i);
    for (const marker of ['(1)', '(2)', '3.']) assert.ok(word.find((r) => r.text === marker).i, marker);
  },
);

check('formatting: nested list markers drawn by CSS counters print exactly as rendered', async () => {
  const { tree, pdf, docx } = await pull(site.mech2, '201.5');
  const items = tree.blocks.filter((b) => b.type === 'list_item');
  assert.deepEqual(
    items.map((b) => [b.marker, b.text, b.level]),
    [
      ['(1)', 'First sample condition', 1],
      ['a.', 'Lettered sample one', 2],
      ['b.', 'Lettered sample two', 2],
      ['(i)', 'Deep sample one', 3],
      ['(ii)', 'Deep sample two', 3],
      ['(2)', 'Second sample condition', 1],
    ],
  );
  const all = pdf.flatMap(body);
  const x = (marker) => all.find((i) => i.s.trim() === marker)?.x ?? assert.fail(marker + ' in PDF');
  assert.ok(x('(1)') < x('a.') && x('a.') < x('(i)'), 'each level is set further in');
  assert.equal(Math.round(x('(1)')), Math.round(x('(2)')));
  const markers = docx.paragraphs
    .filter((p) => p.some((r) => r.text.includes('sample')))
    .map((p) => p[0].text);
  for (const m of ['(1)', 'a.', 'b.', '(i)', '(ii)', '(2)']) assert.ok(markers.includes(m), m);
});

// ───────── 2. Keep-with-next pagination ─────────

const longMeta = () => ({
  headerLine: 'Example Mechanical Code 2024 · Chapter 4 Long Samples',
  codeTitle: 'Example Mechanical Code 2024',
  jurisdiction: M.jurisdiction,
  codeId: M.codeId,
  edition: M.edition,
  chapterLabel: 'Chapter 4 Long Samples',
  targetCanonical: '401.1',
  scope: { kind: 'section' },
  sourceUrl: site.origin + site.mech4 + '#401.1',
  pulledAt: new Date().toISOString(),
  extractorVersion: 'test',
  heuristicsUsed: [],
});
let serial = 0;
const id = (prefix) => prefix + ++serial;
const heading401 = () => ({
  id: id('h'),
  depth: 0,
  type: 'heading',
  marker: '401.1',
  text: 'Long Samples',
  spans: [],
});
const para = (text) => ({ id: id('p'), depth: 0, type: 'paragraph', variant: 'body', text, spans: [] });
const item = (marker, text, level = 1) => ({
  id: id('l'),
  depth: 1,
  type: 'list_item',
  level,
  marker,
  text,
  spans: [],
});
const sampleTable = (rows) => ({
  id: id('t'),
  depth: 0,
  type: 'table',
  caption: 'Table 401.2 Sample Clearances',
  header: [[{ text: 'Sample item' }, { text: 'Sample clearance' }]],
  rows: Array.from({ length: rows }, (_, i) => [
    { text: 'Sample row ' + (i + 1) },
    { text: (i + 1) * 3 + ' units' },
  ]),
});
/**
 * Print the same tail after 18 to 32 filler lines, so that at some offset its first line falls
 * at the foot of page 1. Returns each document's body lines, page by page.
 */
async function sweep(tail) {
  const dir = fs.mkdtempSync(path.join(work, 'sweep-'));
  const runs = [];
  for (let k = 18; k <= 32; k++) {
    const tree = {
      schemaVersion: 1,
      meta: longMeta(),
      blocks: [
        heading401(),
        ...Array.from({ length: k }, (_, i) => para('Filler sample line number ' + (i + 1) + '.')),
        ...tail(),
      ],
    };
    const pages = await readPdf(await printPage(treeToHtml(tree), dir));
    runs.push({ k, pages: pages.map(pageLines) });
  }
  return runs;
}
/** The last body line of every page that has a page after it. */
const pageEnds = (runs) =>
  runs.flatMap(({ k, pages }) => pages.slice(0, -1).map((lines) => ({ k, last: lines.at(-1) })));

check(
  'pagination: an "Exceptions:" line never ends a page alone; it moves with the exceptions',
  async () => {
    const runs = await sweep(() => [
      { id: id('x'), depth: 1, type: 'note', kind: 'exception', text: 'Exceptions:', spans: [] },
      item('1.', 'The first sample exception applies to placeholder rooms only.'),
      item('2.', 'The second sample exception applies to placeholder closets.'),
    ]);
    for (const { k, last } of pageEnds(runs)) assert.notEqual(last, 'Exceptions:', 'offset ' + k);
    assert.ok(
      runs.some((r) => r.pages[1]?.[0] === 'Exceptions:'),
      'at one offset the label reached the foot of the page and moved to the next with its items',
    );
  },
);

check(
  'pagination: a list number never ends a page apart from its text, nor a lead-in apart from its items',
  async () => {
    const long = 'Long sample condition that wraps across several lines of the document body. ';
    const runs = await sweep(() => [
      item('(1)', 'Short sample condition.'),
      item('(2)', long.repeat(4).trim()),
      item('(3)', 'Lead-in sample condition with lettered items below:'),
      item('a.', 'Lettered sample item one.', 2),
      item('b.', 'Lettered sample item two.', 2),
    ]);
    for (const { k, last } of pageEnds(runs)) {
      assert.ok(!/^(?:\(\d\)|[ab]\.)$/.test(last), 'offset ' + k + ': a marker alone ends the page');
      assert.ok(!/^\(3\) Lead-in/.test(last), 'offset ' + k + ': the lead-in ends the page alone');
    }
    assert.ok(runs.some((r) => /^\([123]\) /.test(r.pages[1]?.[0] ?? '')));
  },
);

// A plain picture of an equation, for the pagination checks. Shapes only.
const equationPicture = nativeImage
  .createFromBitmap(Buffer.alloc(240 * 60 * 4, 0x90), { width: 240, height: 60 })
  .toPNG();
const equationSha = crypto.createHash('sha256').update(equationPicture).digest('hex');
const equationLines = () => [
  para('The sample relation is:'),
  {
    id: id('e'),
    depth: 0,
    type: 'image',
    kind: 'equation',
    sha256: equationSha,
    mime: 'image/png',
    width: 240,
    height: 60,
    pixelWidth: 240,
    pixelHeight: 60,
  },
  para('For SI: 1 sample unit = 25.4 placeholder units.'),
  para('where:'),
  para('S = sample rate, in placeholder units per hour.'),
  para('A = sample area, in placeholder units.'),
];

check(
  'pagination: an equation never ends a page apart from its "For SI:" form and the "where" of its terms',
  async () => {
    const dir = fs.mkdtempSync(path.join(work, 'equation-'));
    const images = { [equationSha]: equationPicture };
    let moved = false;
    for (let k = 18; k <= 32; k++) {
      const tree = {
        schemaVersion: 1,
        meta: longMeta(),
        blocks: [
          heading401(),
          ...Array.from({ length: k }, (_, i) => para('Filler sample line number ' + (i + 1) + '.')),
          ...equationLines(),
        ],
      };
      const pages = await readPdf(await printPage(treeToHtml(tree, { images }), dir));
      const at = pages.findIndex((p) => p.images === 1);
      assert.ok(at >= 0, 'offset ' + k + ': the equation is printed');
      const lines = pageLines(pages[at]);
      const where = 'offset ' + k + ': ' + JSON.stringify(lines.slice(-4));
      assert.ok(lines.includes('For SI: 1 sample unit = 25.4 placeholder units.'), where);
      assert.ok(lines.includes('where:'), where);
      assert.ok(lines.includes('S = sample rate, in placeholder units per hour.'), where);
      if (at > 0) moved = true;
    }
    assert.ok(moved, 'at some offset the equation reached the foot of a page and moved with its lines');
    // Word keeps the same paragraphs with the next one.
    const tree = {
      schemaVersion: 1,
      meta: longMeta(),
      blocks: [heading401(), ...equationLines()],
    };
    const result = await writeVerifiedArtifacts({
      tree,
      images,
      rawLines: [
        '401.1 Long Samples',
        ...tree.blocks.filter((b) => b.type === 'paragraph').map((b) => b.text),
      ],
      accountLabel: 'Fixture account',
      appVersion: 'test',
      boundaryConfirmed: true,
      outputDir: path.join(work, 'out', 'equation-' + Date.now()),
    });
    assert.equal(result.report.checks.V2.ok && result.report.checks.V3.ok, true);
    const docx = await readDocx(result.docxPath);
    const kept = docx.xml
      .match(/<w:p>[\s\S]*?<\/w:p>/g)
      .filter((p) => p.includes('<w:keepNext/>'))
      .map((p) =>
        p.includes('<w:drawing>')
          ? '[equation]'
          : (p.match(/<w:t[^>]*>([^<]*)</g) ?? []).map((t) => t.replace(/<w:t[^>]*>|<$/g, '')).join(''),
      );
    for (const line of [
      'The sample relation is:',
      '[equation]',
      'For SI: 1 sample unit = 25.4 placeholder units.',
      'where:',
    ])
      assert.ok(
        kept.includes(line),
        line + ' keeps with the next paragraph in Word: ' + JSON.stringify(kept),
      );
    assert.ok(!kept.includes('S = sample rate, in placeholder units per hour.'), 'a term does not');
  },
);

check(
  'pagination: a table caption and its header row never end a page without the first data row',
  async () => {
    const runs = await sweep(() => [sampleTable(10)]);
    for (const { k, last } of pageEnds(runs)) {
      assert.notEqual(last, 'Table 401.2 Sample Clearances', 'offset ' + k + ': the caption is alone');
      assert.notEqual(last.replace(/ /g, ''), 'SampleitemSampleclearance', 'offset ' + k);
    }
    assert.ok(runs.some((r) => r.pages[1]?.[0] === 'Table 401.2 Sample Clearances'));
  },
);

check(
  'pagination: a table that spans pages repeats its header rows, and both documents still verify',
  async () => {
    const table = sampleTable(70);
    const tree = { schemaVersion: 1, meta: longMeta(), blocks: [heading401(), table] };
    const rawLines = [
      '401.1 Long Samples',
      table.caption,
      'Sample item Sample clearance',
      ...table.rows.map((r) => r.map((c) => c.text).join(' ')),
    ];
    const result = await writeVerifiedArtifacts({
      tree,
      rawLines,
      accountLabel: 'Fixture account',
      appVersion: 'test',
      boundaryConfirmed: true,
      outputDir: path.join(work, 'out', 'repeat-' + Date.now()),
    });
    assert.equal(result.report.checks.V2.ok, true);
    assert.equal(result.report.checks.V3.ok, true);
    const pages = (await readPdf(result.pdfPath)).map(pageLines);
    assert.ok(pages.length >= 2, 'the table spans pages');
    for (const lines of pages.slice(1))
      assert.equal(lines[0].replace(/ /g, ''), 'SampleitemSampleclearance', 'header row on each page');
    const docx = await readDocx(result.docxPath);
    assert.match(docx.xml, /<w:tblHeader(?: w:val="(?:true|1)")?\/>/, 'Word repeats the header row');
  },
);

// ───────── 7. Tables: whole, readable, never clipped ─────────

/** Word table rows as cells: text, and whether the cell continues a merge from the row above. */
function wordRows(xml, words) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const table = Array.from(doc.getElementsByTagNameNS(W, 'tbl')).find((t) =>
    t.textContent.includes(words),
  );
  return Array.from(table.getElementsByTagNameNS(W, 'tr')).map((tr) =>
    Array.from(tr.getElementsByTagNameNS(W, 'tc')).map((tc) => {
      const merge = tc.getElementsByTagNameNS(W, 'vMerge')[0];
      const span = tc.getElementsByTagNameNS(W, 'gridSpan')[0];
      return {
        text: Array.from(tc.getElementsByTagNameNS(W, 't'))
          .map((t) => t.textContent)
          .join(''),
        merge: merge ? merge.getAttributeNS(W, 'val') || 'continue' : undefined,
        span: span ? Number(span.getAttributeNS(W, 'val')) : 1,
      };
    }),
  );
}

check('tables: row and column spans survive into both documents', async () => {
  const { tree, pdf, docx, result } = await pull(site.mech2, '201.7');
  assert.equal(result.report.checks.V2.ok && result.report.checks.V3.ok, true);
  const table = tree.blocks.find((b) => b.type === 'table');
  assert.deepEqual(
    table.header.map((r) => r.map((c) => [c.text, c.colspan, c.rowspan])),
    [
      [
        ['Sample duct', 1, 2],
        ['Sample size (in.)', 2, 1],
      ],
      [
        ['Width', 1, 1],
        ['Depth', 1, 1],
      ],
    ],
  );
  assert.deepEqual(
    table.rows.map((r) => r.map((c) => [c.text, c.rowspan])),
    [
      [
        ['Supply', 1],
        ['12', 1],
        ['8', 1],
      ],
      [
        ['Return', 2],
        ['14', 1],
        ['10', 1],
      ],
      [
        ['16', 1],
        ['11', 1],
      ],
    ],
  );
  const items = body(pdf[0]);
  const at = (s) => items.find((i) => i.s.trim() === s) ?? assert.fail(s + ' is not in the PDF');
  assert.ok(
    Math.abs(at('Sample duct').y - at('Sample size (in.)').y) < 1,
    'the tall header cell starts on the first header row',
  );
  assert.ok(
    at('Width').y > at('Sample size (in.)').y,
    'the wide header cell sits above the row it spans',
  );
  assert.ok(
    at('Sample size (in.)').x < at('Depth').x && Math.abs(at('Sample size (in.)').x - at('Width').x) < 2,
  );
  assert.ok(
    Math.abs(at('16').x - at('14').x) < 1,
    'under a cell two rows tall, the next row starts in the second column',
  );
  assert.ok(Math.abs(at('11').x - at('10').x) < 1);
  const rows = wordRows(docx.xml, 'Sample duct');
  assert.deepEqual(
    rows.map((r) => r.map((c) => [c.text, c.merge ?? '', c.span])),
    [
      [
        ['Sample duct', 'restart', 1],
        ['Sample size (in.)', '', 2],
      ],
      [
        ['', 'continue', 1],
        ['Width', '', 1],
        ['Depth', '', 1],
      ],
      [
        ['Supply', '', 1],
        ['12', '', 1],
        ['8', '', 1],
      ],
      [
        ['Return', 'restart', 1],
        ['14', '', 1],
        ['10', '', 1],
      ],
      [
        ['', 'continue', 1],
        ['16', '', 1],
        ['11', '', 1],
      ],
    ],
  );
});

check('tables: each cell is set across its column as the page sets it, in both documents', async () => {
  const { tree, pdf, docx, result } = await pull(site.mech2, '201.12');
  assert.equal(result.report.checks.V2.ok && result.report.checks.V3.ok, true);
  const table = tree.blocks.find((b) => b.type === 'table');
  assert.deepEqual(
    [...table.header, ...table.rows].map((r) => r.map((c) => [c.text, c.align ?? 'left'])),
    [
      [
        ['Sample fitting', 'left'],
        ['Sample size', 'center'],
        ['Sample rating', 'right'],
      ],
      [
        ['Sample elbow', 'left'],
        ['8', 'center'],
        ['125', 'right'],
      ],
      [
        ['Sample tee', 'left'],
        ['10', 'center'],
        ['2500', 'right'],
      ],
    ],
    'by style, by the align attribute, by a block inside the cell, and by the browser for a header',
  );
  const items = body(pdf[0]);
  const at = (s) => items.find((i) => i.s.trim() === s) ?? assert.fail(s + ' is not in the PDF');
  const middle = (i) => i.x + i.w / 2;
  const right = (i) => i.x + i.w;
  assert.ok(Math.abs(middle(at('8')) - middle(at('10'))) < 0.6, 'a centred column shares a centre');
  assert.ok(Math.abs(at('8').x - at('10').x) > 1, 'and is not set from the left');
  assert.ok(Math.abs(middle(at('Sample size')) - middle(at('8'))) < 0.6, 'its header too');
  assert.ok(Math.abs(right(at('125')) - right(at('2500'))) < 0.6, 'a right-set column shares an edge');
  assert.ok(Math.abs(right(at('Sample rating')) - right(at('125'))) < 0.6);
  assert.ok(Math.abs(at('Sample elbow').x - at('Sample tee').x) < 0.5, 'the first column from the left');
  const doc = new DOMParser().parseFromString(docx.xml, 'application/xml');
  const jc = Object.fromEntries(
    Array.from(doc.getElementsByTagNameNS(W, 'tc')).map((tc) => [
      Array.from(tc.getElementsByTagNameNS(W, 't'))
        .map((t) => t.textContent)
        .join(''),
      tc.getElementsByTagNameNS(W, 'jc')[0]?.getAttributeNS(W, 'val') ?? 'left',
    ]),
  );
  assert.deepEqual(
    ['Sample fitting', 'Sample size', 'Sample rating', '8', '10', '125', '2500', 'Sample tee'].map(
      (t) => jc[t],
    ),
    ['left', 'center', 'right', 'center', 'center', 'right', 'right', 'left'],
    'Word sets each cell the same way',
  );
});

const tableCells = (page) => page.items.filter((i) => /^Sample(?:Column|Value)\d+$/.test(i.s.trim()));

check(
  'tables: a wide table is scaled to the page width from its measured columns, never clipped',
  async () => {
    const { tree, pdf, docx, result } = await pull(site.mech2, '201.8');
    assert.equal(result.report.checks.V2.ok, true, 'every cell is printed, so the PDF text verifies');
    const table = tree.blocks.find((b) => b.type === 'table');
    const fit = result.report.layout.tables[table.id];
    assert.equal(fit.landscape, false, JSON.stringify(fit));
    assert.ok(fit.scale >= 0.7 && fit.scale < 1, 'scaled, but not below the floor: ' + fit.scale);
    const page = pdf.find((p) => p.items.some((i) => i.s.includes('SampleColumn01')));
    assert.equal(page.width, 612, 'a portrait page');
    const cells = tableCells(page);
    assert.equal(cells.length, table.header[0].length * (1 + table.rows.length), 'every cell whole');
    for (const c of cells) {
      assert.ok(c.x >= 71 && c.x + c.w <= page.width - 72 + 1, c.s + ' lies inside the margins');
      assert.ok(Math.abs(c.size - 10 * fit.scale) < 0.3, c.s + ' is set at the measured scale');
    }
    assert.ok(
      docx.xml.includes('<w:sz w:val="' + Math.round(20 * fit.scale) + '"/>'),
      'Word uses the same scale',
    );
  },
);

check(
  'tables: a table too wide to read at the floor is set on a landscape page in both documents',
  async () => {
    const { tree, pdf, docx, result } = await pull(site.mech2, '201.9');
    assert.equal(result.report.checks.V2.ok, true);
    const table = tree.blocks.find((b) => b.type === 'table');
    assert.equal(result.report.layout.tables[table.id].landscape, true);
    const page = pdf.find((p) => p.items.some((i) => i.s.includes('SampleColumn01')));
    assert.deepEqual([page.width, page.height], [792, 612], 'a landscape page');
    const cells = tableCells(page);
    assert.equal(cells.length, table.header[0].length * (1 + table.rows.length));
    for (const c of cells)
      assert.ok(c.x >= 71 && c.x + c.w <= page.width - 72 + 1, c.s + ' inside the margins');
    assert.equal(pdf[0].width, 612, 'the heading stays on a portrait page');
    assert.equal(pdf.at(-1).width, 612, 'the text after the table returns to portrait');
    const landscapeAt = docx.xml.indexOf('w:orient="landscape"');
    assert.ok(
      landscapeAt > docx.xml.indexOf('SampleValue048'),
      'the table closes a landscape section in Word',
    );
    assert.ok(docx.xml.lastIndexOf('<w:sectPr') > landscapeAt, 'and a portrait section follows');
  },
);

// ───────── 3. Figures, equations and diagrams as images ─────────

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

check(
  'figures: a diagram, a drawing and an equation are kept as the pictures the page drew, at their printed size',
  async () => {
    const { capture, tree, pdf, docx, result } = await pull(site.mech2, '201.10');
    const images = tree.blocks.filter((b) => b.type === 'image');
    assert.deepEqual(
      images.map((b) => [b.kind, Math.round(b.width), Math.round(b.height)]),
      [
        ['figure', 320, 140],
        ['equation', images[1].width && Math.round(images[1].width), Math.round(images[1].height)],
        ['figure', 240, 90],
      ],
    );
    assert.ok(images[1].width > 40 && images[1].height > 30, 'the equation is drawn, not an icon');
    for (const b of images) {
      const png = capture.images[b.sha256];
      assert.ok(png, 'the picture is kept beside the tree');
      assert.equal(sha256(png), b.sha256, 'and named by its checksum');
      assert.equal(png.readUInt32BE(16), b.pixelWidth, 'the PNG is the size recorded');
      const file = path.join(path.dirname(result.pdfPath), 'images', b.sha256 + '.png');
      assert.equal(sha256(fs.readFileSync(file)), b.sha256, 'written next to the documents');
    }
    // Nothing in a picture becomes text: no label is retyped, read or recognised.
    for (const words of ['Sample supply duct', 'Airflow'])
      assert.ok(
        !capture.rawLines.some((l) => l.includes(words)) && !allText(pdf).includes(words),
        words,
      );
    assert.deepEqual(
      tree.blocks.filter((b) => b.type === 'gap').map((b) => b.reason),
      ['figure_not_captured'],
      'the blank picture holds nothing to keep and stays a recorded gap',
    );
    assert.match(tree.blocks.find((b) => b.type === 'gap').detail, /could not be kept as an image/);
    assert.equal(result.report.checks.V2.ok && result.report.checks.V3.ok, true);
    assert.equal(result.report.stats.images, 3);
    const printed = pdf.flatMap((p) => p.pictures);
    assert.equal(printed.length, 3, 'the PDF paints each picture once');
    for (const [i, b] of images.entries()) {
      assert.ok(Math.abs(printed[i].width - b.width * 0.75) < 1.5, 'printed at the page size (width) ');
      assert.ok(
        Math.abs(printed[i].height - b.height * 0.75) < 1.5,
        'printed at the page size (height)',
      );
    }
    assert.equal((docx.xml.match(/<w:drawing>/g) ?? []).length, 3, 'Word places each picture once');
    assert.ok(docx.xml.includes('cx="' + 320 * 9525 + '"'), 'Word sets the figure at its page width');
    assert.equal(Object.keys(docx.zip.files).filter((n) => n.startsWith('word/media/')).length, 3);
  },
);

/** Whether a picture holds the overlay bars' magenta anywhere. */
function magenta(png) {
  const bitmap = nativeImage.createFromBuffer(png).toBitmap();
  for (let i = 0; i + 3 < bitmap.length; i += 4)
    if (bitmap[i] > 200 && bitmap[i + 1] < 60 && bitmap[i + 2] > 200) return true;
  return false;
}

check(
  'figures: a figure with a bar fixed to the window over it is captured clear of the bar, never with it',
  async () => {
    const { capture, tree } = await pull(site.mech10, '1001.1');
    const image = tree.blocks.find((b) => b.type === 'image');
    assert.ok(image, 'the figure is kept as a picture');
    assert.equal(magenta(capture.images[image.sha256]), false, 'nothing of the bar is in it');
  },
);

check(
  'figures: a figure that something else is always drawn over stays a gap that says why',
  async () => {
    const { tree } = await pull(site.mech11, '1101.1');
    assert.ok(!tree.blocks.some((b) => b.type === 'image'), 'no picture with the bars in it');
    const gap = tree.blocks.find((b) => b.type === 'gap' && b.reason === 'figure_not_captured');
    assert.match(gap.detail, /something else on the page was drawn over it/);
  },
);

check(
  'figures: when the account window draws nothing, every figure stays a recorded gap, as before',
  async () => {
    const hidden = { ...ctx, driver: { ...ctx.driver, captureElements: async () => new Map() } };
    const { capture, tree, result } = await pull(site.mech2, '201.10', {}, hidden);
    assert.equal(tree.blocks.filter((b) => b.type === 'image').length, 0);
    assert.equal(capture.images, undefined);
    assert.deepEqual(
      tree.blocks.filter((b) => b.type === 'gap').map((b) => b.reason),
      ['figure_not_captured', 'figure_not_captured', 'figure_not_captured', 'figure_not_captured'],
    );
    assert.equal(result.report.checks.V2.ok && result.report.checks.V3.ok, true);
  },
);

check(
  'figures: an image block without its picture fails verification instead of being dropped',
  async () => {
    const { capture, tree } = await pull(site.mech2, '201.10');
    const first = tree.blocks.find((b) => b.type === 'image');
    const images = { ...capture.images };
    delete images[first.sha256];
    await assert.rejects(
      writeVerifiedArtifacts({
        ...capture,
        images,
        identity: { ...M, section: '201.10' },
        accountLabel: 'Fixture account',
        appVersion: 'test',
        outputDir: path.join(work, 'out', 'missing-' + Date.now()),
      }),
      (error) =>
        error.report?.checks.V7.ok === false &&
        error.report.checks.V7.details.missingImages[0] === first.id,
    );
  },
);

check(
  'figures: the library keeps the pictures, lists their checksums in .pull.json and renders them again',
  async () => {
    const { capture, tree } = await pull(site.mech2, '201.10');
    const store = new Store(
      path.join(work, 'figures.db'),
      path.join(__dirname, '..', 'src', 'db', 'migrations'),
    );
    const library = new Library(store, path.join(work, 'library'), 'test');
    const target = { ...M, section: '201.10', scope: 'section', textBasis: 'jurisdiction_adopted' };
    const id = library.commit(await library.stage(capture, target, null, 'Fixture account', false));
    const shas = tree.blocks.filter((b) => b.type === 'image').map((b) => b.sha256);
    assert.deepEqual(
      library.sidecar(id).images.map((i) => i.sha256),
      shas,
    );
    assert.equal(
      (library.detail(id).html.match(/<img alt="" src="data:image\/png;base64,/g) ?? []).length,
      3,
      'the viewer shows them',
    );
    await library.rerender(id);
    assert.equal(library.sidecar(id).images.length, 3, 'rendered again from the saved pictures');
    assert.match(library.sidecar(id).sha256.pdf, /^[0-9a-f]{64}$/);
    store.close?.();
  },
);

// ───────── 4. Whole chapters and whole codes ─────────

const headings = (tree) => tree.blocks.filter((b) => b.type === 'heading').map((b) => b.marker);

check('harvest: a whole chapter is read as one unit, every section in order, and verifies', async () => {
  const { tree, result, capture } = await pull(site.mech1, '1', { scope: { kind: 'chapter' } });
  assert.equal(tree.meta.scope.kind, 'chapter');
  assert.deepEqual(headings(tree), ['Chapter 1', '101.1', '101.2']);
  assert.equal(result.report.checks.V2.ok && result.report.checks.V3.ok, true);
  assert.equal(reservedChapter(tree), false);
  // The page was scrolled to its end and loaded nothing more: its end is the end of the chapter.
  assert.equal(capture.boundaryConfirmed, true);
  assert.ok(!tree.blocks.some((b) => b.type === 'gap'), 'no gap closes the chapter');
  assert.ok(!result.report.warnings.some((w) => w.code === 'boundary_unconfirmed'));
});

// ───────── 4a. Pages that load as they are read ─────────

/** A context that records what the site module logs, and starts from a freshly loaded page. */
function fresh() {
  ctx.driver.invalidate(ctx.accountId);
  const events = [];
  return { events, context: { ...ctx, log: (event, data) => events.push([event, data]) } };
}
const scrolled = (events) => events.filter(([e]) => e === 'page.scrolled').map(([, d]) => d);

check(
  'whole page: a chapter that loads its sections as it is scrolled is read whole, and its end is the end of the page',
  async () => {
    const { events, context } = fresh();
    const { tree, result, capture } = await pull(
      site.mech7,
      '7',
      { scope: { kind: 'chapter' } },
      context,
    );
    assert.deepEqual(headings(tree), [
      'Chapter 7',
      ...Array.from({ length: 12 }, (_, i) => '701.' + (i + 1)),
    ]);
    const [scroll] = scrolled(events);
    assert.equal(scroll.complete && scroll.grew, true, 'the page loaded more while it was scrolled');
    assert.equal(capture.boundaryConfirmed, true);
    assert.ok(!tree.blocks.some((b) => b.type === 'gap'), 'nothing is missing, and no gap closes it');
    assert.equal(tree.blocks.filter((b) => b.type === 'image').length, 1, 'its picture is kept');
    assert.equal(result.report.checks.V2.ok && result.report.checks.V3.ok, true);
  },
);

check(
  'whole page: a section further down a page that is still loading is found after one scroll through it',
  async () => {
    const { events, context } = fresh();
    const { tree, capture } = await pull(site.mech7, '701.11', {}, context);
    assert.deepEqual(headings(tree), ['701.11']);
    assert.equal(capture.boundaryConfirmed, true, 'its end is the next heading, 701.12');
    assert.deepEqual(
      scrolled(events).map((d) => [d.scope, d.complete]),
      [['section', true]],
    );
    // The page is now whole: another section of it is read without scrolling again.
    const again = [];
    const next = await pull(site.mech7, '701.12', {}, { ...ctx, log: (e, d) => again.push([e, d]) });
    assert.deepEqual(headings(next.tree), ['701.12']);
    assert.deepEqual(scrolled(again), [], 'no second scroll through the same page');
  },
);

check(
  'whole page: a picture that loads only when it comes into view is kept, never set aside as an icon',
  async () => {
    // The app keeps an account window hidden between pulls. Here it may still show from an
    // earlier capture, and a showing window would have loaded the picture already.
    for (const w of BrowserWindow.getAllWindows()) if (w.getTitle().startsWith('CodePull · ')) w.hide();
    const { events, context } = fresh();
    const { tree, pdf, docx } = await pull(site.mech7, '701.2', {}, context);
    // In a hidden window the picture has not loaded and has no size: it is not taken for an icon.
    assert.deepEqual(
      scrolled(events).map((d) => d.scope),
      ['section'],
    );
    const images = tree.blocks.filter((b) => b.type === 'image');
    assert.equal(images.length, 1, 'the picture is kept');
    assert.deepEqual([Math.round(images[0].width), Math.round(images[0].height)], [260, 120]);
    assert.ok(!tree.blocks.some((b) => b.type === 'gap'));
    assert.equal(
      pdf.reduce((n, p) => n + p.images, 0),
      1,
    );
    assert.equal((docx.xml.match(/<w:drawing>/g) ?? []).length, 1);
  },
);

check(
  'whole page: a pause, a site-wide stop or the user taking the window ends a scroll through the page at once',
  async () => {
    for (const w of BrowserWindow.getAllWindows()) if (w.getTitle().startsWith('CodePull · ')) w.hide();
    // A pause arrives after a few steps: the scroll stops there with the pause's reason.
    ctx.driver.invalidate(ctx.accountId);
    let asked = 0;
    const paused = pacedDriver(
      views,
      pacer,
      () => 'Fixture',
      () => (++asked > 4 ? 'Paused by the user.' : undefined),
    );
    const chapter = site.origin + site.mech7;
    const opened = await paused.open(ctx.accountId, chapter);
    assert.equal(opened.status, 200);
    await assert.rejects(
      paused.loadWholePage(ctx.accountId, { budgetMs: 60_000 }),
      (error) => error.name === 'Halted' && /Paused by the user/.test(error.message),
    );
    assert.equal(paused.pageComplete(ctx.accountId), false, 'a page stopped part-way is not whole');
    // The user takes the window: the pull's signal is aborted, and scrolling ends there.
    const taken = new AbortController();
    setTimeout(() => taken.abort(), 300);
    await assert.rejects(
      ctx.driver.loadWholePage(ctx.accountId, { budgetMs: 60_000, signal: taken.signal }),
      /Cancelled/,
    );
    assert.equal(ctx.driver.pageComplete(ctx.accountId), false);
  },
);

check(
  'account window: one the user minimized stays down at a watch, comes up without the focus only to scroll, and goes back down',
  async () => {
    const id = ctx.accountId;
    const until = async (ok) => {
      for (let i = 0; i < 40 && !ok(); i++) await new Promise((resolve) => setTimeout(resolve, 50));
      return ok();
    };
    // A watch window: app code has it, shown without the focus, loading nothing.
    views.on({ controlled: () => true });
    await views.show(id, 'Fixture', undefined, false, false);
    const host = BrowserWindow.getAllWindows().find((w) => w.getTitle().startsWith('CodePull · '));
    host.minimize();
    if (!(await until(() => host.isMinimized()))) {
      // Without a window manager (plain xvfb) nothing can be minimized.
      console.log('    (skipped: this display cannot minimize a window)');
      views.hide(id);
      views.on({ controlled: () => false });
      return;
    }
    // Electron says a minimized window is not visible. It is still open: not hidden, not closed.
    assert.equal(host.isVisible(), false);
    assert.equal(views.isWindowVisible(id), true, 'a minimized window counts as open');
    // The next pull shows the watch window again: one the user minimized stays down.
    await views.show(id, 'Fixture', undefined, false, false);
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(host.isMinimized(), true, 'a watch did not pull the window back up');
    // A page that loads as it is read must be drawn: the window comes up for the scroll only.
    ctx.driver.invalidate(id);
    await ctx.driver.open(id, site.origin + site.mech7);
    const whole = await ctx.driver.loadWholePage(id, { budgetMs: 60_000 });
    assert.equal(whole.complete, true, 'the scroll drew the page');
    assert.ok(await until(() => host.isMinimized()), 'the window went back down after the scroll');
    assert.equal(views.isWindowVisible(id), true);
    // The user opens the window while it is up for a scroll: it is theirs, and stays up.
    ctx.driver.invalidate(id);
    await ctx.driver.open(id, site.origin + site.mech7);
    const scroll = ctx.driver.loadWholePage(id, { budgetMs: 60_000 });
    assert.ok(await until(() => !host.isMinimized()), 'the window came up to scroll');
    views.on({ controlled: () => false });
    await views.show(id, 'Fixture', undefined, true, false);
    await scroll;
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(host.isMinimized(), false, 'a window the user opened was not put back down');
    views.hide(id);
    assert.equal(views.isWindowVisible(id), false);
    ctx.driver.invalidate(id);
  },
);

check(
  'whole page: another page shown by a route inside the open one is never taken for the page already scrolled',
  async () => {
    const { context } = fresh();
    await pull(site.mech7, '7', { scope: { kind: 'chapter' } }, context);
    assert.equal(ctx.driver.pageComplete(ctx.accountId), true, 'the chapter was scrolled whole');
    // The site's own router shows another chapter without loading a page.
    await ctx.driver.evaluate(
      ctx.accountId,
      (_kit, path) => {
        history.pushState(null, '', path);
        return true;
      },
      [site.mech1],
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(ctx.driver.pageComplete(ctx.accountId), false, 'the new page is scrolled again');
    ctx.driver.invalidate(ctx.accountId);
  },
);

check(
  'whole page: a pause while pictures are still arriving stops there, and the page is not scrolled back',
  async () => {
    for (const w of BrowserWindow.getAllWindows()) if (w.getTitle().startsWith('CodePull · ')) w.hide();
    ctx.driver.invalidate(ctx.accountId);
    let paused = false;
    const pausing = pacedDriver(
      views,
      pacer,
      () => 'Fixture',
      () => (paused ? 'Paused by the user.' : undefined),
    );
    await pausing.open(ctx.accountId, site.origin + site.mech12);
    const where = () =>
      ctx.driver.evaluate(ctx.accountId, () => {
        const page = document.scrollingElement;
        return { y: page.scrollTop, end: page.scrollTop + innerHeight >= page.scrollHeight - 2 };
      });
    const run = pausing.loadWholePage(ctx.accountId, { budgetMs: 60_000 });
    const outcome = run.then(
      () => 'finished',
      (error) => error,
    );
    // Once the page reaches its end, the scroll waits for the picture, which takes 20 seconds.
    for (let i = 0; i < 200 && !(await where()).end; i++)
      await new Promise((resolve) => setTimeout(resolve, 100));
    await new Promise((resolve) => setTimeout(resolve, 2500));
    paused = true;
    const error = await outcome;
    assert.ok(error instanceof Error && error.name === 'Halted', 'the pause ends it: ' + error);
    assert.ok((await where()).y > 0, 'the page was not scrolled back after the pause');
    assert.equal(pausing.pageComplete(ctx.accountId), false);
    ctx.driver.invalidate(ctx.accountId);
  },
);

check(
  'whole page: a page that takes text away as it is scrolled is refused, never read in pieces',
  async () => {
    const { context } = fresh();
    await assert.rejects(
      pull(site.mech8, '8', { scope: { kind: 'chapter' } }, context),
      (error) =>
        error.name === 'BlockedError' &&
        error.reason === 'layout_changed' &&
        /took text away/.test(error.message),
    );
  },
);

check(
  'whole page: a page that offers the rest behind a button is pulled, marked for review, its end unconfirmed',
  async () => {
    const { events, context } = fresh();
    const { tree, capture, result } = await pull(
      site.mech9,
      '9',
      { scope: { kind: 'chapter' } },
      context,
    );
    assert.deepEqual(
      scrolled(events).map((d) => [d.complete, d.more]),
      [[false, true]],
    );
    assert.equal(capture.boundaryConfirmed, false);
    assert.ok(tree.meta.heuristicsUsed.includes('page_not_fully_loaded'));
    assert.equal(result.report.status, 'verified_with_warnings');
  },
);

// ───────── 4b. Pages whose own load takes long ─────────

/** When the slow picture of chapter 13 was asked for and answered, for the first page served after `since`. */
function loadingFigure(since) {
  const events = pages.state.loadingFigure;
  const asked = events.find(([e, t]) => e === 'asked' && t >= since);
  const answered = asked && events.find(([e, , n]) => e === 'answered' && n === asked[2]);
  return { asked: asked?.[1], answered: answered?.[1] };
}
/** A context whose driver runs `then` right after the page has been read, before the checks after it. */
const afterReading = (context, then) => ({
  ...context,
  driver: {
    ...context.driver,
    renderedMarkers: async (id, capture) => {
      await context.driver.renderedMarkers(id, capture);
      await then(id);
    },
  },
});

check(
  'still loading: a section is read while the page is still loading a slow picture, not after it',
  async () => {
    const { events, context } = fresh();
    const since = Date.now();
    let during;
    const { tree, result, capturedAt } = await pull(
      site.mech13,
      '1301.1',
      {},
      afterReading(context, async (id) => {
        during = {
          loading: views.isLoading(id),
          // App code's page programs run in their own world: the page's own values are not there.
          own: await ctx.driver.evaluate(id, () => typeof window.sampleOwnValue),
          page: await webContents
            .getAllWebContents()
            .find((wc) => wc.getURL().includes(site.mech13))
            ?.mainFrame.executeJavaScript('window.sampleOwnValue'),
        };
      }),
    );
    const figure = loadingFigure(since);
    assert.ok(figure.asked, 'the page asked for its picture');
    assert.ok(
      !figure.answered || figure.answered > capturedAt,
      'the section was read only ' +
        Math.round((capturedAt - figure.answered) / 1000) +
        ' s after the picture arrived',
    );
    assert.deepEqual(during, { loading: true, own: 'undefined', page: 'the page keeps this' });
    assert.deepEqual(headings(tree), ['1301.1']);
    assert.ok(!tree.blocks.some((b) => b.type === 'gap'));
    assert.equal(result.report.checks.V2.ok && result.report.checks.V3.ok, true);
    assert.deepEqual(scrolled(events), [], 'nothing needed a scroll');
  },
);

check(
  'still loading: a picture of the section that the page is still loading is waited for, then kept',
  async () => {
    const { events, context } = fresh();
    const since = Date.now();
    const { tree, pdf, docx, capturedAt } = await pull(site.mech13, '1301.3', {}, context);
    const figure = loadingFigure(since);
    assert.ok(figure.answered && figure.answered <= capturedAt, 'the picture arrived first');
    const images = tree.blocks.filter((b) => b.type === 'image');
    assert.equal(images.length, 1, 'the picture is kept');
    assert.deepEqual([Math.round(images[0].width), Math.round(images[0].height)], [260, 120]);
    assert.ok(!tree.blocks.some((b) => b.type === 'gap'));
    assert.equal(
      pdf.reduce((n, p) => n + p.images, 0),
      1,
    );
    assert.equal((docx.xml.match(/<w:drawing>/g) ?? []).length, 1);
    const waits = events.filter(([e]) => e === 'page.pictures').map(([, d]) => d);
    assert.deepEqual(
      waits.map((d) => [d.pictures, d.arrived]),
      [[1, true]],
    );
    // Waiting for its own picture is enough: the page is not scrolled through for it.
    assert.deepEqual(scrolled(events), []);
  },
);

check(
  'still loading: while another page is on its way in, a page program waits for it and never reads the page being left',
  async () => {
    ctx.driver.invalidate(ctx.accountId);
    await ctx.driver.open(ctx.accountId, site.origin + site.mech13);
    assert.equal(views.isLoading(ctx.accountId), true, 'its picture is still arriving');
    assert.equal(views.pageReady(ctx.accountId), true, 'and it is read in');
    pages.state.pageDelayMs = 3000;
    try {
      // The page follows a link of its own to another chapter, which the server is slow to answer.
      await ctx.driver.evaluate(
        ctx.accountId,
        (_kit, path) => {
          location.href = path;
          return true;
        },
        [site.mech1],
      );
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(views.pageReady(ctx.accountId), false, 'another page is on its way');
      const title = await ctx.driver.evaluate(ctx.accountId, () => document.title);
      assert.match(title, /^Chapter 1 Administration Samples/);
      assert.equal(views.pageReady(ctx.accountId), true);
    } finally {
      pages.state.pageDelayMs = 0;
      ctx.driver.invalidate(ctx.accountId);
    }
  },
);

check(
  'still loading: a new load or another page during capture stops the pull, a new fragment does not',
  async () => {
    ctx.driver.invalidate(ctx.accountId);
    const chapter = site.origin + site.mech1;
    const stopped = (error) =>
      error.name === 'BlockedError' &&
      error.reason === 'layout_changed' &&
      /changed during capture/.test(error.message);
    // The site's own script moves the address to another section of the same page.
    const moved = await pull(
      site.mech1,
      '101.1',
      {},
      afterReading(ctx, (id) =>
        ctx.driver.evaluate(id, () => {
          history.replaceState(null, '', '#101.2');
          return true;
        }),
      ),
    );
    assert.deepEqual(headings(moved.tree), ['101.1']);
    // The same address loaded again: another page, however alike.
    await assert.rejects(
      pull(
        site.mech1,
        '101.2',
        {},
        afterReading(ctx, (id) => views.open(id, chapter)),
      ),
      stopped,
    );
    // The site's router shows another chapter without a load.
    await assert.rejects(
      pull(
        site.mech1,
        '101.2',
        {},
        afterReading(ctx, (id) =>
          ctx.driver.evaluate(
            id,
            (_kit, path) => {
              history.pushState(null, '', path);
              return true;
            },
            [site.mech2],
          ),
        ),
      ),
      stopped,
    );
    ctx.driver.invalidate(ctx.accountId);
  },
);

check('harvest: an appendix is pulled whole, like a chapter', async () => {
  const { tree, result } = await pull(site.mechA, 'A', { scope: { kind: 'chapter' } });
  assert.deepEqual(headings(tree), ['Appendix A', 'A101.1']);
  assert.match(tree.meta.headerLine, /Appendix A Sample Appendix$/);
  assert.equal(result.report.checks.V2.ok, true);
});

check('harvest: a chapter page that prints only "[Reserved]" is recognised as reserved', async () => {
  const chapterUrl = site.origin + site.mech6;
  const opened = await adapter.openSection(
    ctx,
    { url: chapterUrl, chapterUrl, confidence: 'exact_pattern' },
    { wholeChapter: true },
  );
  const capture = await adapter.extractSection(ctx, opened, {
    ...M,
    section: '6',
    scope: { kind: 'chapter' },
    textBasis: 'jurisdiction_adopted',
  });
  assert.deepEqual(headings(capture.tree), ['Chapter 6']);
  assert.equal(reservedChapter(capture.tree), true);
});

check(
  'pagination: a long chapter verifies, and no page of it ends on a lone label or caption',
  async () => {
    const { pdf, result } = await pull(site.mech4, '4', { scope: { kind: 'chapter' } });
    assert.equal(result.report.checks.V2.ok && result.report.checks.V3.ok, true);
    assert.ok(pdf.length >= 6, 'a long chapter: ' + pdf.length + ' pages');
    for (const [i, page] of pdf.slice(0, -1).entries()) {
      const last = pageLines(page).at(-1);
      const where = 'page ' + (i + 1) + ' ends with ' + last;
      assert.notEqual(last, 'Exceptions:', where);
      assert.ok(!/^Table 401\.\d+ Sample Clearances$/.test(last), where);
      assert.ok(!/^Where any of the following sample conditions apply:$/.test(last), where);
      assert.ok(!/with lettered items below:$/.test(last), where);
      assert.notEqual(last.replace(/ /g, ''), 'SampleitemSampleclearance', where);
      assert.ok(!/^(?:\d+\.|[ab]\.)$/.test(last), where);
    }
  },
);

// ───────── 5. Reissue pass ─────────

check(
  'reissue: the same tree renders to the same PDF and Word bytes, with no print time inside',
  async () => {
    const { capture } = await pull(site.mech2, '201.2');
    const render = (name) =>
      writeVerifiedArtifacts({
        ...capture,
        review: undefined,
        identity: { ...M, section: '201.2' },
        accountLabel: 'Fixture account',
        appVersion: 'test',
        outputDir: path.join(work, 'out', name + '-' + Date.now()),
      });
    const a = await render('same-a');
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const b = await render('same-b');
    for (const kind of ['pdfPath', 'docxPath'])
      assert.equal(sha256(fs.readFileSync(a[kind])), sha256(fs.readFileSync(b[kind])), kind);
    assert.ok(!/\/(?:CreationDate|ModDate)/.test(fs.readFileSync(a.pdfPath).toString('latin1')));
    const core = await (
      await JSZip.loadAsync(fs.readFileSync(a.docxPath))
    )
      .file('docProps/core.xml')
      .async('string');
    assert.ok(!/dcterms:(?:created|modified)/.test(core));
  },
);

check(
  'reissue: one pass rebuilds only the documents that changed, keeps the earlier files and records both checksums',
  async () => {
    const { PDFDocument } = require('pdf-lib');
    const store = new Store(
      path.join(work, 'reissue.db'),
      path.join(__dirname, '..', 'src', 'db', 'migrations'),
    );
    const library = new Library(store, path.join(work, 'reissue-library'), 'test');
    const targets = ['201.1', '201.3'].map((section) => ({
      ...M,
      section,
      scope: 'section',
      textBasis: 'jurisdiction_adopted',
    }));
    const ids = [];
    for (const target of targets) {
      const { capture } = await pull(site.mech2, target.section);
      ids.push(library.commit(await library.stage(capture, target, null, 'Fixture account', false)));
    }
    // An earlier renderer made the first PDF: the same text, other bytes.
    const file = library.file(ids[0], 'pdf');
    const older = Buffer.from(await (await PDFDocument.load(fs.readFileSync(file))).save());
    fs.writeFileSync(file, older);
    store.run(
      'UPDATE artifacts SET sha256=?,bytes=? WHERE pull_id=? AND kind=?',
      sha256(older),
      older.length,
      ids[0],
      'pdf',
    );
    const accountId = store.addAccount('Fixture account');
    const plan = {
      id: crypto.randomUUID(),
      title: 'Reissue sample',
      mode: 'quick',
      request: '',
      status: 'draft',
      createdAt: new Date().toISOString(),
      accountId,
      items: targets.map((t) => ({
        ...t,
        id: crypto.randomUUID(),
        reason: 'Sample',
        included: true,
        forceRefresh: false,
      })),
      facts: [],
      questions: [],
      includeDocx: true,
    };
    store.tx(() => store.writeDraft(plan, true));
    store.approve(plan);
    const dest = fs.mkdtempSync(path.join(work, 'bundles-'));
    const delivered = await library.bundle(store.plan(plan.id), dest);
    const deliveredFiles = fs.readdirSync(path.join(delivered, 'pdf')).filter((f) => f.endsWith('.pdf'));
    const pass = async (from) => {
      const row = store.one(
        'SELECT dir_path,summary_json FROM bundles WHERE plan_id=? ORDER BY created_at DESC LIMIT 1',
        plan.id,
      );
      assert.equal(String(row.dir_path), from);
      const archive = JSON.parse(String(row.summary_json)).archive;
      const outcomes = new Map();
      for (const id of ids)
        outcomes.set(id, await library.reissue(id, { delivered: library.delivered(archive, id) }));
      const folder = await library.bundle(store.plan(plan.id), dest, {
        from: path.basename(from),
        at: new Date().toISOString(),
        outcomes,
      });
      return { outcomes, folder };
    };
    const { outcomes, folder } = await pass(delivered);
    const first = outcomes.get(ids[0]),
      second = outcomes.get(ids[1]);
    assert.equal(first.reissued, true);
    assert.deepEqual(first.replaced, ['pdf'], 'only the document that changed is rebuilt');
    assert.equal(first.pdf.delivered, sha256(older));
    assert.notEqual(first.pdf.current, first.pdf.delivered);
    assert.equal(first.docx.changed, false);
    assert.deepEqual([second.reissued, second.replaced], [false, []]);
    // The earlier file is kept, recorded with both checksums, and survives the orphan sweep.
    const kept = store.one(
      "SELECT old_path,old_sha256,new_sha256 FROM reissues WHERE pull_id=? AND kind='pdf'",
      ids[0],
    );
    assert.deepEqual([kept.old_sha256, kept.new_sha256], [sha256(older), first.pdf.current]);
    await library.sweepOrphans();
    assert.equal(
      sha256(fs.readFileSync(path.join(work, 'reissue-library', String(kept.old_path)))),
      sha256(older),
    );
    // The new bundle says what changed; no document says it.
    const manifest = JSON.parse(fs.readFileSync(path.join(folder, 'manifest.json'), 'utf8'));
    assert.equal(manifest.reissue.fromBundle, path.basename(delivered));
    assert.deepEqual([manifest.reissue.reissued, manifest.reissue.unchanged], [1, 1]);
    const csv = fs.readFileSync(path.join(folder, 'INDEX.csv'), 'utf8');
    assert.match(csv, /"PDF sha256","Delivered PDF sha256","Reissued"/);
    assert.ok(csv.includes('"' + first.pdf.current + '","' + sha256(older) + '","yes"'));
    assert.ok(csv.includes('"' + second.pdf.current + '","' + second.pdf.delivered + '","no"'));
    assert.match(fs.readFileSync(path.join(folder, 'INDEX.md'), 'utf8'), /This bundle reissues/);
    for (const name of deliveredFiles) {
      const now = sha256(fs.readFileSync(path.join(folder, 'pdf', name)));
      const then = sha256(fs.readFileSync(path.join(delivered, 'pdf', name)));
      if (name.endsWith('_' + ids[0].slice(0, 6) + '.pdf')) {
        assert.equal(then, sha256(older), 'the delivered bundle is left as it was');
        assert.equal(now, first.pdf.current);
      } else assert.equal(now, then, 'an unchanged document is the delivered file');
      assert.ok(!/reissue|sha256/i.test(allText(await readPdf(path.join(folder, 'pdf', name)))));
    }
    // A second pass finds nothing to rebuild.
    const again = await pass(folder);
    assert.deepEqual(
      [...again.outcomes.values()].map((o) => [o.reissued, o.replaced.length]),
      [
        [false, 0],
        [false, 0],
      ],
    );
    assert.equal(store.all('SELECT id FROM reissues').length, 1);
  },
);

// ───────── 8. Review aid: the source beside a flagged block ─────────

check(
  'review: each flagged block keeps a picture of its source region, in the library and the viewer only',
  async () => {
    const { capture, tree, pdf, docx, result } = await pull(site.mech2, '201.11');
    const alone = tree.blocks.find((b) => b.type === 'heading' && b.marker === '(A)');
    const gap = tree.blocks.find((b) => b.type === 'gap');
    assert.equal(gap.reason, 'extraction_unsupported_node');
    assert.equal(capture.review.flagged, 2);
    assert.deepEqual(Object.keys(capture.review.crops).sort(), [alone.id, gap.id].sort());
    for (const png of Object.values(capture.review.crops))
      assert.equal(png.subarray(1, 4).toString(), 'PNG', 'a picture of the page');
    assert.deepEqual(result.report.checks.V9, { ok: true, details: { flagged: 2, kept: 2 } });
    // The documents hold code text only: no picture of the source.
    assert.equal(
      pdf.reduce((n, p) => n + p.images, 0),
      0,
    );
    assert.ok(!docx.xml.includes('<w:drawing>'));
    const store = new Store(
      path.join(work, 'review.db'),
      path.join(__dirname, '..', 'src', 'db', 'migrations'),
    );
    const library = new Library(store, path.join(work, 'review-library'), 'test');
    const target = { ...M, section: '201.11', scope: 'section', textBasis: 'jurisdiction_adopted' };
    const id = library.commit(await library.stage(capture, target, null, 'Fixture account', false));
    const folder = path.dirname(library.file(id, 'tree_json'));
    for (const blockId of [alone.id, gap.id])
      assert.ok(fs.existsSync(path.join(folder, 'review', blockId + '.png')), 'kept beside the tree');
    const detail = library.detail(id);
    assert.equal(
      (detail.html.match(/<div class="review">/g) ?? []).length,
      2,
      'beside each flagged block',
    );
    assert.match(
      detail.checks.find((c) => c.id === 'V9').detail,
      /^2 of 2 flagged blocks have a picture/,
    );
    const sidecar = JSON.stringify(library.sidecar(id));
    assert.ok(!sidecar.includes('iVBORw0KGgo'), '.pull.json carries no picture');
    const out = fs.mkdtempSync(path.join(work, 'export-'));
    await library.exportPull(id, 'pdf', out);
    assert.deepEqual(
      fs
        .readdirSync(out)
        .map((f) => path.extname(f))
        .sort(),
      ['.json', '.pdf'],
      'an export carries the document and its provenance only',
    );
  },
);

check('review: when the window draws nothing, a flagged block simply has no picture', async () => {
  const hidden = { ...ctx, driver: { ...ctx.driver, captureElements: async () => new Map() } };
  const { capture, result } = await pull(site.mech2, '201.11', {}, hidden);
  assert.deepEqual(capture.review, { flagged: 2, crops: {} });
  assert.deepEqual(result.report.checks.V9, {
    ok: true,
    skipped: true,
    details: { flagged: 2, kept: 0 },
  });
});

check('tables: a short table is kept whole on one page, in the PDF and in Word', async () => {
  const runs = await sweep(() => [sampleTable(6)]);
  for (const { k, pages } of runs) {
    const holding = pages.filter((lines) => lines.some((l) => /^Sample row \d/.test(l)));
    assert.equal(holding.length, 1, 'offset ' + k + ': the table is split across pages');
  }
  assert.ok(
    runs.some((r) => r.pages[1]?.[0] === 'Table 401.2 Sample Clearances'),
    'at one offset the table reached the foot of the page and moved to the next, whole',
  );
  const table = sampleTable(6);
  const result = await writeVerifiedArtifacts({
    tree: { schemaVersion: 1, meta: longMeta(), blocks: [heading401(), table] },
    rawLines: [
      '401.1 Long Samples',
      table.caption,
      'Sample item Sample clearance',
      ...table.rows.map((r) => r.map((c) => c.text).join(' ')),
    ],
    accountLabel: 'Fixture account',
    appVersion: 'test',
    boundaryConfirmed: true,
    outputDir: path.join(work, 'out', 'whole-' + Date.now()),
  });
  assert.equal(result.report.layout.tables[table.id].whole, true);
  const docx = await readDocx(result.docxPath);
  const rows = docx.xml.match(/<w:tr>[\s\S]*?<\/w:tr>/g);
  assert.equal(rows.length, 7);
  rows.forEach((row, i) =>
    assert.equal(
      row.includes('<w:keepNext/>'),
      i < rows.length - 1,
      'Word row ' + (i + 1) + ' keeps with the next',
    ),
  );
});

check('tables: a table set smaller has its cell padding set smaller with its text', async () => {
  const inset = async (section, words) => {
    const { pdf, result, tree } = await pull(site.mech2, section);
    const item = pdf.flatMap(body).find((i) => i.s.trim() === words);
    const fit = result.report.layout?.tables[tree.blocks.find((b) => b.type === 'table').id];
    return { inset: item.x - 72, scale: fit?.scale ?? 1 };
  };
  const plain = await inset('201.7', 'Sample duct');
  const fitted = await inset('201.8', 'SampleColumn01');
  assert.equal(plain.scale, 1);
  assert.ok(fitted.scale < 0.95, 'the wide table is set smaller: ' + fitted.scale);
  // The left padding is 5 px (3.75 pt) at full size and scales with the text; the border does not.
  const expected = 3.75 * (1 - fitted.scale);
  assert.ok(
    Math.abs(plain.inset - fitted.inset - expected) < 0.35,
    'insets ' + plain.inset.toFixed(2) + ' and ' + fitted.inset.toFixed(2) + ' at scale ' + fitted.scale,
  );
});

// ───────── 6. Site chrome inside a section ─────────

check(
  'chrome: promotion boxes, carousels, badges and related-diagram cards inside a section reach no document',
  async () => {
    const { capture, tree, pdf, docx } = await pull(site.mech2, '201.6');
    const chrome = [
      'Updated',
      'Unlock sample diagrams',
      'plans and pricing',
      'Sample Fan 3000',
      'Sample Duct Kit',
      'New',
      'Sample Grille Pro',
      'Sample Filter Max',
      'Related diagrams',
      'Sample duct diagram',
      'Sample fan diagram',
      'Did you know',
    ];
    const texts = tree.blocks.flatMap((b) => ('text' in b ? [b.text] : []));
    assert.deepEqual(
      tree.blocks.map((b) => [b.type, b.type === 'heading' ? b.marker + ' ' + b.text : (b.text ?? '')]),
      [
        ['heading', '201.6 Sample Ventilation'],
        ['paragraph', 'Sample rooms shall be ventilated at the placeholder rate.'],
        ['paragraph', 'Exhaust openings shall face away from sample intakes.'],
        ['paragraph', 'Sample filters shall be replaced at the placeholder interval.'],
      ],
      'only the code text, and no gap for the card pictures',
    );
    const pdfText = allText(pdf);
    const wordText = docx.runs.map((r) => r.text).join('');
    for (const words of chrome) {
      const pattern = new RegExp('\\b' + words + '\\b');
      assert.ok(!capture.rawLines.some((l) => pattern.test(l)), words + ' is not in the source lines');
      assert.ok(!texts.some((t) => pattern.test(t)), words + ' is not in the tree');
      assert.ok(!pattern.test(pdfText), words + ' is not in the PDF');
      assert.ok(!pattern.test(wordText), words + ' is not in the Word document');
    }
    assert.equal(
      pdf.reduce((n, p) => n + p.images, 0),
      0,
      'no card picture is printed',
    );
  },
);

// ───────── Characters that print nothing, tall pictures, chapters without numbered sections ─────────

/** Soft hyphens, zero-width spaces, a word joiner and a left-to-right mark. */
const UNPRINTED = /[­​-‎⁠-⁤﻿]/;

check(
  'hidden characters: soft hyphens and other characters that print nothing reach no tree and no document',
  async () => {
    const { tree, capture, pdf, docx, result } = await pull(site.mech2, '201.13');
    const table = tree.blocks.find((b) => b.type === 'table');
    const cells = [...table.header, ...table.rows].flat().map((c) => c.text);
    const kept = [
      ...tree.blocks.flatMap((b) => ('text' in b ? [b.text] : [])),
      table.caption,
      ...cells,
      ...capture.rawLines,
    ];
    for (const text of kept) assert.ok(!UNPRINTED.test(text), 'kept without hidden characters: ' + text);
    // The words are whole: nothing was put in place of what was left out.
    assert.equal(
      blockWith(tree, 'Sample zones').text,
      'Sample zones are separated by placeholder partitions.',
    );
    assert.equal(table.caption, 'Table 201.13 Sample Classifications');
    assert.deepEqual(cells.slice(0, 2), [
      'Sample occupancy classification',
      'Nonsprinklered sample buildings',
    ]);
    assert.ok(cells.includes('Unseparatedsamplerooms') && cells.includes('Unprotected'));
    assert.equal(result.report.checks.V2.ok && result.report.checks.V3.ok, true);
    // No hyphen is printed where a line breaks inside a word.
    const pdfText = allText(pdf);
    const wordText = docx.runs.map((r) => r.text).join('');
    for (const [name, text] of [
      ['PDF', pdfText],
      ['Word document', wordText],
    ]) {
      assert.ok(!/-/.test(text.replace(/SSI|PTA/g, '')), 'the ' + name + ' prints no hyphen');
      assert.ok(!UNPRINTED.test(text), 'the ' + name + ' holds no hidden character');
    }
  },
);

check(
  'unselectable marks: a table cell keeps what it prints, and an equation’s source is not compared',
  async () => {
    // Chromium's own account of the page leaves out text marked user-select: none, and never
    // draws an equation's annotation. Neither is a difference between the reader and the page.
    const { tree, capture, result } = await pull(site.mech2, '201.14');
    const table = tree.blocks.find((b) => b.type === 'table');
    const cells = [...table.header, ...table.rows].flat().map((c) => c.text);
    assert.deepEqual(cells, ['Sample diametera', 'Sample gauge', 'Up to 12b', '30', 'Over 12', '28']);
    assert.ok(tree.blocks.some((b) => b.type === 'image' && b.kind === 'equation'));
    assert.ok(!capture.rawLines.some((l) => /placeholder source|frac/.test(l)));
    assert.equal(result.report.checks.V2.ok && result.report.checks.V3.ok, true);
  },
);

check(
  'grouped tables: compared in the order the page holds them, kept in the order it draws them',
  async () => {
    // Chromium's selection reads a table's parts in the order the page holds them. Reading every
    // header group first stopped chapter 6 of North Carolina's mechanical code: "the page has
    // U+003C, the reader letter".
    const { tree, capture, pdf, docx, result } = await pull(site.mech2, '201.15');
    const tables = tree.blocks.filter((b) => b.type === 'table');
    const texts = (rows) => rows.map((row) => row.map((c) => c.text));
    assert.equal(tables.length, 3);
    // Only the header group drawn on top is the header. The second stays where the page draws it.
    assert.deepEqual(texts(tables[0].header), [['Sample size', 'Sample gauge']]);
    assert.deepEqual(texts(tables[0].rows), [
      ['< 12 sample', '30'],
      ['Over 12 sample', '28'],
      ['Sample exposed group'],
      ['< 12 sample', '28'],
      ['Over 12 sample', '26'],
    ]);
    assert.ok(
      tables[0].rows[2][0].spans?.some((s) => s.marks.includes('b')),
      'the second header group keeps the bold the page draws',
    );
    // A footer held before the body is drawn, and kept, after it.
    assert.deepEqual(texts(tables[1].header), [['Sample rating', 'Sample value']]);
    assert.deepEqual(texts(tables[1].rows), [
      ['Low sample', '4'],
      ['High sample', '9'],
      ['Sample note: placeholder values only.'],
    ]);
    // A caption held after the rows is drawn, and kept, above them. A group the page hides draws
    // no row; one that is only invisible still draws a row that sets itself visible.
    assert.equal(tables[2].caption, 'Table 201.15(3) Sample Trailing Caption');
    assert.deepEqual(texts(tables[2].rows), [
      ['First sample cell', '5'],
      ['Second sample cell', '7'],
      ['Third sample cell', '8'],
    ]);
    const trailing = capture.rawLines.indexOf('Table 201.15(3) Sample Trailing Caption');
    assert.equal(capture.rawLines[trailing + 1], 'First sample cell 5');
    assert.equal(result.report.checks.V2.ok && result.report.checks.V3.ok, true);
    // Both documents print the rows in the order the page draws them.
    for (const [name, text] of [
      ['PDF', allText(pdf).replace(/\s+/g, ' ')],
      [
        'Word document',
        docx.runs
          .map((r) => r.text)
          .join(' ')
          .replace(/\s+/g, ' '),
      ],
    ]) {
      const at = (words, from = 0) => {
        const i = text.indexOf(words, from);
        assert.ok(i >= 0, 'the ' + name + ' prints ' + words);
        return i;
      };
      const exposed = at('Sample exposed group');
      assert.ok(at('Over 12 sample') < exposed, 'the ' + name + ' prints the first group first');
      assert.ok(exposed < at('Over 12 sample', exposed), 'and the second group after its header');
      assert.ok(at('High sample') < at('Sample note:'), 'the ' + name + ' prints the footer last');
      assert.ok(
        at('Sample Trailing Caption') < at('First sample cell'),
        'the ' + name + ' prints the caption above its table',
      );
    }
  },
);

check(
  'hidden characters: a tree read before they were left out still prints and verifies, with no hyphen at a line end',
  async () => {
    // Five narrow columns: every long word must break, and each may break at its soft hyphens.
    const soft = (word) => word.replace(/\|/g, '­');
    const header = [
      'Occu|pancy classi|fi|ca|tion',
      'Non|sprin|klered',
      'Sprin|klered',
      'Sepa|ra|tion',
      'Pro|tec|tion',
    ];
    const row = [
      'Place|holder assem|bly',
      'Unsepa|rated',
      'Compart|mented',
      'Incom|bus|ti|ble',
      'Unpro|tected',
    ];
    const table = {
      id: 't1',
      depth: 3,
      type: 'table',
      caption: soft('Table 9 Sample classi|fi|ca|tions') + '⁠',
      header: [header.map((text) => ({ text: soft(text) }))],
      rows: Array.from({ length: 6 }, () => row.map((text) => ({ text: soft(text) + '‎' }))),
    };
    const tree = {
      schemaVersion: 1,
      meta: longMeta(),
      blocks: [
        heading401(),
        para(soft('Sample zones are sepa|rated⁡ by place|holder par|ti|tions.')),
        table,
      ],
    };
    const rawLines = [
      '401.1 Long Samples',
      tree.blocks[1].text,
      table.caption,
      ...[...table.header, ...table.rows].map((cells) => cells.map((c) => c.text).join(' ')),
    ];
    const result = await writeVerifiedArtifacts({
      tree,
      rawLines,
      accountLabel: 'Fixture account',
      appVersion: 'test',
      boundaryConfirmed: true,
      outputDir: path.join(work, 'out', 'old-tree-' + Date.now()),
    });
    assert.equal(result.report.checks.V2.ok && result.report.checks.V3.ok, true);
    const pdf = await readPdf(result.pdfPath);
    const docx = await readDocx(result.docxPath);
    for (const text of [allText(pdf), docx.runs.map((r) => r.text).join('')]) {
      assert.ok(!/-/.test(text), 'no hyphen is printed');
      assert.ok(!UNPRINTED.test(text), 'no hidden character is printed');
    }
  },
);

check('pictures: a picture taller than a page is printed whole on one page, smaller', async () => {
  // Taller than the 9.2 inches between a page's margins at the size the page showed it.
  const size = { width: 500, height: 1500 };
  const image = nativeImage.createFromBitmap(Buffer.alloc(size.width * size.height * 4, 0x66), size);
  const png = image.toPNG();
  const sha256 = crypto.createHash('sha256').update(png).digest('hex');
  const tree = {
    schemaVersion: 1,
    meta: longMeta(),
    blocks: [
      heading401(),
      para('Sample ducts shall be laid out as shown.'),
      {
        id: 'tall',
        depth: 0,
        type: 'image',
        kind: 'figure',
        sha256,
        mime: 'image/png',
        ...size,
        pixelWidth: size.width,
        pixelHeight: size.height,
      },
      para('Sample text after the tall figure.'),
    ],
  };
  const result = await writeVerifiedArtifacts({
    tree,
    rawLines: ['401.1 Long Samples', tree.blocks[1].text, tree.blocks[3].text],
    images: { [sha256]: png },
    accountLabel: 'Fixture account',
    appVersion: 'test',
    boundaryConfirmed: true,
    outputDir: path.join(work, 'out', 'tall-' + Date.now()),
  });
  assert.equal(result.report.checks.V2.ok && result.report.checks.V3.ok, true);
  const pdf = await readPdf(result.pdfPath);
  const pictures = pdf.flatMap((p) => p.pictures);
  assert.equal(pictures.length, 1, 'drawn once, on one page');
  // 860 CSS pixels at most, in points; and its proportions are kept.
  assert.ok(pictures[0].height <= 860 * 0.75 + 0.5, 'no taller than a page: ' + pictures[0].height);
  assert.ok(Math.abs(pictures[0].height / pictures[0].width - 3) < 0.02, 'in proportion');
  const { xml } = await readDocx(result.docxPath);
  const [, cx, cy] = /<wp:extent cx="(\d+)" cy="(\d+)"/.exec(xml);
  assert.ok(Number(cy) <= 860 * 9525 + 9525, 'no taller than a page in Word');
  assert.ok(Math.abs(Number(cy) / Number(cx) - 3) < 0.02, 'in proportion in Word');
});

check(
  'harvest: a chapter with no numbered sections under its heading is read to its end, and says so',
  async () => {
    const { tree, result, capture } = await pull(site.mech14, '14', { scope: { kind: 'chapter' } });
    const texts = tree.blocks.flatMap((b) => ('text' in b ? [b.text] : []));
    assert.deepEqual(headings(tree), ['Chapter 14']);
    for (const words of [
      'lists the sample standards',
      'Sample Standards Institute',
      'Placeholder Testing Association',
      'PTA 7—23: Sample Method',
      'closes this placeholder chapter',
    ])
      assert.ok(
        texts.some((t) => t.includes(words)),
        words + ' was kept',
      );
    const table = tree.blocks.find((b) => b.type === 'table');
    assert.deepEqual(
      table.rows.map((r) => r[0].text),
      ['SSI 10—24', 'SSI 12—23'],
    );
    assert.equal(reservedChapter(tree), false);
    assert.equal(result.report.checks.V2.ok && result.report.checks.V3.ok, true);
    // Its end came from the page, not from a heading: a person is asked to check it.
    assert.equal(capture.boundaryConfirmed, true);
    assert.deepEqual(tree.meta.heuristicsUsed, ['end_without_numbered_headings']);
    assert.equal(result.report.status, 'verified_with_warnings');
    // A chapter that numbers its sections is unchanged: no such note.
    const usual = await pull(site.mech1, '1', { scope: { kind: 'chapter' } });
    assert.deepEqual(usual.tree.meta.heuristicsUsed, []);
  },
);

check(
  'harvest: a chapter that reads as its heading alone, and is not reserved, is never a clean pull',
  async () => {
    const { tree, result, capture } = await pull(site.mech16, '16', { scope: { kind: 'chapter' } });
    assert.deepEqual(
      tree.blocks.map((b) => b.type),
      ['heading', 'gap'],
    );
    assert.equal(reservedChapter(tree), false);
    assert.equal(capture.boundaryConfirmed, false);
    assert.deepEqual(tree.meta.heuristicsUsed, ['chapter_heading_only']);
    assert.equal(result.report.status, 'verified_with_warnings');
    // The page is not kept for the next pull: it is loaded afresh.
    assert.equal(ctx.driver.pageAge(ctx.accountId), Infinity);
    // A chapter the page prints as reserved is still that, with no such note.
    const reserved = await pull(site.mech6, '6', { scope: { kind: 'chapter' } });
    assert.equal(reservedChapter(reserved.tree), true);
    assert.deepEqual(reserved.tree.meta.heuristicsUsed, []);
  },
);

check(
  'network: a request a page made that failed is recorded by host and kind, never by its address',
  async () => {
    views.requestFailures(ctx.accountId);
    const { tree } = await pull(site.mech15, '1501.1');
    // The picture never arrived: it is a gap, never an image and never a reason to fail.
    assert.deepEqual(
      tree.blocks.map((b) => b.type),
      ['heading', 'paragraph', 'gap', 'paragraph', 'gap'],
    );
    const failures = views.requestFailures(ctx.accountId);
    assert.equal(failures.length, 1);
    assert.deepEqual(
      { ...failures[0], error: /^net::ERR_/.test(failures[0].error) },
      { host: 'up.codes', error: true, type: 'image', count: 1 },
    );
    assert.ok(!JSON.stringify(failures).includes('sample'), 'no path and no query');
    assert.deepEqual(views.requestFailures(ctx.accountId), [], 'told once');
  },
);

// ───────── List markers wider than their column ─────────

check(
  'lists: a marker is never broken onto two lines, however wide, and its item reads in order across a page break',
  async () => {
    // A numbered item inside a numbered item prints "2.1.", which is wider than the column a
    // lettered item needs. Broken as "2.1" and ".", it left its period on the next page whenever
    // the item began on the last line of a page, and the PDF no longer read back as the text.
    // Many items of many lengths put a page break at many places in an item.
    let seed = 7;
    const random = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const words = 'sample placeholder duct fan damper grille filter intake exhaust plenum'.split(' ');
    let next = 0;
    const text = (n) => Array.from({ length: n }, () => words[next++ % words.length]).join(' ') + '.';
    const cases = [
      [2, ['2.1.', '2.2.', '3.1.']],
      [3, ['2.1.', '10.']],
      [1, ['10.10.', '2.10.', '12.']],
      [2, ['10.', '12.', '(m)']],
    ];
    for (const [level, markers] of cases) {
      const blocks = [heading401()];
      const rawLines = ['401.1 Long Samples'];
      for (let i = 0; i < 170; i++) {
        const block =
          random() < 0.15
            ? para(text(5 + Math.floor(random() * 40)))
            : {
                ...item(markers[i % markers.length], text(1 + Math.floor(random() * 45)), level),
                depth: 1 + Math.floor(random() * 3),
              };
        blocks.push(block);
        rawLines.push(block.type === 'list_item' ? block.marker + ' ' + block.text : block.text);
      }
      const result = await writeVerifiedArtifacts({
        tree: { schemaVersion: 1, meta: longMeta(), blocks },
        rawLines,
        accountLabel: 'Fixture account',
        appVersion: 'test',
        boundaryConfirmed: true,
        outputDir: path.join(work, 'out', 'markers-' + level + '-' + Date.now()),
      });
      assert.equal(
        result.report.checks.V2.ok && result.report.checks.V3.ok,
        true,
        'level ' + level + ' with ' + markers.join(' '),
      );
      const pdf = await readPdf(result.pdfPath);
      assert.ok(pdf.length >= 6, 'the items run over several pages');
      // Each marker is printed whole at the start of its item's first line: no line begins with a
      // marker that lacks its last character, or with that character alone.
      const lines = pdf.flatMap(pageLines);
      const begun = lines.filter((line) => markers.some((m) => line.startsWith(m + ' '))).length;
      assert.ok(begun > 100, 'the items were found: ' + begun);
      for (const line of lines)
        for (const m of markers) {
          const [head, tail] = [m.slice(0, -1), m.slice(-1)];
          assert.ok(
            !line.startsWith(head + ' ') &&
              line !== head &&
              line !== tail &&
              !line.startsWith(tail + ' '),
            'a broken marker ' + m + ' in: ' + line.slice(0, 40),
          );
        }
    }
  },
);

// ───────── A table row taller than a page ─────────

check(
  'tables: a row taller than a page, cut across pages with its cells side by side, still verifies, and nothing else does',
  async () => {
    const words = 'sample placeholder duct fan damper grille filter intake exhaust plenum louver'.split(
      ' ',
    );
    let next = 0;
    const text = (n) => Array.from({ length: n }, () => words[next++ % words.length]).join(' ') + '.';
    const cell = (value, extra = {}) => ({ text: value, ...extra });
    const tableOf = (header, rows) => ({
      id: id('t'),
      depth: 0,
      type: 'table',
      caption: 'Table 401.3 Sample Provisions',
      header: [header.map((h) => cell(h))],
      rows,
    });
    const docOf = (table) => {
      const blocks = [
        heading401(),
        para('Sample provisions are listed below.'),
        table,
        para('Sample text after the table.'),
      ];
      const rawLines = [
        '401.1 Long Samples',
        blocks[1].text,
        table.caption,
        ...[...table.header, ...table.rows].map((row) => row.map((c) => c.text).join(' ')),
        blocks[3].text,
      ];
      return { tree: { schemaVersion: 1, meta: longMeta(), blocks }, rawLines };
    };
    const made = async (table) => {
      const doc = docOf(table);
      const result = await writeVerifiedArtifacts({
        ...doc,
        accountLabel: 'Fixture account',
        appVersion: 'test',
        boundaryConfirmed: true,
        outputDir: path.join(work, 'out', 'tall-row-' + Date.now() + '-' + next),
      });
      return { ...doc, result, bytes: fs.readFileSync(result.pdfPath) };
    };
    // The same words in both cells: every line of the one is a line of the other.
    const twice = text(1100);
    const cases = {
      'two long cells of the same words': tableOf(
        ['Sample item', 'Sample provision'],
        [[cell(twice), cell(twice)]],
      ),
      'two long cells': tableOf(
        ['Sample item', 'Sample provision'],
        [[cell(text(700)), cell(text(700))]],
      ),
      'a long cell beside a short one': tableOf(
        ['Sample item', 'Sample class'],
        [
          [cell(text(900)), cell('Sample class one.')],
          [cell('Sample row two.'), cell('Sample class two.')],
        ],
      ),
      'three long cells over three pages': tableOf(
        ['Sample item', 'Sample provision', 'Sample note'],
        [
          [cell('Sample first row.'), cell('Short sample.'), cell('None.')],
          [cell(text(520)), cell(text(470)), cell(text(505))],
          [cell('Sample last row.'), cell('Short sample.'), cell('None.')],
        ],
      ),
      'a long cell that spans three rows': tableOf(
        ['Sample material', 'Sample class', 'Sample method'],
        [
          [cell(text(600), { rowspan: 3 }), cell('1'), cell(text(40))],
          [cell('2'), cell(text(40))],
          [cell('3'), cell(text(40))],
          [cell('Sample last material.'), cell('4'), cell('Sample method four.')],
        ],
      ),
    };
    let kept;
    for (const [name, table] of Object.entries(cases)) {
      const doc = await made(table);
      const { V2, V3 } = doc.result.report.checks;
      assert.equal(V2.ok && V3.ok, true, name);
      assert.ok(doc.result.report.stats.pdfPages >= 3, name + ': the row runs over pages');
      // It was read the second way, and the report says so with a count, no text.
      assert.ok(V2.details.cellsAcrossPages >= 1, name + ': ' + JSON.stringify(V2.details));
      if (name === 'two long cells') kept = doc;
    }

    // The same PDF is refused for any other text. A word changed deep in the second cell:
    const changed = structuredClone(kept.tree);
    const second = changed.blocks[2].rows[0][1];
    second.text = second.text.replace(/damper(?=[^.]*\.$)/, 'dampers');
    assert.notEqual(second.text, kept.tree.blocks[2].rows[0][1].text);
    assert.equal((await verifyPdf(kept.bytes, changed)).ok, false, 'a changed word is not read past');
    // A word missing from the end of the first cell:
    const longer = structuredClone(kept.tree);
    longer.blocks[2].rows[0][0].text += ' Sample addition.';
    assert.equal((await verifyPdf(kept.bytes, longer)).ok, false, 'text that is not printed is missed');
    // The two cells the other way round:
    const swapped = structuredClone(kept.tree);
    swapped.blocks[2].rows[0].reverse();
    assert.equal((await verifyPdf(kept.bytes, swapped)).ok, false, 'cells in another order are refused');
    // And a table on one page reads only in its own order: a cell left unfinished is taken up
    // again only on a later page, never on the page it was left on.
    const small = await made(
      tableOf(['Sample item', 'Sample provision'], [[cell(text(60)), cell(text(60))]]),
    );
    assert.equal(small.result.report.checks.V2.details.cellsAcrossPages, undefined);
    const turned = structuredClone(small.tree);
    turned.blocks[2].rows[0].reverse();
    assert.equal((await verifyPdf(small.bytes, turned)).ok, false, 'a one-page table is read in order');
  },
);

// ───────── Stops that come late, pages that do not answer, many pictures ─────────

check(
  'stops: a page that sends itself to a purchase page after it has loaded stops the pull, and is not read again',
  async () => {
    const before = pages.state.requests.length;
    const chapterUrl = site.origin + site.mech17;
    const stopped = (error) =>
      error instanceof BlockedError &&
      error.reason === 'paywall' &&
      /purchase or sign-up/.test(error.message);
    // App code has the page, as in the queue. The account window may be showing while the page is
    // scrolled: that is a window for watching, not one a person opened to browse in.
    views.on({ controlled: () => true });
    try {
      await assert.rejects(pull(site.mech17, '1701.1'), stopped);
    } finally {
      views.on({ controlled: () => false });
    }
    // The purchase page itself was never asked for, and the page left behind is not kept.
    assert.deepEqual(pages.state.requests.slice(before), [site.mech17]);
    assert.equal(ctx.driver.pageAge(ctx.accountId), Infinity);
    assert.equal(views.currentUrl(ctx.accountId).split('#')[0], chapterUrl);
    // The next page loads clean: the refusal belonged to the page that tried it.
    const { tree } = await pull(site.mech1, '101.1');
    assert.equal(tree.blocks[0].marker, '101.1');
    assert.equal(views.refused(ctx.accountId), undefined);
  },
);

check(
  'stops: "too many requests" with no page at all is still a slow-down, never a network fault',
  async () => {
    const chapterUrl = site.origin + site.mech19;
    await assert.rejects(
      adapter.openSection(ctx, { url: chapterUrl, chapterUrl, confidence: 'exact_pattern' }, {}),
      (error) => error instanceof BlockedError && error.reason === 'rate_limited',
    );
    ctx.driver.invalidate(ctx.accountId);
  },
);

check(
  'page programs: a page that does not answer is said to be that, not a network fault or a page without the text',
  async () => {
    await pull(site.mech1, '101.1');
    // A program the page is too busy to answer in time: it keeps the page occupied for a while.
    const started = Date.now();
    const busy = () => {
      const until = Date.now() + 2500;
      while (Date.now() < until);
      return true;
    };
    await assert.rejects(
      views.evaluate(ctx.accountId, busy, [], { timeoutMs: 1000 }),
      (error) =>
        error instanceof PageTimeout &&
        error.name === 'PageTimeout' &&
        /did not answer CodePull within 1 seconds/.test(error.message),
    );
    assert.ok(Date.now() - started < 2400, 'told at the limit, not when the page was free again');
    // The page is itself again afterwards.
    await new Promise((resolve) => setTimeout(resolve, 2000));
    assert.equal(await views.evaluate(ctx.accountId, () => 7), 7);
    // Waiting for something on a page that never answers ends the same way, not with "not there".
    const real = views.evaluate.bind(views);
    try {
      views.evaluate = async () => {
        throw new PageTimeout('The page did not answer CodePull within 20 seconds.');
      };
      await assert.rejects(
        views.waitFor(
          ctx.accountId,
          () => 1,
          [],
          () => false,
          { timeoutMs: 200, pollMs: 50 },
        ),
        (error) => error instanceof PageTimeout,
      );
      // A page that answered, though never with what was waited for, is "not there", as before.
      let calls = 0;
      views.evaluate = async () => {
        if (calls++ === 0) return 1;
        throw new PageTimeout('late');
      };
      assert.equal(
        await views.waitFor(
          ctx.accountId,
          () => 1,
          [],
          () => false,
          { timeoutMs: 200, pollMs: 50 },
        ),
        undefined,
      );
      // So is a document replaced between looks, which is no timeout.
      views.evaluate = async () => {
        throw new Error('The document was replaced.');
      };
      assert.equal(
        await views.waitFor(
          ctx.accountId,
          () => 1,
          [],
          () => false,
          { timeoutMs: 200, pollMs: 50 },
        ),
        undefined,
      );
    } finally {
      views.evaluate = real;
    }
  },
);

check(
  'figures: a section keeps its first sixty pictures and says why the rest are gaps; a whole chapter keeps them all',
  async () => {
    assert.ok(site.MANY_PICTURES > PICTURE_LIMIT.section && site.MANY_PICTURES < PICTURE_LIMIT.chapter);
    const section = await pull(site.mech18, '1801.1');
    const kinds = (tree) => tree.blocks.map((b) => b.type);
    assert.equal(kinds(section.tree).filter((t) => t === 'image').length, PICTURE_LIMIT.section);
    const gaps = section.tree.blocks.filter(
      (b) => b.type === 'gap' && b.reason === 'figure_not_captured',
    );
    assert.equal(gaps.length, site.MANY_PICTURES - PICTURE_LIMIT.section);
    for (const gap of gaps) {
      assert.match(
        gap.detail,
        /this pull holds 62 pictures and CodePull keeps the first 60 of one pull/,
      );
      assert.ok(!/did not draw it/.test(gap.detail), 'no reason that is not true');
    }
    // The pictures kept are the first ones, in order: the gaps close the run.
    const order = kinds(section.tree).filter((t) => t === 'image' || t === 'gap');
    assert.ok(order.slice(0, PICTURE_LIMIT.section).every((t) => t === 'image'));
    assert.equal(section.result.report.checks.V2.ok && section.result.report.checks.V3.ok, true);
    const { context, events } = fresh();
    const chapter = await pull(site.mech18, '18', { scope: { kind: 'chapter' } }, context);
    assert.equal(kinds(chapter.tree).filter((t) => t === 'image').length, site.MANY_PICTURES);
    assert.ok(!chapter.tree.blocks.some((b) => b.type === 'gap'));
    assert.equal(
      chapter.pdf.reduce((n, p) => n + p.images, 0),
      site.MANY_PICTURES,
    );
    // The scroll says what its time depended on.
    const [scroll] = scrolled(events);
    assert.ok(scroll.height > scroll.view && scroll.view > 0, 'page and window heights are logged');
    assert.ok(scroll.allowedSeconds >= 360, 'the time allowed is logged');
    assert.equal(scroll.outOfTime, undefined);
  },
);

// ───────── Running the checks ─────────

app
  .whenReady()
  .then(async () => {
    const driver = new ElectronViewDriver(() => adapter);
    const kv = new Map();
    const pacing = new Pacing(
      { get: (k, f) => (kv.has(k) ? kv.get(k) : f), set: (k, v) => void kv.set(k, v) },
      () => ({
        minDelaySec: 6,
        jitterSec: 0,
        maxPerHour: 120,
        maxPerDay: 600,
        intraChapterDelayMs: 500,
        activeWorkers: 2,
      }),
      { now: () => Date.now(), random: () => 0, sleep: async () => {} },
    );
    const fixtureSite = (pages = site.createSite());
    session
      .fromPartition('persist:acct-fidelity')
      .protocol.handle('https', (request) => fixtureSite.handle(request));
    ctx = { driver: pacedDriver(driver, pacing, () => 'Fixture'), accountId: 'fidelity', log: () => {} };
    views = driver;
    pacer = pacing;
    let failed = 0;
    // CODEPULL_CHECKS=words runs only the checks whose name holds those words.
    const only = process.env.CODEPULL_CHECKS;
    const chosen = checks.filter((c) => !only || c.name.includes(only));
    for (const { name, fn } of chosen) {
      try {
        await fn();
        console.log('ok  ' + name);
      } catch (error) {
        failed++;
        console.error('FAILED  ' + name + '\n' + (error && error.stack ? error.stack : error));
      }
    }
    assert.ok(
      !fixtureSite.state.requests.some((p) => /pricing|sign-up|checkout/.test(p)),
      'no purchase page was requested',
    );
    await driver.closeAll();
    if (failed) throw new Error(failed + ' of ' + chosen.length + ' fidelity checks failed.');
    console.log('Passed ' + chosen.length + ' fidelity checks.');
  })
  .then(
    () => app.exit(0),
    (error) => {
      console.error(error && error.stack ? error.stack : error);
      app.exit(1);
    },
  );
