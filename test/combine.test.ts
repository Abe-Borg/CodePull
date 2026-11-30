import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, StandardFonts } from 'pdf-lib';
import {
  combinePdfs,
  contentsHeading,
  contentsHtml,
  contentsPageCount,
  pageTexts,
  verifyCombined,
} from '../src/document/combine';

/** A small PDF whose pages carry the given lines, standing in for a verified section document. */
async function pdfOf(pages: string[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const text of pages) doc.addPage([612, 792]).drawText(text, { x: 72, y: 700, size: 12, font });
  return Buffer.from(await doc.save());
}

test('a bundle PDF holds a contents page, then every section page for page, with bookmarks', async () => {
  const parts = [
    {
      pdf: await pdfOf(['695.3 Sample power page 1', 'Sample power page 2']),
      heading: '§ 695.3 Power Sources',
      code: 'Example Code 2022',
    },
    {
      pdf: await pdfOf(['695.5 Sample transfer page 1']),
      heading: '§ 695.5 Transfer of Power',
      code: 'Example Code 2022',
    },
    {
      pdf: await pdfOf(['903.2 Sample <where> & required']),
      heading: '§ 903.2 Where required <b>',
      code: 'Example Fire Code 2024',
    },
  ];
  const printed: string[] = [];
  const print = async (html: string) => {
    printed.push(html);
    return pdfOf(['Contents']);
  };
  const combined = await combinePdfs(parts, print);
  assert.equal(combined.contentsPages, 1);
  assert.equal(combined.pages, 1 + 2 + 1 + 1);
  assert.deepEqual(combined.starts, [2, 4, 5]);
  await verifyCombined(combined, parts);
  const texts = await pageTexts(combined.bytes);
  assert.deepEqual(texts, [
    'Contents',
    '695.3 Sample power page 1',
    'Sample power page 2',
    '695.5 Sample transfer page 1',
    '903.2 Sample <where> & required',
  ]);
  // The contents page names sections as their documents print them, with the starting pages,
  // escaped, and nothing else: no reasons, dates or sources.
  const html = printed.at(-1)!;
  assert.match(html, /§ 903\.2 Where required &lt;b&gt;/);
  assert.match(html, /<td class="p">5<\/td>/);
  assert.ok(
    !/\breason\b|\bpulled\b|https?:|\d{4}-\d{2}-\d{2}/i.test(html.replace(/@font-face[^}]*\}/g, '')),
  );
  // Bookmarks for the contents page and each section.
  const doc = await PDFDocument.load(combined.bytes);
  const outlines = doc.catalog.lookup(PDFName.of('Outlines'), PDFDict);
  assert.equal(outlines.lookup(PDFName.of('Count'), PDFNumber).asNumber(), 4);
  const titles: string[] = [];
  let item = outlines.lookupMaybe(PDFName.of('First'), PDFDict);
  while (item) {
    titles.push(item.lookup(PDFName.of('Title'), PDFHexString).decodeText());
    item = item.lookupMaybe(PDFName.of('Next'), PDFDict);
  }
  assert.deepEqual(titles, [
    'Contents',
    '§ 695.3 Power Sources · Example Code 2022',
    '§ 695.5 Transfer of Power · Example Code 2022',
    '§ 903.2 Where required <b> · Example Fire Code 2024',
  ]);
  assert.equal(doc.catalog.lookup(PDFName.of('PageMode'), PDFName), PDFName.of('UseOutlines'));
});

test('a combined PDF that differs from a section document by a page is refused', async () => {
  const parts = [{ pdf: await pdfOf(['First section']), heading: '§ 1.1 One', code: 'Code' }];
  const combined = await combinePdfs(parts, async () => pdfOf(['Contents']));
  const tampered = { ...combined, bytes: await pdfOf(['Contents', 'Something else']) };
  await assert.rejects(verifyCombined(tampered, parts), /Page 1 of § 1\.1 One is not the same/);
  const short = { ...combined, bytes: await pdfOf(['Contents']) };
  await assert.rejects(verifyCombined(short, parts), /has 1 pages, not 2/);
  await assert.rejects(
    combinePdfs([], async () => pdfOf(['x'])),
    /no section document/,
  );
});

test('the contents page grows to more pages and the starting pages follow it', async () => {
  const parts = await Promise.all(
    Array.from({ length: 3 }, async (_, i) => ({
      pdf: await pdfOf(['Section ' + i]),
      heading: '§ ' + i,
      code: 'Code',
    })),
  );
  // A contents page that needs two pages for this many rows.
  const combined = await combinePdfs(parts, async () => pdfOf(['Contents 1', 'Contents 2']));
  assert.equal(combined.contentsPages, 2);
  assert.deepEqual(combined.starts, [3, 4, 5]);
  await verifyCombined(combined, parts);
  assert.match(contentsHtml(parts, combined.starts), /<td class="p">3<\/td>/);
});

test('the same sections in the same order give the same combined bytes', async () => {
  const parts = [
    { pdf: await pdfOf(['First section']), heading: '§ 1.1 One', code: 'Code' },
    { pdf: await pdfOf(['Second section']), heading: '§ 1.2 Two', code: 'Code' },
  ];
  // Printing the contents page twice gives the same bytes, as Chromium's does once its two
  // times are removed (src/document/stable.ts).
  const contents = await pdfOf(['Contents']);
  const first = await combinePdfs(parts, async () => contents);
  await new Promise((resolve) => setTimeout(resolve, 1100));
  const second = await combinePdfs(parts, async () => contents);
  assert.ok(first.bytes.equals(second.bytes), 'no time or random value in the combined PDF');
  assert.ok(!/CreationDate|ModDate/.test(first.bytes.toString('latin1')));
});

test('the contents page length is counted from one printing, whatever the order', async () => {
  const parts = [
    { heading: '§ 1.1 One', code: 'Code' },
    { heading: '§ 1.2 Two', code: 'Code' },
  ];
  const printed: string[] = [];
  const count = await contentsPageCount(parts, async (html) => {
    printed.push(html);
    return pdfOf(['Contents 1', 'Contents 2']);
  });
  assert.equal(count, 2);
  assert.equal(printed.length, 1);
  assert.match(printed[0]!, /§ 1\.2 Two/);
  assert.equal(await contentsPageCount([], async () => pdfOf(['x'])), 0);
});

test('the contents page names each section by its whole number', () => {
  const heading = (marker: string, text: string) => ({ marker, text });
  assert.equal(
    contentsHeading(heading('695.4', 'Continuity of Power.'), '695.4', 'section'),
    '§ 695.4 Continuity of Power.',
  );
  // A subsection's heading prints only "(B)".
  assert.equal(
    contentsHeading(heading('(B)', 'Connection Through Means.'), '695.4(B)', 'subsection'),
    '§ 695.4(B) Connection Through Means.',
  );
  assert.equal(
    contentsHeading(heading('Chapter 9', 'Fire Protection Systems'), '9', 'chapter'),
    'Chapter 9 Fire Protection Systems',
  );
  assert.equal(contentsHeading(heading('Appendix A', 'Samples'), 'A', 'chapter'), 'Appendix A Samples');
  assert.equal(contentsHeading(undefined, '9', 'chapter'), 'Chapter 9');
  assert.equal(contentsHeading(undefined, '695', 'article'), 'Article 695');
  assert.equal(contentsHeading(undefined, '695.4', 'custom'), '§ 695.4');
  assert.equal(contentsHeading(heading('§ 1.1', 'One'), '1.1', 'section'), '§ 1.1 One');
});
