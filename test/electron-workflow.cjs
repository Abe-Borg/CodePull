// End-to-end assistive capture through the same Workspace operations used by IPC.
const { app, dialog, session, webContents } = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { Store } = require('../dist/db/store');
const { Workspace } = require('../dist/main/workspace');
const { accountBrowser } = require('../dist/browser');
const fixture = require('./fixtures/browser-source.cjs');

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codepull-workflow-'));
app.setPath('userData', path.join(workDir, 'browser-profile'));
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});
app.on('browser-window-created', (_event, window) => {
  window.show = () => {};
});
delete process.env.ANTHROPIC_API_KEY;

async function checkModelAccess(ws) {
  const sonnet = 'claude-sonnet-5-5';
  const opus = 'claude-opus-5-5';
  const retired = 'claude-sonnet-4-6';
  const firstKey = 'fixture-key-model-access-1';
  const otherKey = 'fixture-key-model-access-2';
  let pages = [
    [retired, opus],
    [sonnet, 'claude-haiku-5-5'],
  ];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input);
    assert.equal(url.origin + url.pathname, 'https://api.anthropic.com/v1/models');
    const usingFirstKey = new Headers(init.headers).get('authorization') === 'Bearer ' + firstKey;
    const available = usingFirstKey ? pages : [[retired]];
    const index = url.searchParams.has('after_id') ? 1 : 0;
    const ids = available[index];
    return Response.json({
      data: ids.map((id) => ({ id, display_name: id, max_tokens: id === opus ? 131072 : 65536 })),
      first_id: ids[0],
      last_id: ids.at(-1),
      has_more: index + 1 < available.length,
    });
  };
  try {
    await ws.key('set', firstKey);
    const initial = await ws.state();
    assert.deepEqual(
      initial.models.map((m) => [m.id, m.maxOutputTokens]),
      [
        [sonnet, 65536],
        [opus, 131072],
      ],
    );
    assert.equal(initial.settings.model, sonnet);
    await ws.settings({ plannerModel: opus });
    await assert.rejects(ws.settings({ model: retired }), /Select an available/);
    await assert.rejects(ws.key('set', otherKey), /requires a key with access/);
    assert.equal((await ws.state()).settings.plannerModel, opus);
    pages = [[opus]];
    await ws.key('models');
    const limited = await ws.state();
    assert.deepEqual(
      limited.models.map((m) => m.id),
      [opus],
    );
    assert.equal(limited.settings.model, opus);
    assert.equal(limited.settings.plannerModel, opus);
    await assert.rejects(ws.settings({ plannerModel: sonnet }), /Select an available/);
    pages = [[retired]];
    await assert.rejects(ws.key('models'), /requires a key with access/);
    const empty = await ws.state();
    assert.deepEqual(empty.models, []);
    assert.equal(empty.settings.model, '');
    assert.equal(empty.settings.plannerModel, '');
    pages = [[sonnet]];
    await ws.key('models');
    assert.equal((await ws.state()).settings.model, sonnet);
    await ws.key('remove');
    const removed = await ws.state();
    assert.equal(removed.hasKey, false);
    assert.deepEqual(removed.models, []);
    assert.equal(removed.settings.model, '');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function exercise() {
  await app.whenReady();
  const project = path.resolve(__dirname, '..');
  const store = new Store(path.join(workDir, 'app.db'), path.join(project, 'src', 'db', 'migrations'));
  const ws = new Workspace(store, workDir, path.join(project, 'reference'), () => {});
  try {
    await checkModelAccess(ws);
    await ws.settings({ acceptedTerms: true });
    await ws.account('add', '', 'Offline licensed-source fixture');
    const [account] = (await ws.state()).accounts;
    assert.ok(account.isDefault);
    const profile = session.fromPartition('persist:acct-' + account.id);
    const requests = [];
    profile.protocol.handle('https', (request) => {
      requests.push(request.url);
      if (new URL(request.url).pathname !== new URL(fixture.url).pathname)
        return new Response('Missing', { status: 404 });
      return new Response(fixture.html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    });
    const input = {
      mode: 'quick',
      request: fixture.url,
      accountId: account.id,
      forceRefresh: false,
      includeDocx: true,
    };
    const draft = await ws.draft(input);
    assert.equal(draft.status, 'draft');
    assert.equal(draft.items[0].section, '100.1');
    await ws.approve(draft);
    const queued = (await ws.state()).jobs.find((j) => j.planId === draft.id);
    assert.equal(queued.status, 'queued');
    await ws.job('open', queued.id);
    const viewer = webContents.getAllWebContents().find((w) => w.session === profile);
    assert.ok(viewer);
    await viewer.executeJavaScript(fixture.select);
    await ws.job('capture', queued.id);
    const state = await ws.state();
    const finished = state.jobs.find((j) => j.id === queued.id);
    assert.equal(finished.status, 'complete');
    assert.equal(finished.attempt, 1);
    assert.equal(state.plans.find((p) => p.id === draft.id).status, 'complete');
    const detail = await ws.pull(finished.pullId);
    assert.equal(detail.isSample, false);
    assert.equal(detail.sourceUrl, fixture.url);
    assert.equal(detail.headerLine, 'Example Building Code 2022 · Chapter 1 General');
    assert.equal(detail.accountLabel, account.label);
    assert.equal(detail.banner, 'Adopts With Amendments');
    for (const id of ['V1', 'V2', 'V3', 'V5', 'V6'])
      assert.equal(detail.checks.find((check) => check.id === id).status, 'pass', id);
    assert.match(detail.html, /Final paragraph/);
    assert.equal((await ws.search('Example')).length, 1);

    const visited = requests.length;
    assert.ok(visited >= 1);
    await accountBrowser.closeAccount(account.id);
    const again = await ws.draft(input);
    await ws.approve(again);
    const cached = (await ws.state()).jobs.find((j) => j.planId === again.id);
    assert.equal(cached.fromCache, true);
    assert.equal(cached.pullId, finished.pullId);
    assert.equal(cached.status, 'complete');
    assert.equal(cached.attempt, 0);
    assert.equal(requests.length, visited);
    assert.equal(
      webContents.getAllWebContents().some((w) => w.session === profile),
      false,
    );
    const exportsDir = path.join(workDir, 'exports');
    fs.mkdirSync(exportsDir);
    const chooseFolder = dialog.showOpenDialog;
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [exportsDir] });
    let bundle;
    try {
      bundle = await ws.bundle(again.id);
    } finally {
      dialog.showOpenDialog = chooseFolder;
    }
    assert.ok(bundle);
    for (const filename of ['INDEX.md', 'INDEX.csv', 'GAPS.md', 'FACTS.md', 'manifest.json'])
      assert.ok(fs.statSync(path.join(bundle, filename)).isFile(), filename);
    assert.match(fs.readFileSync(path.join(bundle, 'INDEX.md'), 'utf8'), /100\.1/);
    const manifest = JSON.parse(fs.readFileSync(path.join(bundle, 'manifest.json'), 'utf8'));
    assert.equal(manifest.status, 'complete');
    assert.equal(manifest.items.length, 1);
    assert.equal(manifest.items[0].fromCache, true);
    assert.equal(manifest.items[0].pull.sourceUrl, fixture.url);
    const pdfDir = path.join(bundle, 'pdf'),
      docxDir = path.join(bundle, 'docx');
    const pdfFile = fs.readdirSync(pdfDir).find((f) => f.endsWith('.pdf'));
    const docxFile = fs.readdirSync(docxDir).find((f) => f.endsWith('.docx'));
    const sidecar = JSON.parse(
      fs.readFileSync(path.join(pdfDir, pdfFile.replace(/\.pdf$/, '.pull.json')), 'utf8'),
    );
    const checksum = (f) => createHash('sha256').update(fs.readFileSync(f)).digest('hex');
    assert.equal(checksum(path.join(pdfDir, pdfFile)), sidecar.sha256.pdf);
    assert.equal(checksum(path.join(docxDir, docxFile)), sidecar.sha256.docx);
    assert.equal(sidecar.accountLabel, account.label);
    assert.equal(sidecar.isReference, false);
    console.log(
      'Passed offline Workspace workflow: model discovery and key lifecycle, account, draft, approval, site window, selected DOM, verified PDF/DOCX, cache reuse, bundle contents and checksums.',
    );
  } finally {
    await accountBrowser.closeAll();
    store.db.close();
    // The browser may still own its temporary profile until Electron exits.
    if (
      path.dirname(path.resolve(workDir)) === path.resolve(os.tmpdir()) &&
      path.basename(workDir).startsWith('codepull-workflow-')
    ) {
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
