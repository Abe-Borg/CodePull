// Files written and removed where another program may be holding them, as on Windows: names the
// system keeps for devices, a rename refused for a moment, a document open elsewhere during a wipe.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { removeBestEffort, renameRetrying, wipeDataFolder } from '../src/main/replace';
import { folderName, isDeviceName, notDevice, safeName } from '../src/shared/file-names';

const refusal = (code: string) => Object.assign(Error(code + ': held by another program'), { code });
async function folder(t: TestContext) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codepull-files-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}
const exists = (file: string) =>
  fs.stat(file).then(
    () => true,
    () => false,
  );

test('a name Windows keeps for a device is never used for a file or folder', () => {
  for (const name of [
    'CON',
    'prn',
    'Aux',
    'NUL',
    'com1',
    'COM9',
    'lpt1',
    'LPT9',
    'aux.pdf',
    'Nul.2026.txt',
    'COM3.plans',
  ]) {
    assert.equal(isDeviceName(name), true, name);
    assert.equal(safeName(name), '_' + name, name);
    assert.equal(isDeviceName(safeName(name)), false, name);
  }
  // Only the whole name before the first dot is a device.
  for (const name of ['Aux-power', 'console', 'com10', 'lpt', 'nullable', 'contents', 'a.con', 'COM'])
    assert.equal(safeName(name), name, name);
  // What safeName did before still holds.
  assert.equal(
    safeName('Whole code: Example Building Code 2021'),
    'Whole-code-Example-Building-Code-2021',
  );
  assert.equal(safeName('695.4(B)'), '695.4(B)');
  assert.equal(safeName('...'), 'pull');
  assert.equal(safeName('notes. '), 'notes');
  assert.equal(safeName('x'.repeat(300)).length, 100);
  // A device name left once the trailing dot is dropped is one all the same.
  assert.equal(safeName('aux.'), '_aux');
  assert.equal(notDevice('Combined'), 'Combined');
  assert.equal(notDevice('AUX'), '_AUX');
  // The folder of a combined PDF is named by what the user typed, less a leading dot or hyphen.
  assert.equal(folderName('Fire pump sections', 'Combined'), 'Fire-pump-sections');
  assert.equal(folderName('...', 'Combined'), 'pull', 'nothing usable in it: the name any file gets');
  // Dropping the lead must not uncover a device name.
  for (const typed of ['AUX', '-NUL', '.con', '#aux', '..COM1.2026'])
    assert.equal(isDeviceName(folderName(typed, 'Combined')), false, typed);
  assert.equal(folderName('#aux', 'Combined'), '_aux');
});

test('a rename refused while another program holds the folder is tried again, and then succeeds', async (t) => {
  const dir = await folder(t);
  for (const code of ['EPERM', 'EBUSY', 'EACCES']) {
    const from = path.join(dir, '.tmp-' + code),
      to = path.join(dir, 'done-' + code);
    await fs.mkdir(from);
    await fs.writeFile(path.join(from, 'INDEX.md'), 'written a moment ago');
    let tries = 0;
    const waits: number[] = [];
    await renameRetrying(from, to, {
      rename: async (a, b) => {
        if (++tries <= 3) throw refusal(code);
        await fs.rename(a, b);
      },
      wait: async (ms) => void waits.push(ms),
    });
    assert.equal(tries, 4, code);
    assert.deepEqual(waits, [50, 100, 200], 'each wait is longer than the last');
    assert.equal(await fs.readFile(path.join(to, 'INDEX.md'), 'utf8'), 'written a moment ago');
  }
});

test('a rename that stays refused, or fails for another reason, is reported as it came', async () => {
  // A hold that does not end: tried for about five seconds, then the refusal itself.
  let waited = 0,
    tries = 0;
  await assert.rejects(
    renameRetrying('a', 'b', {
      rename: async () => {
        tries++;
        throw refusal('EBUSY');
      },
      wait: async (ms) => void (waited += ms),
    }),
    { code: 'EBUSY' },
  );
  assert.ok(waited >= 5000 && waited < 6000, 'waited ' + waited + ' ms in all');
  assert.ok(tries > 10);
  // Anything else is not a hold: no second try.
  tries = 0;
  await assert.rejects(
    renameRetrying('a', 'b', {
      rename: async () => {
        tries++;
        throw refusal('ENOTEMPTY');
      },
      wait: async () => assert.fail('no wait for an error that is not a hold'),
    }),
    { code: 'ENOTEMPTY' },
  );
  assert.equal(tries, 1);
  // A shorter patience is honoured.
  waited = 0;
  await assert.rejects(
    renameRetrying('a', 'b', {
      forMs: 100,
      rename: async () => {
        throw refusal('EPERM');
      },
      wait: async (ms) => void (waited += ms),
    }),
    { code: 'EPERM' },
  );
  assert.equal(waited, 150);
});

test('a removal that cannot finish says so and never throws', async (t) => {
  const dir = await folder(t);
  const target = path.join(dir, 'documents');
  await fs.mkdir(path.join(target, '2026'), { recursive: true });
  await fs.writeFile(path.join(target, '2026', 'section.pdf'), 'invented');
  const options: object[] = [];
  assert.equal(
    await removeBestEffort(target, async (_path, given) => {
      options.push(given ?? {});
      throw refusal('EBUSY');
    }),
    false,
  );
  assert.deepEqual(
    options,
    [{ recursive: true, force: true, maxRetries: 5, retryDelay: 200 }],
    'Node itself tries again for a few seconds',
  );
  assert.equal(await exists(target), true);
  assert.equal(await removeBestEffort(target), true);
  assert.equal(await exists(target), false);
  assert.equal(await removeBestEffort(target), true, 'already gone is gone');
});

test('wiping the data folder removes the database first, and a document held open never keeps it', async (t) => {
  const dir = await folder(t);
  const write = async (name: string) => {
    await fs.mkdir(path.dirname(path.join(dir, name)), { recursive: true });
    await fs.writeFile(path.join(dir, name), 'invented');
  };
  for (const name of [
    'app.db',
    'app.db-wal',
    'app.db-shm',
    'app.db.bak-3',
    'app.db.bak-8',
    'artifacts/2026/pull-one/section.docx',
    'artifacts/2026/pull-two/section.pdf',
    'Partitions/acct-1/Cookies',
    'anthropic-key.bin',
  ])
    await write(name);
  const order: string[] = [];
  // A word processor has a document of the library open: the folder cannot be removed.
  const left = await wipeDataFolder(dir, {
    afterDatabase: () => {
      order.push('key and passwords');
      throw Error('even a failure here does not stop the rest');
    },
    rm: async (target, options) => {
      const name = path.relative(dir, String(target));
      order.push(name);
      if (name === 'artifacts') throw refusal('EBUSY');
      await fs.rm(target, options);
    },
  });
  assert.deepEqual(left, ['artifacts'], 'what is left is named, not thrown');
  assert.deepEqual(
    order,
    [
      'app.db',
      'app.db-shm',
      'app.db-wal',
      'app.db.bak-3',
      'app.db.bak-8',
      'key and passwords',
      'artifacts',
    ],
    'the database and its copies go before anything that may be held',
  );
  assert.deepEqual((await fs.readdir(dir)).sort(), ['Partitions', 'anthropic-key.bin', 'artifacts']);
  // Nothing holds it now: everything of the library goes.
  assert.deepEqual(await wipeDataFolder(dir), []);
  assert.deepEqual((await fs.readdir(dir)).sort(), ['Partitions', 'anthropic-key.bin']);
  assert.deepEqual(await wipeDataFolder(path.join(dir, 'missing')), [], 'no folder, nothing to do');
});
