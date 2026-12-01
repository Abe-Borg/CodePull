// The library on disk: what is saved, what is refused, what is made again. Rendering and printing
// need the app's own browser, so these tests give the library a renderer that writes plain files.
// Everything else is the real thing: the store on a temporary database, the files in a temporary
// folder.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import JSZip from 'jszip';
import { Store, now } from '../src/db/store';
import type { SectionTree, VerifyReport } from '../src/document';
import { Library, ShorterCapture, type Capture } from '../src/main/library';
import type { Plan, Target } from '../src/shared/bridge';
import { BlockedError } from '../src/sites/adapter';

const target: Target = {
  jurisdiction: 'california',
  codeId: 'sample-code',
  edition: '2025',
  section: '5',
  scope: 'chapter',
  textBasis: 'jurisdiction_adopted',
};
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

type Render = NonNullable<ConstructorParameters<typeof Library>[3]>;
type RenderInput = Parameters<Render>[0];

/** Writes what the real renderer writes, as plain files. The same input gives the same bytes. */
function renderer(seen: RenderInput[]): Render {
  return async (input) => {
    seen.push(input);
    await fs.mkdir(input.outputDir, { recursive: true });
    const words =
      input.rawLines.join('\n') + (input.includeAdoptionTable ? '\nwith the adoption table' : '');
    const word = new JSZip();
    word.file('word/document.xml', words, { date: new Date(Date.UTC(1980, 0, 1)) });
    const report: VerifyReport = {
      status: 'verified',
      checks: Object.fromEntries(
        ['V1', 'V2', 'V3', 'V4', 'V5', 'V6', 'V7', 'V8', 'V9'].map((id) => [id, { ok: true }]),
      ) as VerifyReport['checks'],
      warnings: [],
      stats: { rawLines: input.rawLines.length, blocks: input.tree.blocks.length, gaps: 0, pdfPages: 1 },
      at: '2026-01-01T00:00:00.000Z',
      verifierVersion: 'test',
    };
    const files = {
      pdfPath: ['section.pdf', Buffer.from('%PDF invented\n' + words)],
      docxPath: ['section.docx', await word.generateAsync({ type: 'nodebuffer' })],
      treePath: ['section.tree.json', JSON.stringify(input.tree)],
      rawPath: ['source-lines.json', JSON.stringify(input.rawLines)],
      reportPath: ['verification.json', JSON.stringify(report)],
    } as const;
    for (const [name, data] of Object.values(files))
      await fs.writeFile(path.join(input.outputDir, name), data);
    return {
      ...(Object.fromEntries(
        Object.entries(files).map(([key, [name]]) => [key, path.join(input.outputDir, name)]),
      ) as Record<keyof typeof files, string>),
      report,
    };
  };
}

/** A capture of `count` invented lines: a heading and one paragraph for each further line. */
function capture(count: number, t: Target = target): Capture {
  const marker = t.scope === 'chapter' ? 'Chapter ' + t.section : t.section;
  const rawLines = [
    marker + ' Invented Heading',
    ...Array.from({ length: count - 1 }, (_, i) => 'Invented provision number ' + (i + 1) + '.'),
  ];
  const tree: SectionTree = {
    schemaVersion: 1,
    meta: {
      codeTitle: 'Example Code ' + t.edition,
      headerLine: 'Example Code ' + t.edition,
      jurisdiction: t.jurisdiction,
      codeId: t.codeId,
      edition: t.edition,
      targetCanonical: t.section,
      scope: t.scope === 'chapter' ? { kind: 'chapter' } : { kind: 'section' },
      pulledAt: now(),
      extractorVersion: 'reader@1',
      sourceUrl: 'https://up.codes/viewer/california/sample-code/chapter/5/invented',
      heuristicsUsed: [],
    },
    blocks: rawLines.map((text, i) =>
      i
        ? { id: 'b' + i, type: 'paragraph', variant: 'body', text, spans: [], depth: 1 }
        : { id: 'b0', type: 'heading', marker, text: 'Invented Heading', spans: [], depth: 0 },
    ),
  };
  return { tree, rawLines, boundaryConfirmed: true };
}

