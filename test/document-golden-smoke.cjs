// Run with the pinned Electron binary after compiling the main process.
const { app } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { loadReference, writeVerifiedArtifacts, verifyPdf } = require('../dist/document');

async function smoke() {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'codepull-golden-'));
  app.setPath('userData', path.join(tmp, 'profile'));
  // Printing a hidden window is normal app behavior. Keep the process alive between documents.
  app.on('window-all-closed', () => {});
  try {
    await app.whenReady();
    const reference = await loadReference(path.resolve(__dirname, '../reference'));
    const outputDir = process.env.CODEPULL_GOLDEN_OUT || path.join(tmp, 'reference');
    const options = { accountLabel: 'Bundled reference', appVersion: 'smoke', boundaryConfirmed: true };
    const result = await writeVerifiedArtifacts({ ...reference, ...options, outputDir });
    assert.ok(result.report.stats.pdfPages >= 3 && result.report.stats.pdfPages <= 5);
    assert.equal(result.report.checks.V2.ok, true);
    assert.equal(result.report.checks.V3.ok, true);
    const missingBlock = structuredClone(reference.tree);
    missingBlock.blocks.pop();
    assert.equal(
      (await verifyPdf(await fs.readFile(result.pdfPath), missingBlock)).ok,
      false,
      'Unexpected printed text must fail',
    );

    const body = {
      id: 'p',
      depth: 1,
      type: 'paragraph',
      variant: 'titled',
      marker: '(a)',
      title: 'Title',
      titleTerminator: '.',
      text: 'Certified office fi fl ffi “½” § ° < & >.',
      spans: [
        { start: 0, end: 9, marks: ['i'] },
        { start: 6, end: 12, marks: ['b'] },
      ],
    };
    const unbroken = 'AB12CD'.repeat(32);
    const mixed = {
      ...reference.tree,
      blocks: [
        reference.tree.blocks[0],
        body,
        { id: 'identifier', depth: 0, type: 'paragraph', variant: 'body', text: unbroken, spans: [] },
        {
          id: 'li',
          depth: 1,
          type: 'list_item',
          level: 1,
          marker: '(1)',
          text: 'A literal marker.',
          spans: [],
        },
        {
          id: 'table',
          depth: 0,
          type: 'table',
          caption: 'Example',
          header: [[{ text: 'Left' }, { text: 'Right' }]],
          rows: [[{ text: 'Steel' }, { text: 'Timber' }]],
        },
        {
          id: 'gap',
          depth: 0,
          type: 'gap',
          reason: 'skipped_by_request',
          detail: 'Private reason never printed.',
        },
      ],
    };
    const rawLines = [
      reference.rawLines[0],
      '(a) Title. Certified office fi fl ffi “½” § ° < & >.',
      unbroken,
      '(1) A literal marker.',
      'Example',
      'Left Right',
      'Steel Timber',
    ];
    const mixedResult = await writeVerifiedArtifacts({
      tree: mixed,
      rawLines,
      ...options,
      outputDir: path.join(tmp, 'mixed'),
    });
    assert.equal(mixedResult.report.stats.gaps, 1);
    console.log(
      'Verified original reference and mixed-format exports (' +
        result.report.stats.pdfPages +
        ' reference PDF pages).',
    );
  } finally {
    // Electron holds the isolated profile until the process exits. Cleanup of temporary profile files is best effort.
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}
smoke().then(
  () => app.exit(0),
  (error) => {
    console.error(error.message);
    if (error.report) console.error(JSON.stringify(error.report.checks));
    else console.error(error.stack);
    app.exit(1);
  },
);
