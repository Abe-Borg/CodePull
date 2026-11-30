import { createHash } from 'node:crypto';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { renameRetrying } from '../main/replace';
import { treeToHtml, type TreeImages } from './html';
import { renderDocx } from './word';
import { stablePdf } from './stable';
import { type SectionTree, validateTree } from './tree';
import {
  VerificationError,
  type ReviewPictures,
  type DocumentLayout,
  type VerifyInput,
  verifyDocx,
  verifyPdf,
  verifySource,
} from './verify';

export * from './tree';
export * from './verify';
export * from './references';
export { stablePdf, stableDocx, contentDigest } from './stable';
export { treeToHtml, renderDocx };

export const sampleFile = 'field-recording-210.7';

/** The source transcript and structure are separate fixtures. Keep older, user-supplied samples readable. */
export async function loadReference(
  referenceDir: string,
): Promise<{ tree: SectionTree; rawLines: string[] }> {
  const current = existsSync(path.join(referenceDir, sampleFile + '.tree.json'));
  const prefix = path.join(referenceDir, current ? sampleFile : 'example-cec2022-695.3');
  const [json, spec] = await Promise.all([
    readFile(prefix + '.tree.json', 'utf8'),
    readFile(prefix + '.spec.txt', 'utf8'),
  ]);
  const fixture = JSON.parse(json);
  const rows = spec.split(/\r?\n/).filter((row) => row.trim());
  const header = rows.shift();
  if (header !== 'HDR ' + fixture.meta.headerLine) throw new Error('Reference header mismatch.');
  const tree = validateTree({
    ...fixture,
    meta: current
      ? { ...fixture.meta, pulledAt: new Date().toISOString() }
      : {
          headerLine: fixture.meta.headerLine,
          codeTitle: 'California Electrical Code 2022',
          jurisdiction: 'california',
          codeId: 'ca-electric-code-2022',
          edition: '2022',
          chapterLabel: 'Chapter 6',
          articleLabel: 'Article 695 Fire Pumps',
          targetCanonical: '695.3',
          scope: { kind: 'section' },
          sourceUrl: 'reference:example-cec2022-695.3.spec.txt',
          pulledAt: new Date().toISOString(),
          extractorVersion: 'bundled-reference@1',
          heuristicsUsed: [
            'Bundled reference imported locally. Original pull time and adoption banner were not recorded.',
            'Amendment italics follow the legacy reference.',
          ],
        },
  });
  const rawLines = rows.map((row) => {
    if (!/^(?:H[234]|P|LP|T|LI2?|NOTE|EXC) /.test(row)) throw new Error('Unsupported reference line.');
    return row.slice(row.indexOf(' ') + 1);
  });
  return { tree, rawLines };
}

/** Below this a wide table is not shrunk further: it is printed on a landscape page instead. */
export const TABLE_SCALE_FLOOR = 0.7;
/**
 * Runs in CodePull's own print page, before printing. A table wider than its column has its text
 * set smaller until it fits, judged from the widths its columns take in the laid-out page. Below
 * the floor it is moved to a landscape page and fitted to that width. Nothing is clipped.
 */
const FIT_TABLES = `(() => {
  // Letter, less the margins, in CSS px: 6.5 in by 9.2 in upright, 9 in by 6.7 in on its side.
  const floor = ${TABLE_SCALE_FLOOR}, landscape = 864, tall = { upright: 883, side: 643 };
  const out = {};
  for (const table of document.querySelectorAll('table[data-table]')) {
    const box = table.parentElement;
    const wide = () => table.getBoundingClientRect().width;
    const fit = (width) => {
      table.style.fontSize = '';
      let scale = 1;
      for (let i = 0; i < 16 && wide() > width + 0.5; i++) {
        scale = Math.max(0.25, scale * (width / wide()) * 0.98);
        table.style.fontSize = (10 * scale).toFixed(2) + 'pt';
      }
      return Math.round(scale * 1000) / 1000;
    };
    let scale = 1, side = false;
    if (wide() > box.clientWidth + 0.5) {
      scale = fit(box.clientWidth);
      if (scale < floor) {
        const indent = parseFloat(getComputedStyle(box).marginLeft) || 0;
        box.style.width = landscape - indent + 'px';
        scale = fit(landscape - indent);
        side = true;
      }
    }
    // A table no taller than half a page is kept whole: it moves to the next page rather than
    // split. A longer one may split, and repeats its header rows on each page it reaches.
    const whole = box.getBoundingClientRect().height <= (side ? tall.side : tall.upright) / 2;
    if (side) {
      box.style.width = '';
      box.classList.add('wide');
    }
    if (whole) box.classList.add('whole');
    if (scale < 1 || side || whole)
      out[table.dataset.table] = { scale, landscape: side, ...(whole && { whole: true }) };
  }
  return out;
})()`;

