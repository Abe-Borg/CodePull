// An approved 20-item plan run unattended on one account, with the app closed twice mid-run.
// Everything must finish exactly once, at the paced rate, with nothing half-saved.
const { app, dialog, session } = require('electron');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { Store } = require('../dist/db/store');
const { Workspace } = require('../dist/main/workspace');
const fixture = require('./fixtures/site.cjs');
const { PDFDocument } = require('pdf-lib');

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codepull-batch-'));
app.setPath('userData', path.join(workDir, 'browser-profile'));
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});
app.on('browser-window-created', (_event, window) => {
  window.show = () => {};
  window.showInactive = () => {};
});

const clock = {
  t: Date.parse('2026-11-19T15:00:00Z'),
  now() {
    return this.t;
  },
  random: () => 0.5,
  async sleep(ms, signal) {
    if (signal?.aborted) throw new Error('Cancelled.');
    this.t += ms;
    // Yield for real, so a restart can land in the middle of the batch.
    await new Promise((resolve) => setTimeout(resolve, 15));
  },
};
const E = { jurisdiction: 'california', codeId: 'example-electrical-code-2022', edition: '2022' };
const F = { jurisdiction: 'colorado', codeId: 'example-fire-code-2024', edition: '2024' };
const wanted = [
  ...['695.1', '695.3', '695.3(A)', '695.3(B)', '695.4', '695.4(A)', '695.4(B)', '695.4(C)'].map((s) => [
    E,
    s,
  ]),
  ...['695.5', '700.1', '700.12', '700.16', '110.1'].map((s) => [E, s]),
  ...['903.1', '903.2', '903.3', '903.4', '903.4.1', '903.4.2', '904.1'].map((s) => [F, s]),
];
assert.equal(wanted.length, 20);

