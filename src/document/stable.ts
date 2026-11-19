import { createHash } from 'node:crypto';
import JSZip from 'jszip';

/**
 * The same tree renders to the same bytes, so a checksum says whether a document changed. Two
 * things in a rendered file carry the time it was made, and nothing else in it varies:
 *
 * - Chromium writes the print time into the PDF's information dictionary (CreationDate, ModDate).
 * - The Word file's core properties hold its creation and modification time, and every entry of
 *   its ZIP container carries a date.
 *
 * Neither is code text, and a document holds no dates (rule 4), so both are removed.
 */

const PDF_TIMES = /\/(?:CreationDate|ModDate)\s*\(D:[^)]{0,40}\)/g;

/** Blank the PDF's time entries with spaces. Every byte offset, and so the cross-reference table, holds. */
export function stablePdf(pdf: Buffer): Buffer {
  const text = pdf.toString('latin1');
  const blank = text.replace(PDF_TIMES, (entry) => ' '.repeat(entry.length));
  return blank === text ? pdf : Buffer.from(blank, 'latin1');
}

/** Any fixed instant will do. The ZIP format cannot hold a time before 1980. */
const ZIP_TIME = new Date(Date.UTC(1980, 0, 1, 0, 0, 0));
const CORE = 'docProps/core.xml';
const coreTimes = /<dcterms:(created|modified)\b[^>]*>[^<]*<\/dcterms:\1>/g;

/** Drop the Word file's own times and give every ZIP entry the same date. */
export async function stableDocx(docx: Buffer): Promise<Buffer> {
  const zip = await JSZip.loadAsync(docx);
  const core = zip.file(CORE);
  if (core) zip.file(CORE, (await core.async('string')).replace(coreTimes, ''));
  for (const entry of Object.values(zip.files)) entry.date = ZIP_TIME;
  return zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
}

/**
 * A checksum of what a document holds, for comparing it with a copy made before renders were
 * reproducible: the PDF without its time entries, the Word file entry by entry without its times.
 */
export async function contentDigest(kind: 'pdf' | 'docx', bytes: Buffer): Promise<string> {
  const hash = createHash('sha256');
  if (kind === 'pdf') return hash.update(stablePdf(bytes)).digest('hex');
  const zip = await JSZip.loadAsync(bytes);
  for (const name of Object.keys(zip.files).sort()) {
    const entry = zip.files[name]!;
    if (entry.dir) continue;
    let data = await entry.async('nodebuffer');
    if (name === CORE) data = Buffer.from(data.toString('utf8').replace(coreTimes, ''), 'utf8');
    hash.update(name).update('\0').update(createHash('sha256').update(data).digest());
  }
  return hash.digest('hex');
}
