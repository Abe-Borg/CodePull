import { PDFDocument, PDFHexString, PDFName, type PDFRef } from 'pdf-lib';
import { documentFonts, escapeHtml } from './html';

/** One section document in a combined PDF, exactly as it was verified. */
export interface CombinedPart {
  pdf: Buffer;
  /** The section's number and printed heading, e.g. "§ 695.5 Fire Pump Power". Code text. */
  heading: string;
  /** The code it is from, as printed in its header line. */
  code: string;
}
export interface Combined {
  bytes: Buffer;
  pages: number;
  contentsPages: number;
  /** The page of this file on which each part starts, counted from 1. */
  starts: number[];
}

/**
 * How the contents page names a section: its number, then its heading as printed. A subsection's
 * heading prints only its own designation, "(B)", so it is named by its full number; a chapter,
 * article or appendix heading names itself ("Chapter 9 …"). Everything else gets "§".
 */
export function contentsHeading(
  printed: { marker: string; text: string } | undefined,
  section: string,
  scope: string,
): string {
  const marker = printed?.marker.trim() ?? '';
  const number = !marker || (marker.startsWith('(') && section.endsWith(marker)) ? section : marker;
  const label = /^(?:(?:Section|Article|Chapter|Appendix|Annex)\b|§)/i.test(number)
    ? number
    : number === section && (scope === 'chapter' || scope === 'article')
      ? (scope === 'chapter' ? 'Chapter ' : 'Article ') + number
      : '§ ' + number;
  return (label + ' ' + (printed?.text.trim() ?? '')).trim();
}

/**
 * The contents page CodePull adds in front. It lists only what the documents already print:
 * section numbers, headings and code names, with the page each starts on. No reasons, dates or
 * sources (R4); those stay in INDEX.md and the .pull.json files.
 */
