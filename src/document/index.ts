import path from 'node:path';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { treeToHtml } from './html';
import { renderDocx } from './word';
import { type SectionTree, validateTree } from './tree';
import { VerificationError, type VerifyInput, verifyDocx, verifyPdf, verifySource } from './verify';

export * from './tree';
export * from './verify';
export * from './references';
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

/** Print a page CodePull made itself, such as a bundle's contents page, to PDF. */
export function printPage(html: string, directory: string): Promise<Buffer> {
  return printHtml(html, directory);
}
async function printHtml(html: string, directory: string): Promise<Buffer> {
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
    return await win.webContents.printToPDF({
      pageSize: 'Letter',
      preferCSSPageSize: true,
      printBackground: true,
      displayHeaderFooter: false,
    });
  } finally {
    win.destroy();
    await rm(temp, { force: true });
  }
}

/** Publish the directory in one rename, only after both final byte streams and the source agree. */
export async function writeVerifiedArtifacts(input: VerifyInput & { outputDir: string }) {
  const tree = validateTree(input.tree);
  const report = verifySource({ ...input, tree });
  if (report.status === 'failed') throw new VerificationError(report);
  const destination = path.resolve(input.outputDir);
  await mkdir(path.dirname(destination), { recursive: true });
  const staging = await mkdtemp(path.join(path.dirname(destination), '.codepull-'));
  try {
    const html = treeToHtml(tree, { includeAdoptionTable: input.includeAdoptionTable });
    const [pdf, docx] = await Promise.all([
      printHtml(html, staging),
      renderDocx(tree, input.includeAdoptionTable),
    ]);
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
    // Sequential writes ensure all handles close before deleting staging after a filesystem failure.
    for (const [name, data] of artifacts)
      await writeFile(path.join(staging, name), data, { mode: 0o600 });
    await rename(staging, destination);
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