/** Print a page CodePull made itself, such as a bundle's contents page, to PDF. */
export async function printPage(html: string, directory: string): Promise<Buffer> {
  return (await printHtml(html, directory)).pdf;
}
async function printHtml(
  html: string,
  directory: string,
): Promise<{ pdf: Buffer; layout: DocumentLayout }> {
  const { BrowserWindow, session } = require('electron') as typeof import('electron');
  const temp = path.join(directory, 'print.html');
  await writeFile(temp, html, { encoding: 'utf8', mode: 0o600 });
  // One in-memory profile for every document. It holds no site session and reaches no network.
  const profile = session.fromPartition('codepull-documents');
  profile.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      session: profile,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      webviewTag: false,
      backgroundThrottling: false,
      devTools: false,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  try {
    await win.loadFile(temp);
    // The page number's font is used only in the page margin, which is laid out at print time.
    // Load it first, or the first document of a session can print without its page numbers.
    await win.webContents.executeJavaScript(
      'document.fonts.load(\'8.5pt "DejaVu Sans"\', "0123456789").then(() => document.fonts.ready).then(() => true)',
    );
    const tables = (await win.webContents.executeJavaScript(FIT_TABLES)) as DocumentLayout['tables'];
    // The same page prints to the same bytes: the print time is blanked.
    const pdf = stablePdf(
      await win.webContents.printToPDF({
        pageSize: 'Letter',
        preferCSSPageSize: true,
        printBackground: true,
        displayHeaderFooter: false,
      }),
    );
    return { pdf, layout: { tables } };
  } finally {
    win.destroy();
    await rm(temp, { force: true });
  }
}

/** Publish the directory in one rename, only after both final byte streams and the source agree. */
/** The image blocks whose picture is missing or does not match its checksum. */
function missingPictures(tree: SectionTree, images: TreeImages = {}): string[] {
  return tree.blocks
    .filter(
      (b) =>
        b.type === 'image' &&
        (!images[b.sha256] || createHash('sha256').update(images[b.sha256]!).digest('hex') !== b.sha256),
    )
    .map((b) => b.id);
}

export async function writeVerifiedArtifacts(
  input: VerifyInput & { outputDir: string; images?: TreeImages; review?: ReviewPictures },
) {
  const tree = validateTree(input.tree);
  const report = verifySource({ ...input, tree });
  // A figure kept as a picture must have its picture: it is never dropped without trace.
  const missing = missingPictures(tree, input.images);
  if (missing.length) {
    report.checks.V7 = { ok: false, details: { missingImages: missing } };
    report.status = 'failed';
  }
  if (report.status === 'failed') throw new VerificationError(report);
  // V9: pictures of the flagged blocks' source regions, kept in the library for the reviewer.
  // Only the two counts enter the report; the pictures never do.
  if (input.review?.flagged) {
    const details = { flagged: input.review.flagged, kept: input.review.kept };
    report.checks.V9 = details.kept ? { ok: true, details } : { ok: true, skipped: true, details };
  }
  const images = input.images ?? {};
  const destination = path.resolve(input.outputDir);
  await mkdir(path.dirname(destination), { recursive: true });
  const staging = await mkdtemp(path.join(path.dirname(destination), '.codepull-'));
  try {
    const html = treeToHtml(tree, { includeAdoptionTable: input.includeAdoptionTable, images });
    // Word follows the PDF's layout: the same scale for a wide table, the same landscape page.
    const { pdf, layout } = await printHtml(html, staging);
    const docx = await renderDocx(tree, input.includeAdoptionTable, layout, images);
    if (Object.keys(layout.tables).length) report.layout = layout;
    const [pdfCheck, wordCheck] = await Promise.all([
      verifyPdf(pdf, tree, input.includeAdoptionTable),
      verifyDocx(docx, tree, input.includeAdoptionTable),
    ]);
    report.checks.V2 = { ok: pdfCheck.ok, details: pdfCheck.details };
    report.checks.V3 = { ok: wordCheck.ok, details: wordCheck.details };
    report.stats.pdfPages = pdfCheck.pageCount;
    report.stats.docxParagraphs = wordCheck.paragraphCount;
    if (!pdfCheck.ok || !wordCheck.ok) {
      report.status = 'failed';
      throw new VerificationError(report);
    }
    const files = {
      pdfPath: 'section.pdf',
      docxPath: 'section.docx',
      treePath: 'section.tree.json',
      rawPath: 'source-lines.json',
      reportPath: 'verification.json',
    };
    const artifacts: [string, string | Buffer][] = [
      [files.pdfPath, pdf],
      [files.docxPath, docx],
      [files.treePath, JSON.stringify(tree, null, 2)],
      [files.rawPath, JSON.stringify(input.rawLines, null, 2)],
      [files.reportPath, JSON.stringify(report, null, 2)],
    ];
    // The pictures live beside the tree, named by their checksum.
    const pictures = [...new Set(tree.blocks.flatMap((b) => (b.type === 'image' ? [b.sha256] : [])))];
    if (pictures.length) await mkdir(path.join(staging, 'images'));
    for (const sha256 of pictures)
      artifacts.push([path.join('images', sha256 + '.png'), images[sha256]!]);
    // Sequential writes ensure all handles close before deleting staging after a filesystem failure.
    for (const [name, data] of artifacts)
      await writeFile(path.join(staging, name), data, { mode: 0o600 });
    // Antivirus or a sync client may hold a file of a folder written a moment ago. On Windows
    // that refuses the rename, and the whole pull would be lost for it: it is tried again.
    await renameRetrying(staging, destination);
    return {
      pdfPath: path.join(destination, files.pdfPath),
      docxPath: path.join(destination, files.docxPath),
      treePath: path.join(destination, files.treePath),
      rawPath: path.join(destination, files.rawPath),
      reportPath: path.join(destination, files.reportPath),
      report,
    };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