export function contentsHtml(parts: Pick<CombinedPart, 'heading' | 'code'>[], starts: number[]): string {
  const rows = parts
    .map(
      (part, i) =>
        `<tr><td class="n">${i + 1}</td><td>${escapeHtml(part.heading)}<div class="code">${escapeHtml(part.code)}</div></td><td class="p">${starts[i] ?? ''}</td></tr>`,
    )
    .join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Contents</title><style>
${documentFonts()}
@page { size:Letter; margin:0.9in 1in }
body{font:10pt/1.5 "Open Sans","DejaVu Sans",sans-serif;color:#2b2f36}
h1{font-size:14pt;margin:0 0 4px} p{font-size:8.5pt;color:#7a838d;margin:0 0 14px}
table{width:100%;border-collapse:collapse} td{padding:6px 4px;border-bottom:1px solid #e3e7eb;vertical-align:top}
td.n{width:28px;color:#7a838d} td.p{width:44px;text-align:right} .code{font-size:8.5pt;color:#7a838d}
tr{break-inside:avoid}
</style></head><body><h1>Contents</h1><p>Page numbers below count the pages of this file. Each section keeps its own page numbers.</p>
<table>${rows}</table></body></html>`;
}

/** Bookmarks: one for the contents page, one for each section. */
function addOutline(doc: PDFDocument, entries: { title: string; page: number }[]) {
  const context = doc.context;
  const root = context.nextRef();
  const refs: PDFRef[] = entries.map(() => context.nextRef());
  const pages = doc.getPages();
  entries.forEach((entry, i) => {
    context.assign(
      refs[i]!,
      context.obj({
        Title: PDFHexString.fromText(entry.title),
        Parent: root,
        Dest: [pages[entry.page - 1]!.ref, 'XYZ', null, null, null],
        ...(i > 0 ? { Prev: refs[i - 1]! } : {}),
        ...(i < refs.length - 1 ? { Next: refs[i + 1]! } : {}),
      }),
    );
  });
  context.assign(
    root,
    context.obj({ Type: 'Outlines', First: refs[0]!, Last: refs[refs.length - 1]!, Count: refs.length }),
  );
  doc.catalog.set(PDFName.of('Outlines'), root);
  doc.catalog.set(PDFName.of('PageMode'), PDFName.of('UseOutlines'));
}

/**
 * How many pages the contents page takes for these sections in this order. Its rows are never
 * split across pages, so the same sections in another order can take a different number.
 */
export async function contentsPageCount(
  parts: Pick<CombinedPart, 'heading' | 'code'>[],
  print: (html: string) => Promise<Buffer>,
): Promise<number> {
  if (!parts.length) return 0;
  const starts = parts.map((_, i) => i + 2);
  return (await PDFDocument.load(await print(contentsHtml(parts, starts)))).getPageCount();
}

/**
 * One PDF: the contents page, then every section's verified PDF page for page, unchanged.
 * `print` renders the contents page; it is called again if the page numbers change its length.
 */
export async function combinePdfs(
  parts: CombinedPart[],
  print: (html: string) => Promise<Buffer>,
): Promise<Combined> {
  if (!parts.length) throw Error('There is no section document to combine.');
  const sources = await Promise.all(parts.map((p) => PDFDocument.load(p.pdf)));
  const counts = sources.map((d) => d.getPageCount());
  const startsAfter = (contentsPages: number) => {
    let next = contentsPages + 1;
    return counts.map((count) => {
      const start = next;
      next += count;
      return start;
    });
  };
  // The contents page's own length decides where the sections start. Settle it in two passes.
  let contents = await PDFDocument.load(await print(contentsHtml(parts, startsAfter(1))));
  let starts = startsAfter(contents.getPageCount());
  if (contents.getPageCount() !== 1) {
    contents = await PDFDocument.load(await print(contentsHtml(parts, starts)));
    if (startsAfter(contents.getPageCount()).join() !== starts.join())
      throw Error('The contents page did not settle on a length.');
  }
  // No creation time: the same sections in the same order give the same bytes.
  const out = await PDFDocument.create({ updateMetadata: false });
  out.setTitle('Contents and sections');
  out.setCreator('CodePull');
  out.setProducer('CodePull');
  for (const page of await out.copyPages(contents, contents.getPageIndices())) out.addPage(page);
  for (const source of sources)
    for (const page of await out.copyPages(source, source.getPageIndices())) out.addPage(page);
  addOutline(out, [
    { title: 'Contents', page: 1 },
    ...parts.map((part, i) => ({ title: part.heading + ' · ' + part.code, page: starts[i]! })),
  ]);
  const bytes = Buffer.from(await out.save({ useObjectStreams: false }));
  return { bytes, pages: out.getPageCount(), contentsPages: contents.getPageCount(), starts };
}

/** The text of every page, one string per page. */
export async function pageTexts(bytes: Buffer): Promise<string[]> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, verbosity: 0 });
  const pdf = await task.promise;
  try {
    const texts: string[] = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const content = await (await pdf.getPage(n)).getTextContent();
      texts.push(
        content.items
          .map((item) => ('str' in item ? item.str : ''))
          .join('')
          .replace(/\s+/g, ' ')
          .trim(),
      );
    }
    return texts;
  } finally {
    await task.destroy();
  }
}

/**
 * The combined file holds every section page for page, in order, with the text each page had in
 * its own verified PDF. Throws on the first page that differs.
 */
export async function verifyCombined(combined: Combined, parts: CombinedPart[]) {
  const all = await pageTexts(combined.bytes);
  const expected =
    combined.contentsPages + (await Promise.all(parts.map((p) => pageTexts(p.pdf)))).flat().length;
  if (all.length !== expected) throw Error(`The combined PDF has ${all.length} pages, not ${expected}.`);
  for (const [i, part] of parts.entries()) {
    const own = await pageTexts(part.pdf);
    own.forEach((text, page) => {
      if (all[combined.starts[i]! - 1 + page] !== text)
        throw Error(`Page ${page + 1} of ${part.heading} is not the same in the combined PDF.`);
    });
  }
}