async function exercise() {
  await app.whenReady();
  const project = path.resolve(__dirname, '..');
  const dbFile = path.join(workDir, 'app.db');
  const migrations = path.join(project, 'src', 'db', 'migrations');
  const site = fixture.createSite();
  const loads = [];
  let store, ws;
  const open = () => {
    store = new Store(dbFile, migrations);
    ws = new Workspace(store, workDir, path.join(project, 'reference'), () => {}, {
      clock,
      notify: () => {},
      assetsDir: path.join(project, 'assets'),
      signInPollMs: 100,
    });
    ws.start();
  };
  const close = async () => {
    await ws.stop();
    store.db.close();
  };
  const until = async (label, check, timeoutMs = 90_000) => {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const state = await ws.state();
      const value = await check(state);
      if (value) return value;
      if (Date.now() > end)
        throw new Error(
          'Timed out waiting for ' +
            label +
            '. Jobs: ' +
            JSON.stringify(state.jobs.map((j) => [j.target.section, j.status, j.detail])),
        );
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
  };
  const done = (state) => state.jobs.filter((j) => j.status === 'complete').length;
  try {
    open();
    await ws.settings({
      acceptedTerms: true,
    });
    await ws.account('add', '', 'Batch account');
    await ws.account('add', '', 'Idle account');
    const [A, B] = (await ws.state()).accounts;
    for (const account of [A, B])
      session.fromPartition('persist:acct-' + account.id).protocol.handle('https', (request) => {
        if (account.id === A.id) loads.push([clock.now(), new URL(request.url).pathname]);
        else throw new Error('The idle account must never load a page.');
        return site.handle(request);
      });
    await ws.account('open', A.id);
    await ws.account('done', A.id);

    const planId = randomUUID();
    const plan = {
      id: planId,
      title: 'Twenty sections',
      mode: 'project',
      request: 'Batch acceptance run.',
      status: 'draft',
      createdAt: new Date(clock.now()).toISOString(),
      accountId: A.id,
      items: wanted.map(([base, section]) => ({
        id: randomUUID(),
        ...base,
        section,
        scope: section.includes('(') ? 'subsection' : 'section',
        textBasis: 'jurisdiction_adopted',
        reason: 'Acceptance item for § ' + section + '.',
        included: true,
        forceRefresh: false,
        origin: 'user',
      })),
      facts: [],
      questions: [],
      includeDocx: false,
      maxXrefDepth: 0,
    };
    // The plan a project run would draft, written directly: no model is involved in a batch.
    store.tx(() => store.writeDraft(plan, true));
    await ws.approve((await ws.state()).plans.find((p) => p.id === planId));
    assert.equal((await ws.state()).jobs.filter((j) => j.planId === planId).length, 20);

    // Pause, and withdrawing the source-access notice, stop work at once. The pull in flight returns to the
    // queue, and nothing loads or completes while stopped.
    const stopsAtOnce = async (label, stop, resume) => {
      await stop();
      const held = await until(label, (s) => (s.automation.activeWorkers === 0 ? s : undefined));
      assert.ok(
        held.jobs.every((j) => !['searching', 'extracting', 'checking'].includes(j.status)),
        label + ': a job was left mid-run',
      );
      const completed = done(held),
        loaded = loads.length;
      await new Promise((resolve) => setTimeout(resolve, 400));
      assert.equal(done(await ws.state()), completed, label + ': a pull completed while stopped');
      assert.equal(loads.length, loaded, label + ': a page loaded while stopped');
      assert.ok(completed < 20, label + ': the batch should still be in progress');
      await resume();
    };
    await until('a first pull', (s) => done(s) >= 1);
    await stopsAtOnce(
      'pause',
      () => ws.pause(true),
      () => ws.pause(false),
    );
    await stopsAtOnce(
      'notice withdrawn',
      () => ws.settings({ acceptedTerms: false }),
      () => ws.settings({ acceptedTerms: true }),
    );

    // First interruption: close the app once a few pulls are in.
    await until('the first pulls', (s) => done(s) >= 4);
    await close();
    // A harder stop than a clean quit: one job left mid-check and a staged folder nobody owns.
    const raw = new Store(dbFile, migrations);
    const leftover = raw.jobs().find((j) => j.status === 'queued');
    raw.run("UPDATE queue_jobs SET status='checking',attempt=1 WHERE id=?", leftover.id);
    raw.db.close();
    const artifacts = path.join(workDir, 'artifacts');
    const year = fs.readdirSync(artifacts).find((name) => /^\d{4}$/.test(name));
    const orphan = path.join(artifacts, year, randomUUID());
    fs.mkdirSync(orphan, { recursive: true });
    fs.writeFileSync(path.join(orphan, 'section.pdf'), 'half written');

    open();
    const afterFirst = (await ws.state()).jobs.find((j) => j.id === leftover.id);
    assert.notEqual(afterFirst.status, 'checking', 'an interrupted job returns to the queue');
    assert.equal(afterFirst.accountId, A.id);

    // Second interruption, in the middle of whatever is running.
    await until('more pulls', (s) => done(s) >= 11);
    await close();
    open();

    const finished = await until('the whole plan', (s) => {
      const p = s.plans.find((x) => x.id === planId);
      return p.status === 'complete' ? s : undefined;
    });
    const jobs = finished.jobs.filter((j) => j.planId === planId);
    assert.equal(jobs.length, 20);
    for (const job of jobs) {
      assert.equal(job.status, 'complete', job.target.section + ': ' + job.detail);
      assert.equal(job.accountId, A.id);
    }
    // Exactly one saved pull per target: nothing lost to a restart, nothing pulled twice.
    const keys = finished.pulls.map(
      (p) => p.target.codeId + '|' + p.target.section + '|' + p.target.scope,
    );
    assert.equal(keys.length, 20, keys.join(', '));
    assert.equal(new Set(keys).size, 20);
    assert.equal(new Set(jobs.map((j) => j.pullId)).size, 20);
    assert.ok(!fs.existsSync(orphan), 'a staged folder nobody owns is swept on start');
    const folders = fs
      .readdirSync(artifacts)
      .filter((name) => /^\d{4}$/.test(name))
      .flatMap((name) => fs.readdirSync(path.join(artifacts, name)));
    assert.deepEqual(
      folders.sort(),
      jobs.map((j) => j.pullId).sort(),
      'the library holds one folder per saved pull and nothing half-saved',
    );

    // Pace: every page load after the first is at least the minimum delay after the one before,
    // across both restarts, and the batch needed far fewer loads than sections.
    const viewer = loads.filter(([, p]) => p.startsWith('/viewer/'));
    for (let i = 1; i < viewer.length; i++)
      assert.ok(
        viewer[i][0] - viewer[i - 1][0] >= 12_000,
        `page loads ${i - 1} and ${i} were ${viewer[i][0] - viewer[i - 1][0]} ms apart`,
      );
    assert.ok(
      viewer.length <= 12,
      'chapter pages are reused: ' + viewer.length + ' loads for 20 sections',
    );
    const account = finished.accounts.find((a) => a.id === A.id);
    assert.ok(account.pace.loadsToday >= viewer.length, 'the daily count survives restarts');
    assert.equal(finished.accounts.find((a) => a.id === B.id).pace.loadsToday, 0);

    // The deliverable.
    const exportsDir = path.join(workDir, 'exports');
    fs.mkdirSync(exportsDir);
    const chooseFolder = dialog.showOpenDialog;
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [exportsDir] });
    let bundle;
    try {
      bundle = await ws.bundle(planId);
    } finally {
      dialog.showOpenDialog = chooseFolder;
    }
    assert.equal(fs.readdirSync(path.join(bundle, 'pdf')).filter((f) => f.endsWith('.pdf')).length, 20);
    const manifest = JSON.parse(fs.readFileSync(path.join(bundle, 'manifest.json'), 'utf8'));
    assert.deepEqual(
      [
        manifest.counts.items,
        manifest.counts.documents,
        manifest.counts.blocked,
        manifest.counts.failed,
      ],
      [20, 20, 0, 0],
    );
    // One combined PDF: a contents page, then all twenty documents page for page, in plan order.
    const combinedFile = path.join(bundle, 'COMBINED-with-contents.pdf');
    const combined = await PDFDocument.load(fs.readFileSync(combinedFile));
    const ordered = manifest.combined.sections.map((s) => s.pullId);
    assert.equal(ordered.length, 20);
    let pages = manifest.combined.contentsPages;
    for (const [i, pullId] of ordered.entries()) {
      assert.equal(manifest.combined.sections[i].startsOnPage, pages + 1);
      const own = fs
        .readdirSync(path.join(bundle, 'pdf'))
        .find((f) => f.endsWith('_' + pullId.slice(0, 6) + '.pdf'));
      pages += (await PDFDocument.load(fs.readFileSync(path.join(bundle, 'pdf', own)))).getPageCount();
    }
    assert.equal(combined.getPageCount(), pages);
    assert.equal(manifest.combined.pages, pages);
    assert.match(
      fs.readFileSync(path.join(bundle, 'INDEX.md'), 'utf8'),
      /COMBINED-with-contents\.pdf holds every PDF above/,
    );
    console.log(
      `Passed the batch run: 20 sections on one account in ${viewer.length} paced page loads, ` +
        'paused and the notice withdrawn mid-run, closed twice mid-run, every job finished once, ' +
        'nothing half-saved, bundle delivered with a combined PDF of all twenty.',
    );
  } finally {
    await ws?.stop().catch(() => {});
    try {
      store?.db.close();
    } catch {}
    if (path.dirname(path.resolve(workDir)) === path.resolve(os.tmpdir())) {
      try {
        fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 1 });
      } catch (err) {
        if (!['EPERM', 'EBUSY', 'ENOTEMPTY'].includes(err.code)) throw err;
      }
    }
  }
}
exercise().then(
  () => app.exit(0),
  (error) => {
    console.error(error.stack);
    app.exit(1);
  },
);
