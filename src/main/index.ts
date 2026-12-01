import { app, BrowserWindow, dialog, ipcMain, Menu, safeStorage } from 'electron';
import { mkdirSync, mkdtempSync, existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { ZodError } from 'zod';
import { Store } from '../db/store';
import { Workspace } from './workspace';
import { sanitizeError } from '../agent';
import { errorFacts } from './log';

const smoke = process.argv.includes('--smoke');
const smokeDir = smoke ? mkdtempSync(path.join(os.tmpdir(), 'codepull-smoke-')) : undefined;
app.setName('CodePull');
// An account window that other windows cover keeps drawing. Windows otherwise lets Chromium treat a
// covered window as hidden: it draws no frames, a page that loads as it is read loads nothing, and a
// chapter scrolled meanwhile ends "page not fully loaded". This changes nothing a page can see.
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
if (smokeDir) app.setPath('userData', smokeDir);
// Only one CodePull may hold the database. A second launch hands over to the first and does nothing else.
const primary = smoke || app.requestSingleInstanceLock();
if (!primary) app.quit();
const ui = path.join(__dirname, '../ui/index.html');
let main: BrowserWindow | null = null,
  store: Store | undefined,
  workspace: Workspace;
function windowForApp() {
  const win = new BrowserWindow({
    width: 1390,
    height: 920,
    minWidth: 760,
    minHeight: 620,
    backgroundColor: '#f6f6f2',
    show: false,
    title: 'CodePull',
    autoHideMenuBar: true,
    icon: path.join(app.getAppPath(), 'assets/icon.png'),
    webPreferences: {
      offscreen: smoke && process.argv.some((a) => a.startsWith('--screenshot=')),
      preload: path.join(__dirname, 'preload.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      webviewTag: false,
      allowRunningInsecureContent: false,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('will-attach-webview', (e) => e.preventDefault());
  win.webContents.on('render-process-gone', (_e, details) => {
    workspace?.log(
      'app',
      'screens.gone',
      { reason: details.reason, exitCode: details.exitCode },
      {},
      details.reason === 'clean-exit' ? 'info' : 'error',
    );
    void workspace.stopAllDrafts();
  });
  win.on('unresponsive', () => workspace?.log('app', 'screens.unresponsive', {}, {}, 'warn'));
  win.on('responsive', () => workspace?.log('app', 'screens.responsive', {}));
  win.webContents.session.setPermissionRequestHandler((_c, _p, cb) => cb(false));
  win.webContents.session.setPermissionCheckHandler(() => false);
  win.once('ready-to-show', () => {
    if (!smoke) win.show();
  });
  win.on('closed', () => {
    main = null;
    void workspace.stopAllDrafts();
    void workspace.closeAccountWindows();
  });
  main = win;
  return win;
}
function registerIpc() {
  const actions = [
    'state',
    'draft',
    'harvest',
    'stopDraft',
    'startRun',
    'answerRun',
    'stopRun',
    'catalog',
    'diagnostics',
    'reportProblem',
    'wipeAll',
    'clearContent',
    'dismiss',
    'knownReferences',
    'savePlan',
    'approve',
    'account',
    'job',
    'sitePassword',
    'pause',
    'derivePartial',
    'importSample',
    'pull',
    'library',
    'exportPull',
    'exportIndex',
    'combinePreview',
    'combine',
    'revealCombined',
    'bundle',
    'reissue',
    'revealBundle',
    'zipBundle',
    'settings',
    'key',
    'search',
    'checkForUpdates',
    'openDownloadPage',
  ] as const;
  for (const name of actions)
    ipcMain.handle('codepull:' + name, async (event, ...args: unknown[]) => {
      if (
        !main ||
        event.sender !== main.webContents ||
        event.senderFrame !== main.webContents.mainFrame ||
        event.senderFrame.url.split('#')[0] !== pathToFileURL(ui).href
      )
        throw Error('Untrusted workspace frame.');
      try {
        const fn = workspace[name] as (...a: unknown[]) => unknown;
        return await fn.apply(workspace, args);
      } catch (e) {
        if (e instanceof ZodError)
          throw Error(
            e.issues
              .map((i) => i.path.join('.') + ' ' + i.message)
              .slice(0, 3)
              .join('. '),
          );
        throw Error(sanitizeError(e));
      }
    });
}
async function runSmoke(win: BrowserWindow, dir: string) {
  const wc = win.webContents;
  const state = await wc.executeJavaScript('window.codepull.state()');
  assert.equal(state.pulls.length, 0);
  await wc.executeJavaScript(
    'new Promise((resolve,reject)=>{const end=Date.now()+10000; const t=setInterval(()=>{if(document.body.innerText.includes("New request")){clearInterval(t);resolve(true)}else if(Date.now()>end){clearInterval(t);reject(Error("Workspace UI failed to mount"))}},60)})',
  );
  const screenshotArg = process.argv.find((a) => a.startsWith('--screenshot='));
  if (screenshotArg) {
    const img = await wc.capturePage();
    await fs.writeFile(path.resolve(screenshotArg.slice('--screenshot='.length)), img.toPNG());
  }
  if (await safeStorage.isAsyncEncryptionAvailable())
    assert.equal(
      (await safeStorage.decryptStringAsync(await safeStorage.encryptStringAsync('codepull-smoke')))
        .result,
      'codepull-smoke',
    );
  const sample = await wc.executeJavaScript('window.codepull.importSample()');
  const detail = await workspace.pull(sample);
  assert.ok(detail.isSample && detail.checks.some((c) => c.id === 'V2' && c.status === 'pass'));
  await workspace.account('add', '', 'Fixture account');
  const account = (await workspace.state()).accounts[0]!;
  // The account has not signed in, so the queue holds the job and no page is loaded.
  const plan = await workspace.draft({
    mode: 'quick',
    request: 'CEC 2022 695.3',
    accountId: account.id,
    includeDocx: true,
    forceRefresh: false,
  });
  await workspace.approve(plan);
  const job = (await workspace.state()).jobs[0]!;
  assert.equal(job.status, 'queued');
  assert.equal(job.itemId, plan.items[0]!.id);
  await workspace.job('cancel', job.id);
  const runId = await wc.executeJavaScript(
    'window.codepull.startRun(' +
      JSON.stringify({
        mode: 'quick',
        request: 'CEC 2022 695.4(B)',
        accountId: account.id,
        includeDocx: false,
        forceRefresh: false,
      }) +
      ')',
  );
  const run = (await workspace.state()).runs.find((r) => r.id === runId)!;
  assert.equal(run.status, 'complete');
  assert.equal(run.usage.iterations, 0);
  await workspace.job('cancel', run.jobIds[0]!);
  const pdf = await workspace.libraryService.exportPull(sample, 'pdf', dir);
  assert.ok((await fs.stat(pdf)).size > 5000);
  assert.ok(existsSync(pdf.replace(/\.pdf$/, '.pull.json')));
  const bundle = await workspace.libraryService.bundle(store!.plan(plan.id), dir);
  assert.ok(existsSync(path.join(bundle, 'GAPS.md')));
  console.log(
    'CodePull smoke passed: mounted renderer, validated IPC, SQLite, encrypted storage probe, reference import, PDF/DOCX verification, queue, export and bundle.',
  );
}
app
  .whenReady()
  .then(async () => {
    if (!primary) return;
    Menu.setApplicationMenu(null);
    const dir = app.getPath('userData');
    mkdirSync(dir, { recursive: true });
    store = new Store(path.join(dir, 'app.db'), path.join(app.getAppPath(), 'src/db/migrations'));
    const refArg = smoke ? process.argv.find((a) => a.startsWith('--reference=')) : undefined;
    const reference = refArg ? path.resolve(refArg.slice(12)) : path.join(app.getAppPath(), 'reference');
    workspace = new Workspace(store, dir, reference, () => {
      if (main && !main.isDestroyed()) main.webContents.send('codepull:changed');
    });
    workspace.start();
    registerIpc();
    const win = windowForApp();
    await win.loadFile(ui);
    if (smokeDir) {
      await runSmoke(win, smokeDir);
      app.exit(0);
    }
  })
  .catch((e) => {
    const message = sanitizeError(e);
    if (smoke) {
      console.error(message);
      app.exit(1);
    } else {
      dialog.showErrorBox('CodePull could not start', message);
      app.exit(1);
    }
  });
// What went wrong in the main process, and in Chromium's own processes, is in the activity log:
// otherwise it is seen only in a terminal, which a person running the app does not have.
// `uncaughtExceptionMonitor` only watches: what an uncaught error does is unchanged.
process.on('uncaughtExceptionMonitor', (error, origin) =>
  workspace?.log('app', 'error', { origin, ...errorFacts(error) }, {}, 'error'),
);
process.on('unhandledRejection', (reason) =>
  workspace?.log('app', 'error', { origin: 'unhandledRejection', ...errorFacts(reason) }, {}, 'error'),
);
app.on('child-process-gone', (_e, details) =>
  workspace?.log(
    'app',
    'process.gone',
    {
      type: details.type,
      reason: details.reason,
      exitCode: details.exitCode,
      ...(details.name && { name: details.name }),
    },
    {},
    details.reason === 'clean-exit' ? 'info' : 'error',
  ),
);
app.on('second-instance', () => {
  main?.restore();
  main?.show();
  main?.focus();
});
app.on('activate', () => {
  if (!main && workspace) {
    const win = windowForApp();
    void win.loadFile(ui);
  }
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
app.on('before-quit', () => {
  // Account windows hide when closed, so that a session outlives a visit. Not when quitting.
  if (workspace) workspace.driver.quitting = true;
});
let stopping: Promise<void> | undefined;
app.on('will-quit', (event) => {
  if (!workspace || stopping) return;
  event.preventDefault();
  // Let interrupted runs and jobs record their state while SQLite is open.
  stopping = workspace
    .stop()
    .catch(() => {})
    .then(() => {
      try {
        store?.db.close();
      } catch {
        // Already closed by a wipe.
      }
      app.quit();
    });
});