function setup(t: TestContext) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codepull-library-'));
  const store = new Store(path.join(dir, 'app.db'), path.resolve('src/db/migrations'));
  const root = path.join(dir, 'artifacts');
  const seen: RenderInput[] = [];
  const library = new Library(store, root, 'test', renderer(seen));
  const account = store.addAccount('Engineering');
  t.after(() => {
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  /** The pull folders on disk, whatever their year. */
  const folders = () =>
    existsSync(root) ? readdirSync(root).flatMap((year) => readdirSync(path.join(root, year))) : [];
  const save = (c: Capture, options = {}, t2: Target = target) =>
    library.publish(c, t2, account, 'Engineering', false, options);
  return { dir, store, root, library, account, seen, folders, save };
}
const settled = async (check: () => boolean) => {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  return check();
};

test('rule_R3: a capture far shorter than the saved pull is refused and the saved pull is kept', async (t) => {
  const { store, library, account, folders, save } = setup(t);
  const full = await save(capture(40));
  assert.deepEqual(folders(), [full]);

  // The queue reads the same chapter again from a page that had not loaded its text: one line,
  // which passes every check. It must not take the fuller pull's place.
  await assert.rejects(save(capture(1)), (e: unknown) => {
    assert.ok(e instanceof ShorterCapture && e instanceof BlockedError);
    assert.equal(e.reason, 'layout_changed');
    assert.deepEqual([e.lines, e.savedLines], [1, 40]);
    assert.match(e.message, /^The page gave 1 line for Chapter 5, where the saved pull has 40\./);
    assert.match(e.message, /The saved pull was kept\./);
    assert.match(e.message, /capture it by hand: that saves it anyway\.$/);
    return true;
  });
  assert.deepEqual(
    store.pulls().map((p) => p.id),
    [full],
    'the library still holds the fuller pull',
  );
  assert.equal(store.cache(target)!.id, full, 'and reuse still returns it');
  assert.equal(store.pullRow(full).status, 'active');
  assert.deepEqual(folders(), [full], 'the refused capture left no folder');

  // The queue and Claude's save_pull stage first and commit after. The refusal comes from the
  // commit, and the staged folder goes whether or not the caller removes it too.
  const staged = await library.stage(capture(19), target, account, 'Engineering', false);
  assert.ok(existsSync(staged.folder));
  assert.throws(() => library.commit(staged), ShorterCapture);
  assert.ok(await settled(() => !existsSync(staged.folder)), 'removed without the caller asking');
  await Promise.all([library.discard(staged), library.discard(staged)]);
  assert.deepEqual(folders(), [full]);
  assert.equal(store.cache(target)!.id, full);

  // Half as many lines is a shorter section, not an unloaded page: it is saved.
  const half = await save(capture(20));
  assert.equal(store.cache(target)!.id, half);
  assert.equal(store.pullRow(full).status, 'superseded');
});

test('a person capturing by hand saves a short capture, and a short saved pull is no measure', async (t) => {
  const { store, save } = setup(t);
  const full = await save(capture(40));
  await assert.rejects(save(capture(2)), ShorterCapture);
  // The person is looking at the page: what they captured is what the page prints.
  const byHand = await save(capture(2), { byHand: true });
  assert.equal(store.cache(target)!.id, byHand);
  assert.equal(store.pullRow(full).status, 'superseded');

  // A saved pull of a few lines says nothing about how long the next one should be.
  const section: Target = { ...target, section: '40.2', scope: 'section' };
  await save(capture(7, section), {}, section);
  const one = await save(capture(1, section), {}, section);
  assert.equal(store.cache(section)!.id, one);
  // From eight lines on, it does.
  const other: Target = { ...target, section: '40.3', scope: 'section' };
  const eight = await save(capture(8, other), {}, other);
  await assert.rejects(save(capture(3, other), {}, other), /gave 3 lines for § 40\.3.*has 8/);
  assert.equal(store.cache(other)!.id, eight);
  // Another jurisdiction's pull of the same section is another key: it is no measure either.
  const elsewhere: Target = { ...other, jurisdiction: 'nevada' };
  assert.ok(await save(capture(1, elsewhere), {}, elsewhere));
});

test('a capture saved outside the queue records its adapter and follows the adoption-table setting', async (t) => {
  const { store, library, account, seen, save } = setup(t);
  // As capture by hand and the screenshot fallback save: with the adapter that read the page and
  // the user's setting for the adopting-agency table.
  const id = await save(capture(10), { adapterVersion: 'upcodes@9', includeAdoptionTable: true });
  assert.equal(store.pullRow(id).adapter_version, 'upcodes@9');
  assert.equal(seen.at(-1)!.includeAdoptionTable, true, 'the documents are rendered with the table');
  // The setting off: rendered without it.
  const section: Target = { ...target, section: '40.2', scope: 'section' };
  const plain = await save(capture(5, section), { adapterVersion: 'upcodes@9' }, section);
  assert.equal(seen.at(-1)!.includeAdoptionTable, false);
  assert.notEqual(
    sha(await fs.readFile(library.file(id, 'pdf'))),
    sha(await fs.readFile(library.file(plain, 'pdf'))),
  );

  // A partial pull still names the pull it was made from, and the transaction hook still runs.
  let committed = '';
  const part = await library.publish(
    capture(4, section),
    {
      ...section,
      scope: 'custom',
      selection: { includeBlockIds: ['b0', 'b1'], reason: 'Only the first.' },
    },
    account,
    'Engineering',
    false,
    { derivedFrom: plain, adapterVersion: 'upcodes@9', onCommit: (pullId) => (committed = pullId) },
  );
  assert.equal(committed, part);
  assert.equal(store.pullRow(part).derived_from, plain);
  assert.equal(store.pullRow(part).adapter_version, 'upcodes@9');
  // A hook that refuses undoes the save and leaves no folder.
  await assert.rejects(
    save(
      capture(6, { ...section, section: '40.9' }),
      {
        onCommit: () => {
          throw Error('Capture cancelled.');
        },
      },
      { ...section, section: '40.9' },
    ),
    /cancelled/,
  );
  assert.equal(store.find({ ...section, section: '40.9' }), undefined);
});

test('making the documents again repairs one that was altered or removed on disk', async (t) => {
  const { store, library, dir, save } = setup(t);
  const section: Target = { ...target, section: '40.2', scope: 'section' };
  const id = await save(capture(10, section), {}, section);
  const out = path.join(dir, 'exports');
  await fs.mkdir(out);
  const recorded = (kind: string) =>
    String(store.one('SELECT sha256 FROM artifacts WHERE pull_id=? AND kind=?', id, kind)!.sha256);
  const verified = { pdf: recorded('pdf'), docx: recorded('docx') };

  // Nothing changed: nothing is replaced.
  assert.deepEqual((await library.reissue(id)).replaced, []);

  // The Word file is opened from the library folder, changed and saved.
  await fs.writeFile(library.file(id, 'docx'), 'edited in a word processor');
  await assert.rejects(
    library.exportPull(id, 'docx', out),
    /^Error: The saved Word document of sample-code § 40\.2 \(california\) differs from its verified copy\. Open that pull in the Library and choose Make documents again/,
  );
  const repaired = await library.reissue(id);
  assert.deepEqual(repaired.replaced, ['docx'], 'the altered file is replaced');
  assert.equal(repaired.reissued, false, 'the document itself did not change');
  assert.equal(repaired.docx.current, verified.docx);
  assert.equal(recorded('docx'), verified.docx);
  assert.equal(sha(await fs.readFile(library.file(id, 'docx'))), verified.docx);
  assert.equal(sha(await fs.readFile(await library.exportPull(id, 'docx', out))), verified.docx);
  assert.deepEqual(library.reissues(id), [], 'a repair is not an earlier version');

  // The PDF is removed from the library folder.
  await fs.rm(library.file(id, 'pdf'));
  await assert.rejects(
    library.exportPull(id, 'pdf', out),
    /^Error: The saved PDF of sample-code § 40\.2 \(california\) is missing from the library folder\./,
  );
  await library.rerender(id);
  assert.equal(sha(await fs.readFile(library.file(id, 'pdf'))), verified.pdf);
  assert.equal(sha(await fs.readFile(await library.exportPull(id, 'pdf', out))), verified.pdf);
  // Both documents are whole: a further pass replaces nothing, and the sweep keeps every file.
  assert.deepEqual((await library.reissue(id)).replaced, []);
  await library.sweepOrphans();
  for (const kind of ['pdf', 'docx', 'tree_json', 'verify_report'])
    assert.ok(existsSync(library.file(id, kind)), kind);
});

test('one damaged document among many is named by its code, unit and jurisdiction', async (t) => {
  const { library, dir, save } = setup(t);
  const out = path.join(dir, 'exports');
  await fs.mkdir(out);
  const chapter = await save(capture(12));
  const appendix: Target = { ...target, section: 'A' };
  const second = await save(capture(9, appendix), {}, appendix);
  await fs.appendFile(library.file(second, 'pdf'), 'x');
  assert.ok(await library.exportPull(chapter, 'pdf', out), 'the others still export');
  await assert.rejects(
    library.exportPull(second, 'pdf', out),
    /The saved PDF of sample-code Appendix A \(california\) differs from its verified copy/,
  );
});

test('a removed pull waits in the trash with its documents and can be put back until it is emptied', async (t) => {
  const { store, library, folders, save } = setup(t);
  const on = (iso: string) => {
    const c = capture(10);
    c.tree.meta.pulledAt = iso;
    return c;
  };
  const first = await save(on('2026-01-01T00:00:00.000Z'));
  const second = await save(on('2026-02-01T00:00:00.000Z'));
  const trash = () => store.trash().map((p) => p.id);

  // Removing the current pull puts it in the trash, files and all; the earlier one is current.
  assert.equal(store.deletePull(second), first);
  assert.deepEqual(trash(), [second]);
  assert.ok(store.trash()[0]!.removedAt, 'the trash says when it was removed');
  assert.ok(folders().includes(second), 'its documents are still on disk');
  assert.equal(store.cache(target)!.id, first);

  // Put back, it is current again, and the earlier one steps down as it did before.
  assert.deepEqual(store.putBack(second), { current: true });
  assert.equal(store.cache(target)!.id, second);
  assert.equal(store.pullRow(first).status, 'superseded');
  assert.equal(store.pullRow(first).superseded_by, second);
  assert.equal(store.pullRow(second).removed_at, null);
  assert.deepEqual(trash(), []);

  // An earlier version comes back as an earlier version.
  store.deletePull(first);
  assert.deepEqual(store.putBack(first), { current: false });
  assert.equal(store.cache(target)!.id, second);
  assert.equal(store.pullRow(first).status, 'superseded');

  // A pull saved since it was removed is newer, and stays current.
  store.deletePull(second);
  const third = await save(on('2026-03-01T00:00:00.000Z'));
  assert.deepEqual(store.putBack(second), { current: false });
  assert.equal(store.cache(target)!.id, third);
  assert.equal(store.pullRow(second).status, 'superseded');
  assert.throws(() => store.putBack(third), /not in the trash/);

  // Pruning the history deletes the versions it drops and leaves what the user removed alone.
  store.deletePull(first);
  await library.prune(0);
  assert.deepEqual(trash(), [first], 'the removed pull is still in the trash');
  assert.ok(folders().includes(first));
  assert.ok(!folders().includes(second), 'the pruned version is gone');
  assert.deepEqual(
    store.pulls().map((p) => p.id),
    [third],
  );

  // Emptying the trash deletes its documents, and then it can no longer be put back.
  assert.equal(await library.emptyTrash(), 1);
  assert.deepEqual(trash(), []);
  assert.deepEqual(folders(), [third], 'only the library is left');
  assert.throws(() => store.putBack(first), /deleted when the trash was emptied/);
  assert.equal(await library.emptyTrash(), 0, 'an empty trash empties nothing');
});

test('a pull put back while the trash is being emptied is either kept whole or refused', async (t) => {
  const { store, library, folders, save } = setup(t);
  const kept = await save(capture(10));
  const section: Target = { ...target, section: '40.2', scope: 'section' };
  const late = await save(capture(9, section), {}, section);
  store.deletePull(kept);
  store.deletePull(late);

  // Put back before the trash is emptied: it is not in the trash any more, and keeps its files.
  store.putBack(kept);
  // Put back while the folders are still being deleted: the trash was already emptied.
  const emptying = library.emptyTrash();
  assert.throws(() => store.putBack(late), /deleted when the trash was emptied/);
  assert.equal(await emptying, 1);
  assert.deepEqual(folders(), [kept]);
  assert.equal(store.cache(target)!.id, kept);
  for (const kind of ['pdf', 'docx', 'tree_json', 'verify_report'])
    assert.ok(existsSync(library.file(kept, kind)), kind);
});

test('deleting every document goes on past a folder another program holds', async (t) => {
  const { library, folders, save } = setup(t);
  const held = await save(capture(12));
  const section: Target = { ...target, section: '40.2', scope: 'section' };
  const free = await save(capture(9, section), {}, section);
  const rm = fs.rm;
  t.mock.method(fs, 'rm', async (target: string, options?: object) => {
    if (path.basename(target) === held)
      throw Object.assign(Error('resource busy or locked'), { code: 'EBUSY' });
    return rm(target, options);
  });
  await assert.rejects(
    library.clearFiles(),
    /^Error: One document folder could not be removed, most likely because another program has a document open\. Everything else was deleted\./,
  );
  assert.equal(folders().includes(free), false, 'the rest went');
  assert.deepEqual(folders(), [held]);
  t.mock.restoreAll();
  await library.clearFiles();
  assert.deepEqual(folders(), []);
});

test('a bundle is written even when another program holds its folder for a moment', async (t) => {
  const { store, library, dir, account } = setup(t);
  const plan: Plan = {
    id: randomUUID(),
    mode: 'quick',
    title: 'Example plan',
    request: '',
    status: 'draft',
    createdAt: now(),
    accountId: account,
    includeDocx: false,
    facts: [],
    questions: [],
    items: [{ ...target, id: randomUUID(), reason: 'Requested', included: true, forceRefresh: false }],
  };
  store.tx(() => store.writeDraft(plan, true));
  store.approve(plan);
  const dest = path.join(dir, 'bundles');
  await fs.mkdir(dest);
  // Antivirus or a sync client opens the files just written: the rename is refused twice.
  const rename = fs.rename;
  let refused = 0;
  t.mock.method(fs, 'rename', async (from: string, to: string) => {
    if (path.basename(from).startsWith('.codepull-bundle-') && refused < 2) {
      refused++;
      throw Object.assign(Error('operation not permitted'), { code: 'EPERM' });
    }
    return rename(from, to);
  });
  const folder = await library.bundle(store.plan(plan.id), dest);
  assert.equal(refused, 2);
  assert.ok(existsSync(path.join(folder, 'INDEX.md')));
  assert.deepEqual(readdirSync(dest), [path.basename(folder)], 'no temporary folder is left');
  assert.equal(store.plan(plan.id).bundlePath, folder);
});
