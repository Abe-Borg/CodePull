import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { zipBundle, type BundleIndex } from '../src/main/zip-bundle';

test('bundle ZIP contains the original files and rejects modified, extra or linked entries', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'codepull-zip-test-'));
  try {
    const folder = path.join(temp, 'bundle'),
      pdfDir = path.join(folder, 'pdf'),
      out = path.join(temp, 'export.zip');
    await fs.mkdir(pdfDir, { recursive: true });
    const archive: BundleIndex = { directories: ['pdf'], files: [] };
    for (const name of [
      'INDEX.md',
      'INDEX.csv',
      'FACTS.md',
      'GAPS.md',
      'manifest.json',
      'pdf/example.pdf',
      'pdf/example.pull.json',
    ]) {
      const data = Buffer.from('original ' + name);
      await fs.writeFile(path.join(folder, name), data);
      archive.files.push({
        name,
        bytes: data.length,
        sha256: createHash('sha256').update(data).digest('hex'),
      });
    }
    await zipBundle(folder, archive, out);
    const originalZip = await fs.readFile(out);
    const actual = await JSZip.loadAsync(originalZip);
    assert.deepEqual(
      Object.keys(actual.files).sort(),
      ['pdf/', ...archive.files.map((f) => f.name)].sort(),
    );
    assert.equal(await actual.file('pdf/example.pdf')!.async('string'), 'original pdf/example.pdf');
    await assert.rejects(zipBundle(folder, archive, path.join(folder, 'inside.zip')), /outside/);
    await fs.writeFile(path.join(pdfDir, 'extra.pdf'), 'extra');
    await assert.rejects(zipBundle(folder, archive, out), /unexpected/);
    await fs.unlink(path.join(pdfDir, 'extra.pdf'));
    await fs.writeFile(path.join(folder, 'INDEX.md'), 'modified INDEX.md');
    await assert.rejects(zipBundle(folder, archive, out), /changed/);
    await fs.writeFile(path.join(folder, 'INDEX.md'), 'original INDEX.md');
    const elsewhere = path.join(temp, 'original-pdf');
    await fs.rename(pdfDir, elsewhere);
    await fs.symlink(elsewhere, pdfDir, process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(zipBundle(folder, archive, out), /linked/i);
    assert.deepEqual(await fs.readFile(out), originalZip);
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
});
