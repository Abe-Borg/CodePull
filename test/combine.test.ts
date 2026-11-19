import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, StandardFonts } from 'pdf-lib';
import { combinePdfs, contentsHtml, pageTexts, verifyCombined } from '../src/document/combine';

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
