// The real renderer over a real Workspace, driven by clicks and read from the DOM. The window uses
// the app's preload and the IPC handlers the app registers; the Workspace runs on a virtual clock
// with a recorded Claude and the synthetic site. Run after `npm run build` with `npm run test:review`.
// Screenshots go to CODEPULL_UI_SHOTS, or to a folder in the system temp directory.
const { app, BrowserWindow, dialog, ipcMain, session } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const JSZip = require('jszip');
const { ZodError } = require('zod');
const { Store } = require('../dist/db/store');
const { Workspace } = require('../dist/main/workspace');
const { sanitizeError } = require('../dist/agent');
const { pacingLimits, budgetLimits, spendLimit } = require('../dist/shared/validation');
const { pageTexts } = require('../dist/document/combine');
const fixture = require('./fixtures/site.cjs');
const { createOldWorkspace } = require('./fixtures/old-workspace.cjs');

const project = path.resolve(__dirname, '..');
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codepull-renderer-'));
const shots = process.env.CODEPULL_UI_SHOTS || path.join(os.tmpdir(), 'codepull-ui-shots');
app.setPath('userData', path.join(workDir, 'browser-profile'));
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});
// No window appears on screen. An account window still reports itself open after `show`, so the
// renderer offers the same controls it offers a user who has that window in front of them.
app.on('browser-window-created', (_event, window) => {
  let open = false;
  window.show = () => void (open = true);
  window.showInactive = () => void (open = true);
  window.hide = () => void (open = false);
  window.focus = () => {};
  window.isVisible = () => open;
});
delete process.env.ANTHROPIC_API_KEY;

// Virtual time: a pacing wait advances the clock at once. `hold` keeps one wait open, the way a
// real wait stays open, so the countdown and a cancellation can be observed.
const clock = {
  t: Date.now(),
  hold: false,
  now() {
    return this.t;
  },
  random: () => 0.25,
  async sleep(ms, signal) {
    if (signal?.aborted) throw new Error('Cancelled.');
    if (this.hold && ms > 2000)
      await new Promise((resolve, reject) => {
        this.release = resolve;
        signal?.addEventListener('abort', () => reject(new Error('Cancelled.')), { once: true });
      });
    this.t += ms;
  },
};
const KEY = 'sk-ant-fixture-key-000000000000000000000000';

/** A recorded model. Each turn is a function of the request so far, so it can use what tools returned. */
function recordedClaude() {
  const state = { turns: [], calls: [], models: [] };
  const results = (body) => {
    const last = body.messages[body.messages.length - 1];
    if (!last || last.role !== 'user' || typeof last.content === 'string') return [];
    return last.content
      .filter((block) => block.type === 'tool_result')
      .map((block) => {
        const text =
          typeof block.content === 'string'
            ? block.content
            : block.content.map((c) => c.text ?? '').join('');
        try {
          return JSON.parse(text);
        } catch {
          return { raw: text };
        }
      });
  };
  const factory = (key) => {
    assert.equal(key, KEY);
    return {
      models: {
        list() {
          const items = state.models.map((id) => ({
            id,
            display_name: id,
            max_tokens: 64000,
            lifecycle: 'active',
            capabilities: { effort: { supported: true } },
          }));
          return {
            async *[Symbol.asyncIterator]() {
              yield* items;
            },
          };
        },
      },
      beta: {
        messages: {
          stream(body, options) {
            const index = state.calls.length;
            state.calls.push(JSON.parse(JSON.stringify(body)));
            const turn = state.turns.shift();
            return {
              currentMessage: undefined,
              async finalMessage() {
                if (!turn) throw new Error('The recording has no turn ' + index + '.');
                const spec = turn(results(body), body);
                // A turn that does not answer until the request is cancelled.
                if (spec === hang)
                  await new Promise((_resolve, reject) => {
                    const stop = () => reject(new Error('Request was aborted.'));
                    if (options?.signal?.aborted) stop();
                    else options?.signal?.addEventListener('abort', stop, { once: true });
                  });
                const calls = Array.isArray(spec) ? spec : [];
                const content =
                  typeof spec === 'string'
                    ? [{ type: 'text', text: spec }]
                    : calls.map((call, i) => ({ type: 'tool_use', id: `toolu_${index}_${i}`, ...call }));
                return {
                  id: 'msg_' + index,
                  type: 'message',
                  role: 'assistant',
                  model: String(body.model),
                  content,
                  stop_reason: calls.length ? 'tool_use' : 'end_turn',
                  stop_sequence: null,
                  usage: {
                    input_tokens: 1200,
                    output_tokens: 150,
                    cache_read_input_tokens: 0,
                    cache_creation_input_tokens: 0,
                  },
                };
              },
            };
          },
        },
      },
    };
  };
  return { state, factory };
}
/**
 * A recorded GitHub for Check for updates. Each check takes the next answer; the page the app would
 * open in the browser is kept instead of opened.
 */
function recordedReleases() {
  const state = { answers: [], requests: [], opened: [] };
  const fetch = async (url, init) => {
    state.requests.push({ url, headers: init.headers, credentials: init.credentials });
    const answer = state.answers.shift();
    if (!answer) throw new Error('The recording has no answer.');
    if (answer instanceof Error) throw answer;
    return {
      ok: answer.status >= 200 && answer.status < 300,
      status: answer.status,
      headers: { get: () => null },
      json: async () => answer.body,
    };
  };
  return { state, fetch, open: async (url) => void state.opened.push(url) };
}
/** A release as GitHub describes it, with notes written the way the release workflow writes them. */
const githubRelease = (version) => ({
  tag_name: 'v' + version,
  name: 'CodePull ' + version,
  draft: false,
  prerelease: false,
  published_at: '2026-11-20T12:00:00Z',
  html_url: 'https://elsewhere.example/not-the-release-page',
  body:
    'CodePull ' +
    version +
    ' keeps tables whole.\n\n- **Faster** queue with `pacing` kept.\n\n### Windows x64\n\n' +
    '[User guide](https://github.com/Abe-Borg/CodePull/blob/main/docs/user-guide.md)\n',
  assets: [{ name: 'CodePull-Setup-' + version + '-x64.exe' }, { name: 'SHA256SUMS.txt' }],
});
const call = (name, input) => ({ name, input });
const hang = Symbol('a turn that never answers');

/** Installed in the page once. Everything here looks at what a user can see and clicks what a user can click. */
function pageTools() {
  const text = (el) => (el?.innerText ?? '').replace(/\s+/g, ' ').trim();
  const shown = (el) => !!el && el.getClientRects().length > 0;
  // While a dialog is open, only the dialog can be used.
  const scope = () => document.querySelector('dialog[open]') ?? document;
  const all = (selector, root) => [...(root ?? scope()).querySelectorAll(selector)].filter(shown);
  const find = (selector, test = () => true, root) => all(selector, root).find(test);
  const button = (name, root) =>
    find(
      'button',
      (el) => (text(el) === name || el.getAttribute('aria-label') === name) && !el.disabled,
      root,
    );
  async function waitFor(label, read, timeout = 30000) {
    const end = Date.now() + timeout;
    for (;;) {
      let value;
      try {
        value = read();
      } catch {
        value = undefined;
      }
      if (value) return value;
      if (Date.now() > end)
        throw Error(
          'Missing in the UI: ' + label + '.\nVisible text: ' + text(document.body).slice(0, 2800),
        );
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
  }
  const resolve = (root) => (typeof root === 'function' ? root() : root);
  async function click(name, root, timeout) {
    (await waitFor('the button "' + name + '"', () => button(name, resolve(root)), timeout)).click();
  }
  const control = (label, root) =>
    find('label', (el) => text(el).startsWith(label), root)?.querySelector('input,select,textarea');
  function type(el, value) {
    const proto =
      el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : el instanceof HTMLSelectElement
          ? HTMLSelectElement.prototype
          : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  }
  async function fill(label, value, root) {
    const el = await waitFor('the field "' + label + '"', () => control(label, resolve(root)));
    type(el, value);
    return el;
  }
  const has = (words) => text(document.body).includes(words);
  function expect(words, where) {
    const source = where ? text(where) : text(document.body);
    for (const entry of [].concat(words))
      if (!(entry instanceof RegExp ? entry.test(source) : source.includes(entry)))
        throw Error('Expected to read: ' + entry + '\nRead: ' + source.slice(0, 2800));
  }
  async function go(name) {
    (
      await waitFor('the navigation item ' + name, () =>
        find('nav button', (el) => text(el).startsWith(name), document),
      )
    ).click();
    await waitFor('the ' + name + ' page', () => find('h1', (el) => text(el) === name, document));
  }
  const idle = () =>
    waitFor('the action to finish', () => !document.querySelector('.working-indicator'));
  const panel = () => find('[aria-label="Request progress"]');
  // Each request has its own panel. Marking the one that is showing tells the next one from it.
  const markShown = () => panel()?.setAttribute('data-earlier', '');
  const fresh = () => {
    const shownRun = panel();
    return shownRun && !shownRun.hasAttribute('data-earlier') && shownRun;
  };
  /** Words that belong to the code, not to the people using it. Progress lines come from the main process. */
  function plainCopy() {
    const copy = document.body.cloneNode(true);
    copy.querySelectorAll('.run-log, .run-summary, iframe').forEach((el) => el.remove());
    const found = /\b(adapter|candidate|ref|refs)\b/i.exec(copy.innerText);
    if (found) throw Error('Jargon in the page text: "' + found[0] + '" on ' + text(find('h1')));
  }
  /** Fill the exact-section form and start. Resolves when the panel shows the request. */
  async function startExact(request) {
    const {
      section,
      account,
      refresh = false,
      scope: wanted,
      jurisdiction = 'california',
      code = 'example-electrical-code-2022',
      edition = '2022',
      basis = 'jurisdiction_adopted',
      sourceUrl = '',
    } = request;
    await go('New request');
    const quick = find('.segmented button', (el) => text(el) === 'Quick pull');
    if (quick.getAttribute('aria-pressed') !== 'true') quick.click();
    await waitFor(
      'the exact-section switch',
      () => button('Enter exact section') || button('Use a written request'),
    );
    button('Enter exact section')?.click();
    await fill('Jurisdiction', jurisdiction);
    await fill('Code', code);
    await fill('Edition (year)', edition);
    await fill('Section', section);
    type(control('Scope'), wanted ?? (section.includes('(') ? 'subsection' : 'section'));
    type(control('Text basis'), basis);
    const accounts = control('Source account');
    type(accounts, [...accounts.options].find((o) => o.text.startsWith(account)).value);
    const options = find('details.request-options');
    if (!options.open) options.querySelector('summary').click();
    const again = await waitFor('the pull-again option', () => control('Pull again even if'));
    if (again.checked !== refresh) again.click();
    await fill('Source page address', sourceUrl);
    markShown();
    await click('Start');
    await waitFor(
      'the request for § ' + section,
      () =>
        fresh() &&
        text(fresh()).includes('§ ' + section + ' (') &&
        text(fresh()).includes('Resolved without Claude'),
    );
  }
  window.t = {
    text,
    all,
    find,
    button,
    waitFor,
    click,
    control,
    type,
    fill,
    has,
    expect,
    go,
    idle,
    panel,
    markShown,
    fresh,
    plainCopy,
    startExact,
  };
}

async function exercise() {
  await app.whenReady();
  fs.mkdirSync(shots, { recursive: true });
  // The workspace begins as one made by 0.1.3 and holds that version's planner runs. One of them
  // waited on a question kept in a form this version does not use. Every screen below runs on it.
  const migrations = path.join(project, 'src', 'db', 'migrations');
  createOldWorkspace(path.join(workDir, 'app.db'), migrations, ['agent_runs']);
  const store = new Store(path.join(workDir, 'app.db'), migrations);
  const claude = recordedClaude();
  const releases = recordedReleases();
  const win = new BrowserWindow({
    width: 1390,
    height: 920,
    show: false,
    focusable: false,
    skipTaskbar: true,
    webPreferences: {
      offscreen: true,
      backgroundThrottling: false,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(project, 'dist/main/preload.js'),
    },
  });
  const notices = [];
  // Anything the page complains about: a blocked script, a failed render, a warning from the framework.
  const complaints = [];
  win.webContents.on('console-message', (event, ...legacy) => {
    const level = event.level ?? legacy[0];
    if (['warning', 'error', 2, 3].includes(level)) complaints.push(String(event.message ?? legacy[1]));
  });
  const ws = new Workspace(
    store,
    workDir,
    path.join(project, 'reference'),
    () => {
      if (!win.isDestroyed()) win.webContents.send('codepull:changed');
    },
    {
      clock,
      notify: (title, body) => notices.push([title, body]),
      assetsDir: path.join(project, 'assets'),
      clientFactory: claude.factory,
      passwordEncryption: async () => true,
      releases,
    },
  );
  // The same channels, frame check and error wording as src/main/index.ts.
  const page = path.join(project, 'dist/ui/index.html');
  for (const name of [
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
  ])
    ipcMain.handle('codepull:' + name, async (event, ...args) => {
      if (
        event.sender !== win.webContents ||
        event.senderFrame !== win.webContents.mainFrame ||
        event.senderFrame.url.split('#')[0] !== pathToFileURL(page).href
      )
        throw Error('Untrusted workspace frame.');
      try {
        return await ws[name](...args);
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

  const ui = (fn, ...args) =>
    win.webContents.executeJavaScript(`(${fn.toString()})(...${JSON.stringify(args)})`, true);
  const saved = [];
  /**
   * A picture for a person to look at: the window as it is, or with `whole` the page from top to
   * bottom. Notifications that would cover the page are dismissed first. A failed capture never
   * fails the test.
   */
  async function shot(name, whole = false) {
    const run = (code) => win.webContents.executeJavaScript(code);
    try {
      await run("document.querySelector('.toast button')?.click()");
      if (whole) {
        const height = await run('Math.ceil(document.documentElement.scrollHeight)');
        win.setContentSize(1390, Math.max(920, Math.min(height, 9000)));
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      await run(
        'new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))',
      );
      const image = await win.webContents.capturePage();
      if (image.isEmpty()) throw Error('the capture was empty');
      fs.writeFileSync(path.join(shots, name), image.toPNG());
      saved.push(name);
    } catch (e) {
      console.log('Screenshot skipped: ' + name + ' (' + (e?.message ?? e) + ')');
    } finally {
      if (whole) win.setContentSize(1390, 920);
    }
  }
  const until = async (label, check, timeoutMs = 60_000) => {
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
            JSON.stringify(
              state.jobs.map((j) => [j.target.section, j.status, j.blockedReason, j.detail]),
            ) +
            ' Accounts: ' +
            JSON.stringify(state.accounts.map((a) => [a.label, a.status, a.working, a.windowOpen])) +
            ' Runs: ' +
            JSON.stringify(state.runs.map((r) => [r.status, r.summary])),
        );
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
  };
  /** The newest job for a section in the given state. */
  const jobIn = (section, ...statuses) =>
    until('a ' + statuses.join(' or ') + ' pull of § ' + section, (s) =>
      s.jobs.find((j) => j.target.section === section && statuses.includes(j.status)),
    );
  const serve = (accountId) => {
    const site = fixture.createSite();
    session
      .fromPartition('persist:acct-' + accountId)
      .protocol.handle('https', (request) => site.handle(request));
    return site;
  };
  const tree = (pullId) => JSON.parse(String(store.pullRow(pullId).tree_json));

  try {
    ws.start();
    claude.state.models = ['claude-opus-5-5', 'claude-sonnet-5-5'];
    await win.loadFile(page);
    await ui(pageTools);

    // 1. First run: the checklist shows the real state of the two things a workspace needs.
    await ui(async () => {
      const t = window.t;
      await t.waitFor('the New request page', () => t.find('h1', (el) => t.text(el) === 'New request'));
      const steps = await t.waitFor('the setup checklist', () => {
        const items = t.all('[aria-label="Setup checklist"] li');
        return items.length === 2 && items;
      });
      if (steps.some((li) => li.dataset.done !== 'false'))
        throw Error('A new workspace shows a finished setup step.');
      t.expect([
        'Set up CodePull',
        '0 of 2 done',
        'Anthropic API key',
        'Not added',
        'The library and exact section requests work without a key.',
        'UpCodes account',
        'No account yet',
        'CodePull never sees your password.',
      ]);
      if (document.querySelector('.banner')) throw Error('A new workspace shows a banner.');
      // Requests made in the earlier version are closed. None is listed and none waits for an answer.
      if (t.has('Recent requests') || t.panel())
        throw Error('A request from the earlier version is shown.');
      const chips = t.all('.topbar .chip').map(t.text);
      if (chips[0] !== 'Claude · 0 tokens · est. $0.00 this month' || chips[1] !== 'No account yet')
        throw Error('Unexpected top bar: ' + chips.join(' | '));
      t.plainCopy();
    });
    await shot('01-request.png');
    await ui(async () => {
      const t = window.t;
      // There is no source-access notice anywhere: not in the checklist, not on any screen.
      if (t.has('Source-access notice') || t.has('source-access notice'))
        throw Error('The source-access notice is still shown.');
      // Without a key, a plain-language request is refused with the reason and a way forward.
      await t.fill('Your request', 'fire pump power sources');
      await t.click('Start');
      await t.waitFor('the refusal', () =>
        t.find('.global-message', (el) => t.text(el).includes('Add your Anthropic API key in Settings')),
      );
      await t.fill('Your request', '');
    });
    assert.equal(claude.state.calls.length, 0, 'nothing was sent without a key');

    // A screen that cannot be drawn says so and leaves the other screens working. The record used
    // here is the one that used to leave the window empty: a question that is not in this
    // version's form.
    {
      const realState = ws.state.bind(ws);
      const quiet = complaints.length;
      ws.state = async () => {
        const state = await realState();
        const at = new Date(clock.now()).toISOString();
        const damaged = {
          id: '00000000-0000-4000-8000-000000000001',
          kind: 'request',
          status: 'awaiting_user',
          request: 'a request with a damaged record',
          log: [],
          question: ['Which county is the site in?'],
          pullIds: [],
          jobIds: [],
          usage: { iterations: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, estCostUsd: 0 },
          model: '',
          createdAt: at,
          updatedAt: at,
        };
        return { ...state, runs: [damaged] };
      };
      win.webContents.send('codepull:changed');
      await ui(async () => {
        const t = window.t;
        await t.waitFor('the notice that the screen could not be shown', () =>
          t.has('CodePull could not show this screen'),
        );
        t.expect([
          'This is a display problem. Nothing in your library, plans or queue was changed.',
          'Details:',
        ]);
        if (!t.button('Try again')) throw Error('There is no way to try again.');
      });
      await shot('01b-screen-not-shown.png');
      await ui(async () => {
        const t = window.t;
        await t.go('Library');
        if (t.has('CodePull could not show this screen'))
          throw Error('One screen that could not be drawn took the others with it.');
        await t.go('Settings');
      });
      ws.state = realState;
      win.webContents.send('codepull:changed');
      await ui(async () => {
        const t = window.t;
        t.find('nav button', (el) => t.text(el).startsWith('New request'), document).click();
        // The page comes back once the record it is given can be drawn.
        await t.waitFor('the New request page again', () => {
          if (t.find('h1', (el) => t.text(el) === 'New request')) return true;
          t.button('Try again')?.click();
          return false;
        });
        if (t.has('CodePull could not show this screen')) throw Error('The notice stayed.');
      });
      const during = complaints.splice(quiet);
      assert.ok(during.length, 'the failure was logged');
      assert.ok(
        during.every((line) => /Cannot read properties|options|ScreenGuard|RunPanel/.test(line)),
        'only the damaged record was complained about: ' + during.join(' | '),
      );
    }

    // 2. Settings. Nothing to choose: the key, a spending limit, and everything else behind
    // "Show advanced settings" with the values CodePull chose.
    const fields = await ui(async (key) => {
      const t = window.t;
      await t.click('Add key');
      await t.waitFor('the Settings page', () => t.find('h1', (el) => t.text(el) === 'Settings'));
      const model = () => document.querySelector('select[name="model"]');
      const planner = () => document.querySelector('select[name="plannerModel"]');
      const inUse = () => t.text(t.find('[data-in-use]'));
      const toggle = () => t.find('[data-advanced-toggle]');
      // The first look at the page: a key field, a spending limit and no setting to choose.
      const hidden = [
        'select[name="model"]',
        'select[name="plannerModel"]',
        'input[name="textSharing"]',
        'input[name="visualFallback"]',
        'input[name="budgets.requestIterations"]',
        'input[name="pacing.minDelaySec"]',
        'input[name="stalenessDays"]',
        'input[name="showBrowser"]',
      ];
      const shownEarly = hidden.filter((selector) => document.querySelector(selector));
      if (shownEarly.length) throw Error('Shown before advanced settings were asked for: ' + shownEarly);
      for (const words of ['Export diagnostics', 'Wipe all data', 'Refresh models', 'Pacing'])
        if (t.has(words)) throw Error('Shown before advanced settings were asked for: ' + words);
      if (toggle().getAttribute('aria-expanded') !== 'false' || !t.has('Show advanced settings'))
        throw Error('The advanced settings do not start hidden.');
      t.expect([
        'Your Anthropic API key and a spending limit. CodePull has chosen everything else.',
        'Once a key is saved, CodePull picks the Claude model for you.',
        'CodePull has chosen values that work. You do not need to change any of them.',
        'Monthly spending limit for Claude, in US dollars',
        'every call to Claude stops',
        'What leaves this computer',
      ]);
      const limit = document.querySelector('input[name="spendLimitUsd"]');
      if (limit.value !== '200') throw Error('The spending limit starts at ' + limit.value);
      await t.fill('Anthropic API key', key);
      await t.click('Save key');
      await t.waitFor('the saved key', () =>
        t.has('API key saved. CodePull chose the Claude model for you.'),
      );
      // An Opus for requests and for plans, without the user choosing anything.
      await t.waitFor('the model in use', () =>
        /^CodePull uses claude-opus-5-5 for your requests and your project plans\./.test(inUse()),
      );
      t.expect(['Key saved', 'of your $200.00 limit']);
      if (model()) throw Error('Saving a key showed the model lists.');
      if (JSON.stringify(await window.codepull.state()).includes(key))
        throw Error('The key reached the renderer.');

      // The spending limit is the one value on the first page. A refused value stays in place and
      // does not open the advanced settings.
      t.type(limit, '-1');
      await t.click('Save settings');
      await t.waitFor('the refused limit', () =>
        t.find('.field-error', (el) => t.text(el) === 'Enter a whole number from 0 to 100,000.'),
      );
      if (model()) throw Error('A refused spending limit opened the advanced settings.');
      t.type(limit, '350');
      await t.click('Save settings');
      await t.waitFor(
        'the saved limit',
        () => t.has('Settings saved.') && t.has('of your $350.00 limit'),
      );
      await t.idle();
      t.type(limit, '200');
      await t.click('Save settings');
      await t.waitFor('the limit as it was', () => t.has('of your $200.00 limit'));
      await t.idle();

      // Everything else is one click away, and is remembered.
      toggle().click();
      await t.waitFor('the advanced settings', () => model() && !model().disabled);
      if (toggle().getAttribute('aria-expanded') !== 'true' || !t.has('Hide advanced settings'))
        throw Error('The toggle does not say the advanced settings are shown.');
      const stillHidden = hidden.filter((selector) => !document.querySelector(selector));
      if (stillHidden.length) throw Error('Missing from the advanced settings: ' + stillHidden);
      if (localStorage.getItem('codepull.settings.advanced') !== '1')
        throw Error('Showing the advanced settings was not remembered.');
      const offered = [...model().options].map((o) => o.value);
      if (offered.join() !== ',claude-opus-5-5,claude-sonnet-5-5')
        throw Error('The model list is not Automatic and the list the key offers: ' + offered);
      // Both are automatic, and each says what automatic stands for now.
      if (model().value !== '' || planner().value !== '')
        throw Error(
          'A model was picked for the user by name: ' + model().value + ', ' + planner().value,
        );
      for (const select of [model(), planner()])
        if (t.text(select.options[0]) !== 'Automatic: claude-opus-5-5')
          throw Error('Automatic reads: ' + t.text(select.options[0]));
      t.expect(['Model for requests', 'Model for project plans', 'Refresh models']);

      // What Claude may see, one sentence each.
      const sharing = t.all('input[name="textSharing"]');
      if (sharing.length !== 3 || sharing.find((i) => i.checked).value !== 'outline')
        throw Error('Unexpected text-sharing choices.');
      t.expect([
        'Section headings and code text stay on this computer.',
        'Claude also gets heading titles',
        'up to 800 characters at a time',
        'The cost is an estimate',
      ]);
      // No pull has a ceiling of its own any more: the monthly limit is what bounds Claude.
      if (document.querySelector('[data-ceiling]') || t.has('fixed token budget'))
        throw Error('A token budget is still described.');
      // A model picked by hand wins over automatic, and automatic can be chosen again.
      t.type(model(), 'claude-sonnet-5-5');
      await t.waitFor('the unsaved pick', () => t.has('You have unsaved changes.'));
      await t.click('Save settings');
      await t.waitFor('the model picked by hand', () =>
        /^CodePull uses claude-sonnet-5-5 for requests and claude-opus-5-5 for project plans\./.test(
          inUse(),
        ),
      );
      await t.idle();
      t.type(model(), '');
      await t.click('Save settings');
      await t.waitFor('automatic again', () => /for your requests and your project plans/.test(inUse()));
      await t.idle();

      // A value below the hard limit is refused in place, and nothing is saved.
      t.type(document.querySelector('input[name="pacing.minDelaySec"]'), '3');
      await t.click('Save settings');
      await t.waitFor('the refused value', () =>
        t.find('.field-error', (el) => t.text(el) === 'Enter a whole number from 6 to 600.'),
      );
      if (
        document.querySelector('input[name="pacing.minDelaySec"]').getAttribute('aria-invalid') !==
        'true'
      )
        throw Error('The field is not marked invalid.');
      t.expect('1 value is outside the limits. Nothing was saved.');
      // A refused value in the hidden part is never refused out of sight: the part is shown again.
      toggle().click();
      await t.waitFor('the hidden advanced settings', () => !model());
      await t.click('Save settings');
      await t.waitFor('the refused value, shown again', () =>
        t.find('.field-error', (el) => t.text(el) === 'Enter a whole number from 6 to 600.'),
      );
      if (toggle().getAttribute('aria-expanded') !== 'true')
        throw Error('The advanced settings stayed hidden over a refused value.');
      const delay = document.querySelector('input[name="pacing.minDelaySec"]');
      // The main process refuses the same value by itself.
      const refusal = await window.codepull.settings({ pacing: { minDelaySec: 3 } }).then(
        () => 'accepted',
        (e) => e.message,
      );
      if (!/pacing\.minDelaySec/.test(refusal)) throw Error('The main process answered: ' + refusal);
      // An allowed value that is quicker than the default carries a caution.
      t.type(delay, '8');
      await t.waitFor('the caution', () => t.has('Faster than the defaults.'));
      t.type(delay, '12');
      await t.waitFor('the caution to clear', () => !t.has('Faster than the defaults.'));

      const numbers = t.all('input[type="number"]').map((input) => ({
        name: input.name,
        min: Number(input.min),
        max: Number(input.max),
        value: Number(input.value),
        note: t.text(input.closest('label').querySelector('small')),
      }));

      // There is one way of working and no notice to accept. Looking at the page is on unless the
      // user turns it off, and the page says what that sends.
      if (t.find('label.choice', (el) => /^(Assisted|Automated)/.test(t.text(el))))
        throw Error('An access-mode choice is still offered.');
      if (document.querySelector('input[name="acceptedTerms"]') || t.has('Source-access notice'))
        throw Error('The source-access notice is still offered.');
      t.expect([
        'CodePull opens each page for you in your own signed-in session',
        'Let Claude look at the page when CodePull cannot find a section on it',
        'On unless you turn it off.',
        'it also sends screenshots of that page, which show code text',
      ]);
      // Tokens are not capped. Steps and the plan size are, and each one says what it means.
      if (document.querySelector('input[name$="InputTokens"], input[name$="OutputTokens"]'))
        throw Error('A token limit is still offered.');
      t.expect([
        'Tokens are not capped for anything Claude does',
        'pauses to ask after 60 minutes of work',
        'A step is one call to Claude',
        'The most sections Claude may put in one plan.',
        'keeps wording on a page from steering Claude',
      ]);
      if (!document.querySelector('input[name="visualFallback"]').checked)
        throw Error('Looking at the page does not start on.');
      const refusedMode = await window.codepull.settings({ automationMode: 'automated' }).then(
        () => 'accepted',
        (e) => e.message,
      );
      if (refusedMode === 'accepted') throw Error('The main process took an access-mode setting.');
      await t.click('Save settings');
      await t.waitFor('the saved settings', () => t.has('Settings saved.'));
      t.expect([
        'Everything is saved.',
        'What leaves this computer',
        'Requests to UpCodes',
        'Anthropic API calls',
        'UpCodes reader version',
        'CodePull version',
        'Export diagnostics',
        'Delete all content',
        'Keeps your settings, your API key, your accounts with their saved',
        'Wipe all data',
        'never moves a pull to another account by itself',
      ]);
      // Deleting all content is behind typing the word, and says what stays.
      await t.click('Delete all content…');
      const clearAll = () => t.button('Delete all content');
      await t.waitFor('the delete dialog', () => t.has('Type DELETE to confirm'));
      t.expect('Your settings, API key, accounts, saved passwords and sign-ins stay');
      if (clearAll()) throw Error('Deleting is offered before the word is typed.');
      await t.fill('Type DELETE to confirm', 'delete');
      if (clearAll()) throw Error('Deleting accepts the wrong word.');
      await t.fill('Type DELETE to confirm', 'DELETE');
      await t.waitFor('the armed delete button', clearAll);
      await t.click('Keep my content');
      // Wiping is behind typing the word.
      await t.click('Wipe all data…');
      const wipe = () => t.button('Wipe everything and restart');
      await t.waitFor('the wipe dialog', () => t.has('Type WIPE to confirm'));
      if (wipe()) throw Error('Wipe is offered before the word is typed.');
      await t.fill('Type WIPE to confirm', 'wipe');
      if (wipe()) throw Error('Wipe accepts the wrong word.');
      await t.fill('Type WIPE to confirm', 'WIPE');
      await t.waitFor('the armed wipe button', wipe);
      await t.click('Keep my data');
      t.plainCopy();
      return numbers;
    }, KEY);
    // Every limit the page shows is the limit the main process enforces.
    {
      const field = fields.find((f) => f.name === 'spendLimitUsd');
      assert.ok(field, 'the spending limit is on the Settings page');
      assert.deepEqual(
        [field.min, field.max, field.value],
        [spendLimit.min, spendLimit.max, spendLimit.initial],
      );
      assert.match(field.note, /0 means no limit\. Allowed: 0 to 100,000 dollars · default 200\./);
    }
    for (const [group, limits] of [
      ['pacing', pacingLimits],
      ['budgets', budgetLimits],
    ])
      for (const [key, limit] of Object.entries(limits)) {
        const field = fields.find((f) => f.name === group + '.' + key);
        assert.ok(field, group + '.' + key + ' is on the Settings page');
        assert.deepEqual(
          [field.min, field.max, field.value],
          [limit.min, limit.max, limit.initial],
          key,
        );
        assert.ok(
          field.note.includes('default ' + limit.initial.toLocaleString()),
          key + ' shows its default: ' + field.note,
        );
        if (group === 'pacing') assert.match(field.note, /^Hard limit: /, key);
      }
    assert.equal(store.settings().pacing.minDelaySec, 12, 'the refused value was not saved');
    assert.ok(!('acceptedTerms' in store.settings()));
    assert.equal(store.settings().visualFallback, true);
    assert.equal(store.settings().spendLimitUsd, 200);
    assert.equal(store.settings().model, '', 'no model is stored as the user’s pick');
    assert.equal((await ws.state()).claude.model, 'claude-opus-5-5');
    assert.equal((await ws.state()).claude.plannerModel, 'claude-opus-5-5');

    // 3. An account: added, signed in by hand in its own window, confirmed with Done.
    await ui(async () => {
      const t = window.t;
      await t.go('Accounts');
      await t.click('Add account');
      await t.fill('Name for this account', 'Work subscription');
      await t.click('Add account');
      await t.waitFor('the new account', () =>
        t.find(
          '.job-row',
          (el) => el.dataset.account === 'Work subscription' && t.text(el).includes('Sign-in needed'),
        ),
      );
      t.expect(['Default', 'Not checked yet', 'Page loads: 0 of 40 this hour · 0 of 250 today']);
    });
    const A = (await ws.state()).accounts[0];
    const siteA = serve(A.id);
    await ui(async () => {
      const t = window.t;
      const row = () => t.find('.job-row', (el) => el.dataset.account === 'Work subscription');
      await t.click('Open sign-in window', row);
      await t.waitFor('the open account window', () => t.text(row()).includes('Window open'));
      t.expect('the queue leaves this account alone', row());
      await t.click('Done, check sign-in', row);
      await t.waitFor(
        'the signed-in account',
        () => t.text(row()).includes('Signed in') && !t.text(row()).includes('Window open'),
      );
      t.expect(['Sign-in confirmed'], row());
      t.expect(
        ['structure only, no text', 'Save page outline', 'Clear browser data'],
        row().parentElement,
      );
      t.plainCopy();
      await t.go('New request');
      const steps = await t.waitFor('the finished checklist', () => {
        const items = t.all('[aria-label="Setup checklist"] li');
        return items.length === 2 && items.every((li) => li.dataset.done === 'true') && items;
      });
      t.expect(['Key saved', '1 signed in', '2 of 2 done'], steps[0].closest('section'));
      t.expect('Work subscription', t.find('.topbar .account-indicator'));
    });

    // 4. An exact request from the form, through the queue, to the opened pull.
    await ui(async () => {
      const t = window.t;
      await t.click('Enter exact section');
      t.expect('Claude is not used and no API key is needed.');
      const place = await t.fill('Jurisdiction', 'California');
      await t.waitFor(
        'the jurisdiction picked by name',
        () => place.value === 'california' && t.has('No saved code list for California yet'),
      );
      await t.click('Read the list from UpCodes (one page load)');
      await t.waitFor('the code list', () => t.has('2 saved codes for California'));
      const code = await t.fill('Code', 'Example Electrical Code 2022');
      await t.waitFor(
        'the code picked by title, with its edition',
        () =>
          code.value === 'example-electrical-code-2022' && t.control('Edition (year)').value === '2022',
      );
      await t.fill('Section', '695.3');
      await t.click('Start');
      await t.waitFor('the outcome', () => t.panel() && t.text(t.panel()).includes('Finished'));
      t.expect(
        [
          'Resolved without Claude: example-electrical-code-2022 § 695.3 (california).',
          'Queued. The pull runs at a human pace.',
          'Resolved without Claude. No tokens were used.',
        ],
        t.panel(),
      );
      await t.click('Open pull', t.panel, 90000);
      await t.waitFor('the viewer', () => t.find('h1', (el) => t.text(el) === 'Section 695.3'));
      t.expect([/Pulled .+ · Work subscription/, 'Needs review', 'As adopted by the jurisdiction']);
      t.expect(/Source-standard pointers \(\d+\) · not followed/);
      const cited = (section) => t.find('.reference-list li', (li) => li.dataset.reference === section);
      t.expect('Part of this pull', cited('695.3(A)(1)'));
      if (t.button('Queue pull', cited('695.3(A)(1)')))
        throw Error('A part of this section is offered as a separate pull.');
      await t.click('Queue pull', () => cited('695.4(B)(2)'));
      await t.waitFor('the queued cross-reference', () => t.has('§ 695.4(B)(2) is in the pull queue.'));
      await t.waitFor(
        'the pulled cross-reference',
        () =>
          t.text(cited('695.4(B)(2)')).includes('In your library · pulled') &&
          t.button('Open pull', cited('695.4(B)(2)')),
        90000,
      );
      t.plainCopy();
    });
    await shot('06-viewer.png');
    await shot('06-viewer-whole.png', true);
    assert.deepEqual(
      siteA.state.requests.filter((p) => !p.startsWith('/viewer/')),
      ['/', '/codes/california'],
      'the code list was read once, on request',
    );
    assert.equal(claude.state.calls.length, 0, 'exact requests never call Claude');

    // Asking for the same section again is answered from the library: no page is loaded.
    const loadsSoFar = siteA.state.requests.length;
    await ui(async () => {
      const t = window.t;
      await t.startExact({ section: '695.3', account: 'Work subscription' });
      t.expect(
        [
          'Already in the library. No page was loaded.',
          '§ 695.3 is already in your library.',
          /Already in your library · pulled \w+ \d+, \d{4}/,
          'Already in library',
        ],
        t.panel(),
      );
      if (!t.button('Open pull', t.panel()))
        throw Error('A saved section cannot be opened from the request.');
    });
    assert.equal(siteA.state.requests.length, loadsSoFar, 'the saved section loaded no page');

    // A typed slug, a source page address and model text; then a subsection that the page prints
    // without a heading of its own, which is narrowed and says so.
    await ui(async (address) => {
      const t = window.t;
      await t.startExact({
        section: '903.4',
        account: 'Work subscription',
        jurisdiction: 'colorado',
        code: 'example-fire-code-2024',
        edition: '2024',
        basis: 'model_via_unamended_page',
        sourceUrl: address,
      });
      t.expect([
        'Colorado',
        'No saved code list for Colorado yet. Type the code’s short name from the page address',
      ]);
      await t.waitFor('the fire code pull', () => t.button('Open pull', t.panel()), 90000);
      await t.startExact({ section: '695.4(B)(1)(a)', account: 'Work subscription' });
      await t.click('Open pull', t.panel, 90000);
      await t.waitFor('the narrowed pull', () =>
        t.find('h1', (el) => t.text(el) === 'Section 695.4(B)(1)'),
      );
      t.expect([
        'Note on this pull:',
        'The page prints no separate heading for § 695.4(B)(1)(a).',
        'Notes are never printed in the documents.',
      ]);
    }, fixture.origin + fixture.chapter9);

    // 5. A plain-language request: Claude asks one question, answered with an option button.
    claude.state.turns = [
      () => [
        call('ask_user', {
          question: 'Which edition of the Example Electrical Code?',
          options: ['2022', '2019'],
        }),
      ],
      (r) => {
        assert.equal(r[0].user_answer ?? r[0].answer, '2022', JSON.stringify(r[0]));
        return [
          call('resolve_code', {
            code_name: 'Example Electrical Code',
            edition: '2022',
            jurisdiction: 'california',
            section: '695.4(B)',
          }),
        ];
      },
      (r) => [call('enqueue', { single: { ref: r[0].candidates[0].ref, account_id: A.id } })],
      (r) => {
        assert.equal(r[0].job_ids.length, 1, JSON.stringify(r[0]));
        return 'Queued § 695.4(B). It will appear in the library when the pull finishes.';
      },
    ];
    await ui(async () => {
      const t = window.t;
      await t.go('New request');
      await t.click('Use a written request');
      await t.fill('Your request', 'Example Electrical Code 695.4(B) in California');
      await t.click('Start');
      await t.waitFor('the question', () => t.panel() && t.text(t.panel()).includes('Waiting for you'));
      t.expect(['Which edition of the Example Electrical Code?', 'Waiting for your answer.'], t.panel());
      if (!t.button('2022', t.panel()) || !t.button('2019', t.panel()) || !t.button('Stop', t.panel()))
        throw Error('The question does not offer its answers and Stop.');
      if (!t.control('Or answer in your own words', t.panel()) || t.button('Send answer', t.panel()))
        throw Error('The question needs a text field, with Send held back until something is typed.');
      if (!t.find('.nav-item .nav-alert', () => true, document))
        throw Error('The navigation does not show that a request is waiting.');
      if (t.panel().querySelector('[role="log"]')?.getAttribute('aria-live') !== 'polite')
        throw Error('The progress log is not a live region.');
      t.panel().scrollIntoView({ block: 'start' });
    });
    await shot('02-run.png');
    const asked = claude.state.calls.length;
    await ui(async () => {
      const t = window.t;
      await t.click('2022', t.panel);
      await t.waitFor('the finished request', () => t.text(t.panel()).includes('Finished'));
      t.expect(
        [
          'You answered: 2022',
          'Queued § 695.4(B). It will appear in the library when the pull finishes.',
          /Claude · claude-opus-5-5 · 4 steps · [\d.,]+K? tokens · est\. /,
        ],
        t.panel(),
      );
      await t.waitFor('the pulled section', () => t.button('Open pull', t.panel()), 90000);
      t.expect('Done', t.panel());
      const usage = t.text(t.find('.topbar .token-meter'));
      if (!/^Claude · [\d.]+K tokens · est\. (under )?\$[\d.]+ this month$/.test(usage))
        throw Error('The usage chip reads: ' + usage);
      t.expect(['Recent requests', 'Example Electrical Code 695.4(B) in California']);
    });
    assert.equal(asked, 1, 'nothing ran while the question was open');
    assert.equal(claude.state.turns.length, 0, 'every recorded turn was used');

    // A request that reaches its limit stops and asks. The user decides whether it continues.
    await ui(async () => {
      const t = window.t;
      await t.go('Settings');
      t.type(document.querySelector('input[name="budgets.requestIterations"]'), '2');
      await t.waitFor('the unsaved change', () => t.has('You have unsaved changes.'));
      await t.click('Save settings');
      await t.waitFor('the saved limit', () => t.has('Everything is saved.'));
      await t.idle();
    });
    assert.equal(store.settings().budgets.requestIterations, 2);
    claude.state.turns = [
      () => [call('search_library', { query: 'sample pump continuity' })],
      () => [call('search_library', { query: 'sample pump power' })],
      () => 'Both sections are already in your library.',
    ];
    await ui(async () => {
      const t = window.t;
      const fresh = t.fresh;
      await t.go('New request');
      await t.fill('Your request', 'What do I already have about sample pump continuity?');
      t.markShown();
      await t.click('Start');
      await t.waitFor(
        'the limit question',
        () => fresh() && t.text(fresh()).includes('Waiting for you'),
      );
      t.expect(
        [
          'This run reached its limit of 2 steps. Continue with another allowance of the same size?',
          'Reached a limit. Waiting for your decision.',
          'You can change these limits in Settings: the monthly spending limit, and the step limits under the advanced settings.',
        ],
        fresh(),
      );
      const offered = t.all('button', fresh()).map(t.text);
      if (offered.join() !== 'Continue,Stop') throw Error('The limit question offers: ' + offered);
      if (t.all('input', fresh()).length) throw Error('A limit question offers free text.');
      await t.click('Continue', fresh);
      await t.waitFor('the continued request', () => t.text(fresh()).includes('Finished'));
      t.expect(
        ['Continuing with another allowance.', 'Both sections are already in your library.', '3 steps'],
        fresh(),
      );
    });
    assert.equal(claude.state.turns.length, 0);
    await ws.settings({ budgets: { requestIterations: budgetLimits.requestIterations.initial } });

    // The month's spending limit is a kill switch. With the month's estimate at the limit, nothing
    // calls Claude: the top bar and the form say so, a request does not start, and a pull by
    // section number still does. Raising the limit lifts it.
    const thisMonth = new Date().toISOString().slice(0, 7);
    store.run('UPDATE claude_months SET est_cost_usd=est_cost_usd+5 WHERE month=?', thisMonth);
    await ws.settings({ spendLimitUsd: 5 });
    assert.equal((await ws.state()).claude.spend.reached, true);
    assert.equal((await ws.state()).claude.available, false);
    const sentBeforeStop = claude.state.calls.length;
    await ui(async () => {
      const t = window.t;
      const meter = () => t.text(t.find('.token-meter'));
      await t.go('New request');
      await t.waitFor('the stopped top bar', () => meter().startsWith('Claude stopped at your limit'));
      t.expect([
        "Claude is stopped: this month's estimated cost reached your limit of $5. Raise the limit in Settings to go on, or wait for next month.",
        'type an exact request such as',
        'Raise the limit in Settings',
      ]);
      await t.fill('Your request', 'What do I have about sample pumps?');
      await t.click('Start');
      await t.waitFor('the refusal at the limit', () =>
        t.find('.global-message', (el) => t.text(el).includes('Claude is stopped')),
      );
      t.find('.global-message button').click();
      await t.fill('Your request', '');
      // Settings says so beside the limit, and against the month's usage.
      await t.go('Settings');
      t.expect(['Claude is stopped.', 'of your $5.00 limit']);
    });
    assert.equal(claude.state.calls.length, sentBeforeStop, 'nothing was sent past the limit');
    store.run('UPDATE claude_months SET est_cost_usd=est_cost_usd-5 WHERE month=?', thisMonth);
    await ws.settings({ spendLimitUsd: spendLimit.initial });
    assert.equal((await ws.state()).claude.spend.reached, false);
    await ui(async () => {
      const t = window.t;
      await t.waitFor('the top bar as it was', () =>
        t.text(t.find('.token-meter')).startsWith('Claude ·'),
      );
      if (t.has('Claude is stopped.')) throw Error('Settings still says Claude is stopped.');
      await t.go('New request');
    });

    // A working request can be stopped, and a stopped or refused request can be picked up again.
    claude.state.turns = [() => hang];
    const beforeRefusal = claude.state.calls.length + 1;
    await ui(async () => {
      const t = window.t;
      const fresh = t.fresh;
      await t.fill('Your request', 'A slow question about standby samples');
      t.markShown();
      await t.click('Start');
      await t.waitFor('the working request', () => fresh() && t.text(fresh()).includes('Working'));
      t.expect('Pages load at a human pace, so this can take a minute.', fresh());
      if (t.control('Your request').value !== '') throw Error('The form kept the started request.');
      await t.click('Stop', fresh);
      await t.waitFor(
        'the stopped request',
        () => t.text(fresh()).includes('Stopped') && !t.button('Stop', fresh()),
      );
      await t.click('Edit and start again', fresh);
      await t.waitFor(
        'the request back in the box',
        () => t.control('Your request').value === 'A slow question about standby samples',
      );
      // A request that carries a password is refused before anything is sent.
      await t.fill('Your request', 'fire pump sections, my password: hunter2-very-secret');
      t.markShown();
      await t.click('Start');
      await t.waitFor(
        'the refused request',
        () => fresh() && t.text(fresh()).includes('Could not finish'),
      );
      t.expect('Remove the credential from the request before sending it to Claude.', fresh());
      // Nor is it kept or shown: the request is listed with the password taken out.
      t.expect('fire pump sections, my [redacted]', fresh());
      await t.fill('Your request', '');
      if (document.body.innerText.includes('hunter2-very-secret'))
        throw Error('The password typed into a request is shown on the page.');
    });
    assert.equal(claude.state.calls.length, beforeRefusal, 'a request with a password is never sent');
    assert.ok(
      !JSON.stringify(ws.store.all('SELECT * FROM agent_runs')).includes('hunter2-very-secret'),
      'a password typed into a request is not stored',
    );

    // 6. A project: notes, a drafted plan, a corrected fact, a re-plan, edits, approval, the queue.
    const notes =
      'Two-storey lab building in Sacramento, California. Example Electrical Code 2022 applies. ' +
      'One electric fire pump with a standby generator.';
    const facts = (stories, storiesQuote) => ({
      location: {
        city: {
          id: 'city',
          value: 'Sacramento',
          confidence: 'stated',
          source_quote: 'Sacramento, California',
        },
        state: {
          id: 'state',
          value: 'California',
          confidence: 'stated',
          source_quote: 'Sacramento, California',
        },
      },
      adopted_codes: [
        {
          id: 'code',
          value: { code_name: 'Example Electrical Code', edition: '2022' },
          confidence: 'stated',
          source_quote: 'Example Electrical Code 2022 applies',
        },
      ],
      occupancy: {},
      building: {
        stories: { id: 'stories', value: stories, confidence: 'stated', source_quote: storiesQuote },
      },
      fire_protection: {
        fire_pump: {
          id: 'pump',
          value: { present: true, driver: 'electric' },
          confidence: 'stated',
          source_quote: 'One electric fire pump',
        },
        // The notes never say this, so it cannot be shown as stated.
        sprinklers: {
          id: 'sprinklers',
          value: { present: true },
          confidence: 'stated',
          source_quote: 'fully sprinklered',
        },
      },
      electrical: {
        generators: {
          id: 'gen',
          value: { present: true, purpose: 'standby' },
          confidence: 'stated',
          source_quote: 'standby generator',
        },
      },
      hazardous: {},
      other: [],
      open_questions: [],
    });
    const planned = (reasonFor6955) =>
      call('plan_pulls', {
        title: 'Sacramento lab building',
        items: [
          {
            code_name: 'Example Electrical Code',
            edition: '2022',
            jurisdiction: 'california',
            section: '695.4',
            reason: 'Continuity of power for the electric fire pump.',
            evidence_fact_ids: ['pump'],
          },
          {
            code_name: 'Example Electrical Code',
            edition: '2022',
            jurisdiction: 'california',
            section: '695.5',
            reason: reasonFor6955,
            evidence_fact_ids: ['pump'],
          },
        ],
      });
    claude.state.turns = [
      () => [call('record_project_facts', facts(2, 'Two-storey'))],
      (r) => {
        assert.equal(r[0].ok, true, JSON.stringify(r[0]));
        return [planned('Transformers serving the fire pump.')];
      },
      (r) => {
        assert.equal(r[0].accepted, 2, JSON.stringify(r[0]));
        return [call('enqueue', { plan_id: r[0].plan_id })];
      },
      (r) => {
        assert.equal(r[0].error.code, 'not_approved');
        return 'Drafted 2 sections for the Sacramento lab building. The plan awaits your approval.';
      },
    ];
    await ui(async (text) => {
      const t = window.t;
      await t.go('New request');
      await t.click('Project plan');
      await t.fill('Project description', text);
      await t.click('Start');
      await t.click('Review plan', t.panel, 60000);
      await t.waitFor('the plan review', () => t.find('h1', (el) => t.text(el) === 'Review plan'));

      // Facts come before the sections, and anything Claude was not told is marked.
      const fact = (label) =>
        t.find('.facts-table tbody tr', (tr) => t.text(tr.querySelector('th')) === label);
      const table = t.find('.facts-table');
      const items = t.find('.items-table');
      if (!(table.compareDocumentPosition(items) & Node.DOCUMENT_POSITION_FOLLOWING))
        throw Error('The facts do not come before the sections.');
      const guessed = fact('Fire protection · Sprinklers');
      if (guessed.dataset.confidence !== 'inferred' || !guessed.classList.contains('row-attention'))
        throw Error('An inferred fact is not marked.');
      t.expect(['Inferred', 'Claude worked this out. Check it.', 'which is not in your notes'], guessed);
      t.expect(['1 fact is inferred or unknown.', 'One electric fire pump']);
      const pump = fact('Fire protection · Fire pump').querySelector('input');
      if (
        pump.value !== 'Present: Yes; Driver: electric' ||
        pump.getAttribute('aria-label') !== 'Value for Fire protection · Fire pump'
      )
        throw Error('The fire pump fact reads: ' + pump.value);
      if (fact('Building · Stories').dataset.confidence !== 'stated')
        throw Error('A stated fact is marked.');

      // Correct a fact and say more, then have Claude plan again.
      t.type(fact('Building · Stories').querySelector('input'), '3');
      await t.fill('Anything to add before a re-plan', 'The building has three storeys.');
    }, notes);
    assert.equal(claude.state.turns.length, 0);
    assert.equal(claude.state.calls.at(-1).model, 'claude-opus-5-5', 'planning uses its own model');
    const draftId = (await ws.state()).plans.find((p) => p.title === 'Sacramento lab building').id;
    assert.equal(
      (await ws.state()).jobs.filter((j) => j.planId === draftId).length,
      0,
      'nothing is queued before approval',
    );

    let replanned = '';
    claude.state.turns = [
      (r, body) => {
        replanned = JSON.stringify(body.messages);
        return [call('record_project_facts', facts(3, 'Building · Stories: 3'))];
      },
      () => [planned('Transformers serving the fire pump, as corrected.')],
      () => 'Planned again with three storeys.',
    ];
    await ui(async () => {
      const t = window.t;
      await t.click('Re-plan');
      await t.waitFor(
        'the revised plan',
        () => t.has('Plan revised. Review it before you approve.'),
        60000,
      );
      const fact = (label) =>
        t.find('.facts-table tbody tr', (tr) => t.text(tr.querySelector('th')) === label);
      const stories = fact('Building · Stories');
      if (stories.querySelector('input').value !== '3' || stories.dataset.confidence !== 'stated')
        throw Error('The corrected fact did not survive the re-plan.');
      t.expect('Transformers serving the fire pump, as corrected.');
      t.expect(['Project plan', 'Finished', 'Planned again with three storeys.'], t.panel());
      await t.click('Hide the re-plan progress');

      // Edit one section, add one, set the cross-reference limits.
      const row = (label) => t.find('.items-table tbody tr', (tr) => t.text(tr).includes(label));
      t.expect(
        ['From your notes: Fire protection · Fire pump', 'Will be pulled', 'As adopted'],
        row('§ 695.5'),
      );
      await t.click('Edit § 695.5');
      await t.fill('Why this section', 'Transformer sizing for the fire pump.');
      await t.click('Apply changes');
      await t.waitFor('the edited section', () =>
        t.text(row('§ 695.5')).includes('Transformer sizing for the fire pump.'),
      );
      await t.click('Add section');
      await t.waitFor(
        'the prefilled code',
        () => t.control('Code')?.value === 'example-electrical-code-2022',
      );
      await t.fill('Section', '695.1');
      await t.fill('Why this section', 'Scope of the fire pump article.');
      await t.click('Add to plan');
      await t.waitFor('the added section', () => t.text(row('§ 695.1')).includes('Added by you'));
      const include = row('§ 695.1').querySelector('input[type="checkbox"]');
      include.click();
      await t.waitFor('two selected sections', () => t.has('2 sections selected'));
      include.click();
      // A section that is already saved shows its pull date and needs no page load.
      await t.click('Add section');
      await t.fill('Section', '695.3');
      await t.fill('Why this section', 'Power sources, for comparison.');
      await t.click('Add to plan');
      await t.waitFor('the saved section', () =>
        /In library Pulled \w+ \d+, \d{4}/.test(t.text(row('§ 695.3'))),
      );
      t.expect('4 sections selected · 1 already in your library');
      await t.click('Remove § 695.3');
      await t.waitFor('the removed section', () => !row('§ 695.3'));
      t.type(document.querySelector('input[name="maxXrefDepth"]'), '1');
      t.type(document.querySelector('input[name="maxXrefTotal"]'), '3');
      await t.waitFor('the estimate', () => t.has('3 sections selected · 0 already in your library'));
      t.expect([
        '3 sections will be read from UpCodes: about 48 seconds at your pacing, one page load about every 16 seconds.',
        'Cross-references can add up to 3 more, about 48 seconds more at most.',
        'References to other standards are listed in each pull and never followed.',
        // What Claude may cost on the pulls, cross-references included, and what drafting cost.
        /Claude: nothing for a section CodePull finds by itself.*\$\d+\.\d\d is left under this month’s limit\./,
        /Drafting this plan cost est\. (under )?\$[\d.]+\./,
      ]);
      await t.click('Save draft');
      await t.waitFor('the saved draft', () => t.has('Draft saved.'));
      await t.idle();
      window.scrollTo(0, 0);
      t.plainCopy();
    });
    await shot('03-plan.png');
    await shot('03-plan-whole.png', true);
    assert.equal(claude.state.turns.length, 0);
    for (const words of [
      'Corrections from me',
      'Building · Stories: 3',
      'The building has three storeys.',
    ])
      assert.ok(replanned.includes(words), 'the re-plan carried: ' + words);
    let plan = store.plan(draftId);
    assert.equal(plan.status, 'draft');
    assert.equal(plan.facts.find((f) => f.id === 'stories').value, '3');
    assert.deepEqual(
      plan.items.map((i) => [i.section, i.included, i.reason]),
      [
        ['695.4', true, 'Continuity of power for the electric fire pump.'],
        ['695.5', true, 'Transformer sizing for the fire pump.'],
        ['695.1', true, 'Scope of the fire pump article.'],
      ],
    );
    assert.deepEqual([plan.maxXrefDepth, plan.maxXrefTotal, plan.maxXrefPerParent], [1, 3, 5]);

    const modelCalls = claude.state.calls.length;
    await ui(async () => {
      const t = window.t;
      await t.click('Approve & run');
      await t.waitFor('the queue', () => t.find('h1', (el) => t.text(el) === 'Pull queue'));
      const bar = () => t.find('.plan-progress', (el) => el.dataset.plan === 'Sacramento lab building');
      await t.waitFor('the plan progress', () => bar() && /\d of \d done/.test(t.text(bar())));
      await t.waitFor('the finished plan', () => t.text(bar()).includes('4 of 4 done'), 120000);
      const progress = bar().querySelector('[role="progressbar"]');
      if (
        progress.getAttribute('aria-valuenow') !== '4' ||
        progress.getAttribute('aria-valuemax') !== '4'
      )
        throw Error('The progress bar does not report 4 of 4.');
      await t.click('Show only this plan', bar);
      const rows = await t.waitFor('the four pulls of the plan', () => {
        const found = t.all('.job-row');
        return found.length === 4 && found.every((row) => t.text(row).includes('Done')) && found;
      });
      const followed = rows.find((row) => row.dataset.section === '700.12');
      t.expect(['Cross-reference', 'Why: Referenced by § 695.4.', 'Attempt 1 of'], followed);
      if (rows.some((row) => !t.button('Open pull', row)))
        throw Error('A finished pull cannot be opened.');
      if (t.find('.job-row [role="status"]') === undefined)
        throw Error('Job states are not live regions.');
      t.type(t.find('select[aria-label="Filter by plan"]'), '');
      t.plainCopy();
    });
    assert.equal(claude.state.calls.length, modelCalls, 'the queue needs no model');
    plan = store.plan(draftId);
    assert.equal(plan.status, 'complete');
    assert.deepEqual(
      plan.items.map((i) => [i.section, i.origin]),
      [
        ['695.4', 'project_fact'],
        ['695.5', 'project_fact'],
        ['695.1', 'user'],
        ['700.12', 'xref'],
      ],
    );

    // 7. Sign-in expires. The pull stops, nothing moves to another account, and the user signs in and retries.
    siteA.state.expired = true;
    await ui((request) => window.t.startExact(request), {
      section: '695.1',
      account: 'Work subscription',
      refresh: true,
    });
    let job = await jobIn('695.1', 'blocked');
    assert.equal(job.blockedReason, 'session_expired');
    await ui(async (id) => {
      const t = window.t;
      const banner = () => t.find('.banner-signin', () => true, document);
      await t.waitFor('the sign-in banner', banner);
      t.expect(
        [
          'Sign in to Work subscription to continue.',
          '1 pull is waiting for this account.',
          'CodePull never moves them to another account by itself.',
        ],
        banner(),
      );
      await t.go('Pull queue');
      const row = () => t.find('.job-row', (el) => el.dataset.job === id);
      await t.waitFor('the stopped pull', () => row() && t.text(row()).includes('Needs attention'));
      t.expect(
        ['Sign-in expired', 'Sign in again in the account window', 'Work subscription is not signed in'],
        row(),
      );
      for (const name of ['Sign in', 'Retry', 'Re-assign to…', 'Capture by hand', 'Cancel'])
        if (!t.button(name, row())) throw Error('A stopped pull does not offer ' + name + '.');
      const states = t.find('select[aria-label="Filter by state"]');
      t.type(states, 'attention');
      await t.waitFor(
        'only the pull that needs attention',
        () => t.all('.job-row').length === 1 && row(),
      );
      t.type(states, 'done');
      await t.waitFor('only finished pulls', () => t.all('.job-row').length > 1 && !row());
      t.type(states, '');
      await t.waitFor('every pull again', row);
      window.scrollTo(0, 0);
    }, job.id);
    await shot('04-queue.png');
    await shot('04-queue-whole.png', true);
    assert.ok(notices.some(([title]) => /Sign-in needed for Work subscription/.test(title)));
    await ui(async (id) => {
      const t = window.t;
      const row = () => t.find('.job-row', (el) => el.dataset.job === id);
      await t.click('Sign in', row);
      await t.waitFor('the open account window', () => t.button('I have signed in', row()));
    }, job.id);
    siteA.state.expired = false;
    await ws.driver.show(A.id, 'Work subscription', fixture.origin + '/home'); // the user signs in
    await ui(async (id) => {
      const t = window.t;
      const row = () => t.find('.job-row', (el) => el.dataset.job === id);
      await t.click('I have signed in', row);
      await t.waitFor('the banner to clear', () => !document.querySelector('.banner-signin'));
      t.expect('Needs attention', row());
      await t.click('Retry', row);
      await t.waitFor(
        'the retried pull',
        () => t.text(row()).includes('Done') && t.button('Open pull', row()),
        90000,
      );
    }, job.id);
    assert.equal((await ws.state()).jobs.find((j) => j.id === job.id).accountId, A.id);

    // A second account. Only an explicit choice moves a stopped pull to it.
    await ui(async () => {
      const t = window.t;
      await t.go('Accounts');
      await t.click('Add account');
      await t.fill('Name for this account', 'Second seat');
      await t.click('Add account');
      await t.waitFor('the second account', () =>
        t.find('.job-row', (el) => el.dataset.account === 'Second seat'),
      );
    });
    const B = (await ws.state()).accounts.find((a) => a.label === 'Second seat');
    const siteB = serve(B.id);
    await ui(async () => {
      const t = window.t;
      const row = () => t.find('.job-row', (el) => el.dataset.account === 'Second seat');
      await t.click('Open sign-in window', row);
      await t.click('Done, check sign-in', row);
      await t.waitFor('the second sign-in', () => t.text(row()).includes('Signed in'));
      if (!t.button('Make default', row()))
        throw Error('The second account cannot be made the default.');
    });
    siteA.state.paywalled = true;
    await ui((request) => window.t.startExact(request), {
      section: '700.16',
      account: 'Work subscription',
      refresh: true,
    });
    job = await jobIn('700.16', 'blocked');
    assert.equal(job.blockedReason, 'paywall');
    assert.equal(
      siteB.state.requests.filter((p) => p.startsWith('/viewer/')).length,
      0,
      'nothing moved by itself',
    );
    await ui(async (id) => {
      const t = window.t;
      await t.go('Pull queue');
      const row = () => t.find('.job-row', (el) => el.dataset.job === id);
      await t.waitFor(
        'the subscription stop',
        () => row() && t.text(row()).includes('Subscription needed'),
      );
      t.expect(['CodePull never purchases or signs up.', 'Work subscription is stopped.'], row());
      if (!t.button('Resume account', row()))
        throw Error('A stopped account cannot be resumed from the queue.');
      await t.click('Re-assign to…', row);
      const dialog = await t.waitFor('the re-assign dialog', () =>
        document.querySelector('dialog[open]'),
      );
      t.expect(
        [
          '§ 700.16',
          'belongs to Work subscription',
          'CodePull never moves a pull to another account by itself.',
        ],
        dialog,
      );
      const choice = t.control('Move it to');
      if ([...choice.options].map((o) => o.text).join() !== 'Second seat · signed in')
        throw Error('The account picker offers: ' + [...choice.options].map((o) => o.text));
    }, job.id);
    await shot('10-reassign.png');
    await ui(async (id) => {
      const t = window.t;
      const row = () => t.find('.job-row', (el) => el.dataset.job === id, document);
      await t.click('Re-assign');
      await t.waitFor('the move', () => t.has('Moved to Second seat. It is back in the queue.'));
      await t.waitFor(
        'the pull by the second account',
        () => t.text(row()).includes('Done') && t.text(row()).includes('Second seat'),
        90000,
      );
    }, job.id);
    assert.ok(store.logs().some((entry) => entry.event === 'manual_reassign'));
    assert.equal((await ws.state()).jobs.find((j) => j.id === job.id).accountId, B.id);
    siteA.state.paywalled = false;
    await ui(async () => {
      const t = window.t;
      await t.go('Accounts');
      const row = () => t.find('.job-row', (el) => el.dataset.account === 'Work subscription');
      t.expect(['Stopped', 'The site stopped this account'], row());
      await t.click('Resume', row);
      await t.waitFor(
        'the resumed account',
        () => t.has('Work subscription resumed.') && !t.button('Resume', row()),
      );
    });

    // 8. The site asks one account to slow down: every account pauses until the user resumes.
    siteA.state.limited = true;
    await ui((request) => window.t.startExact(request), {
      section: '695.5',
      account: 'Work subscription',
      refresh: true,
    });
    job = await jobIn('695.5', 'blocked');
    assert.equal(job.blockedReason, 'rate_limited');
    assert.equal((await ws.state()).automation.sitePaused, true);
    await ui(async (id) => {
      const t = window.t;
      const banner = () => t.find('.banner-site', () => true, document);
      await t.waitFor('the site-paused banner', banner);
      t.expect(
        ['Pulling is paused for every account.', 'complete it yourself in the account window'],
        banner(),
      );
      await t.go('Pull queue');
      if (!t.button('Resume', t.find('.page-title')) || t.button('Pause all'))
        throw Error('The queue does not offer Resume while the site is paused.');
      const row = () => t.find('.job-row', (el) => el.dataset.job === id);
      t.expect(['Asked to slow down', 'Needs attention'], row());
      t.expect(
        ['Stopped', /Page loads this hour \d+ of 40/],
        t.find('.pace-card', (el) => el.dataset.account === 'Work subscription'),
      );
    }, job.id);
    siteA.state.limited = false;
    await ui(async (id) => {
      const t = window.t;
      await t.click('Resume', () => t.find('.banner-site', () => true, document));
      await t.waitFor(
        'the banner to clear',
        () => !document.querySelector('.banner-site') && t.button('Pause all'),
      );
      const row = () => t.find('.job-row', (el) => el.dataset.job === id);
      await t.click('Resume account', row);
      await t.waitFor('the resumed account', () => !t.button('Resume account', row()));
      await t.idle();
      await t.click('Retry', row);
      await t.waitFor('the retried pull', () => t.text(row()).includes('Done'), 90000);
      // Pause all holds the queue, with its own banner, until Resume.
      await t.click('Pause all');
      const held = () => t.find('.banner-paused', () => true, document);
      await t.waitFor('the paused banner', held);
      t.expect('The pull queue is paused.', held());
      await t.click('Resume queue', held);
      await t.waitFor(
        'the queue to resume',
        () => !document.querySelector('.banner-paused') && t.button('Pause all'),
      );
    }, job.id);
    assert.equal((await ws.state()).automation.sitePaused, false);
    assert.equal((await ws.state()).paused, false);

    // 9. Pacing: while a page load waits its turn the countdown shows, and a running pull can be cancelled.
    clock.hold = true;
    await ui((request) => window.t.startExact(request), {
      section: '700.12',
      account: 'Work subscription',
      refresh: true,
    });
    job = await jobIn('700.12', 'searching');
    await ui(async (id) => {
      const t = window.t;
      await t.go('Pull queue');
      const card = () => t.find('.pace-card', (el) => el.dataset.account === 'Work subscription');
      const seconds = () => Number(/Next page load in (\d+) s/.exec(t.text(card()))?.[1]);
      await t.waitFor('the countdown', () => card() && seconds() > 0);
      t.expect(
        [
          'Waiting before the next page load',
          /Page loads this hour \d+ of 40/,
          /Page loads today \d+ of 250/,
        ],
        card(),
      );
      const first = seconds();
      await t.waitFor('the countdown to move', () => seconds() < first, 5000);
      const row = () => t.find('.job-row', (el) => el.dataset.job === id);
      t.expect('Finding the page', row());
      if (t.button('Retry', row()) || t.button('Capture by hand', row()))
        throw Error('A running pull offers more than Cancel.');
      await t.click('Cancel', row);
      await t.waitFor('the cancel dialog', () =>
        t.has('The pull in progress stops and nothing is saved.'),
      );
      await t.click('Cancel pull');
      await t.waitFor(
        'the cancelled pull',
        () => t.text(row()).includes('Cancelled') && t.has('Pull cancelled.'),
      );
    }, job.id);
    clock.hold = false;

    // 10. Capture by hand, the recovery for a pull CodePull could not read. With the queue paused
    // nothing is opened by the app; the user opens the page, highlights and captures.
    await ui(async () => {
      const t = window.t;
      await t.go('Pull queue');
      await t.click('Pause all');
      await t.waitFor('the paused queue', () => t.button('Resume'));
      await t.idle();
    });
    assert.equal(store.get('paused', false), true);
    const loads = siteA.state.requests.length;
    await ui((request) => window.t.startExact(request), {
      section: '700.12',
      account: 'Work subscription',
      refresh: true,
    });
    job = await jobIn('700.12', 'queued');
    await ui(async (id) => {
      const t = window.t;
      t.expect('Queued. The pull runs at a human pace.', t.panel());
      await t.go('Pull queue');
      const row = () => t.find('.job-row', (el) => el.dataset.job === id);
      t.expect('Waiting', row());
      if (t.button('Capture selection', row()))
        throw Error('Capture steps show before they are asked for.');
      await t.click('Capture by hand', row);
      await t.waitFor('the capture steps', () => t.button('Capture selection', row()));
      t.expect('highlight the whole section', row());
      await new Promise((resolve) => setTimeout(resolve, 500));
      window.scrollTo(0, 0);
    }, job.id);
    await shot('09-capture-by-hand.png');
    assert.equal(siteA.state.requests.length, loads, 'a paused queue loaded nothing by itself');
    assert.equal((await ws.state()).jobs.find((j) => j.id === job.id).status, 'queued');
    await ui(async (id) => {
      const t = window.t;
      await t.click('Open source page', () => t.find('.job-row', (el) => el.dataset.job === id));
      await new Promise((resolve) => setTimeout(resolve, 100));
      await t.idle();
    }, job.id);
    await ws.driver.evaluate(A.id, () => {
      // The user highlights § 700.12, from its heading to the next section.
      const range = document.createRange();
      range.setStartBefore(document.getElementById('700.12'));
      range.setEndBefore(document.getElementById('700.16'));
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return true;
    });
    await ui(async (id) => {
      const t = window.t;
      const row = () => t.find('.job-row', (el) => el.dataset.job === id);
      await t.click('Capture selection', row);
      await t.waitFor(
        'the captured section',
        () => t.has('Captured and saved to the library.') && t.text(row()).includes('Done'),
        90000,
      );
      await t.click('Open pull', row);
      await t.waitFor('the captured pull', () => t.find('h1', (el) => t.text(el) === 'Section 700.12'));
      // Close the account window the user opened, and let the queue run again.
      await t.go('Accounts');
      const account = () => t.find('.job-row', (el) => el.dataset.account === 'Work subscription');
      await t.click('Done, check sign-in', account);
      await t.waitFor('the closed window', () => !t.text(account()).includes('Window open'));
      await t.idle();
      await t.go('Pull queue');
      await t.click('Resume');
      await t.waitFor('the running queue', () => t.button('Pause all'));
      await t.idle();
    }, job.id);
    const captured = (await ws.state()).jobs.find((j) => j.id === job.id);
    assert.equal(captured.status, 'complete');
    assert.deepEqual(tree(captured.pullId).meta.heuristicsUsed, ['user_selected_section_boundary']);
    assert.equal(store.get('paused', false), false);

    // 11. The library: every badge, the pull date, and the two clean-up actions.
    const fire = (await ws.state()).pulls.find((p) => p.target.codeId === 'example-fire-code-2024');
    assert.equal(fire.isModelText, true);
    // An old pull whose text has since changed, to see the badges that say so.
    store.run(
      "UPDATE pulls SET pulled_at='2025-01-05T10:00:00.000Z',text_changed=1 WHERE id=?",
      fire.id,
    );
    await ws.settings({ stalenessDays: 30 });
    await ui(async () => {
      const t = window.t;
      await t.go('Library');
      const row = (title) => t.find('tbody tr', (tr) => t.text(tr).includes(title));
      await t.waitFor(
        'the stale pull',
        () => row('Example Fire Code 2024') && t.text(row('Example Fire Code 2024')).includes('Stale'),
      );
      t.expect(
        ['Model text', 'Text changed', 'Stale', '2025', '§ 903.4 · 2024'],
        row('Example Fire Code 2024'),
      );
      t.expect(['Needs review', 'Verified']);
      if (t.all('tbody tr').length < 10)
        throw Error('The library lists ' + t.all('tbody tr').length + ' pulls.');
      t.type(t.find('select[aria-label="Filter by status"]'), 'stale');
      await t.waitFor('the stale filter', () => t.all('tbody tr').length === 1);
      t.type(t.find('select[aria-label="Filter by status"]'), '');
      t.type(t.find('input[type="search"]'), 'standby samples');
      await t.waitFor(
        'the search result',
        () =>
          t.all('tbody tr').length >= 1 &&
          t.all('tbody tr').every((tr) => /700\.12|695\.4/.test(t.text(tr))),
      );
      t.type(t.find('input[type="search"]'), '');
      await t.click('Prune history');
      await t.waitFor('the prune dialog', () => t.has('keeps the newest 3 earlier versions'));
      await t.click('Prune history');
      await t.waitFor('the pruned history', () => t.has('Older versions pruned.'));
      // The trash says what it is, even with nothing in it.
      await t.click('Trash');
      await t.waitFor('the empty trash', () => t.has('The trash is empty'));
      t.expect('When you remove a pull from the library, it waits here');
      if (t.button('Empty trash…')) throw Error('An empty trash offers to be emptied.');
      await t.click('Close');
      // A pull removed by mistake waits in the trash with its files and comes back.
      const fireRow = () => row('Example Fire Code 2024');
      fireRow().querySelector('.plain-title').click();
      await t.click('Remove');
      await t.waitFor('the remove dialog', () =>
        t.has('you can put it back from the Library’s Trash until you empty it'),
      );
      await t.click('Move to trash');
      await t.waitFor('the removed pull', () => t.has('Pull moved to the trash.'));
      await t.idle();
      await t.go('Library');
      await t.click('Trash (1)');
      await t.waitFor(
        'the pull in the trash',
        () =>
          t.all('tbody tr').length === 1 &&
          t.text(t.all('tbody tr')[0]).includes('Example Fire Code 2024'),
      );
    });
    await shot('05a-trash.png');
    await ui(async () => {
      const t = window.t;
      const row = (title) => t.find('tbody tr', (tr) => t.text(tr).includes(title));
      const fireRow = () => row('Example Fire Code 2024');
      // Emptying asks first, says what goes and what stays, and can be called off.
      await t.click('Empty trash…');
      await t.waitFor('the empty-trash dialog', () =>
        t.has('This deletes the PDF and Word files of the 1 pull in the trash'),
      );
      t.expect('Pulls in your library are not touched');
      await t.click('Keep them');
      await t.click('Put back', () => t.all('tbody tr')[0]);
      await t.waitFor('the pull put back', () => t.has('Pull put back'));
      await t.waitFor('the trash empty again', () => t.has('The trash is empty'));
      await t.click('Close');
      await t.waitFor('the pull back in the library', fireRow);
      await t.waitFor('the full list', () => t.all('tbody tr').length >= 10);
      window.scrollTo(0, 0);
      t.plainCopy();
    });
    await shot('05-library.png');
    // Ticked pulls combined into one PDF: sorted by code and section, a pull inside another one
    // flagged, the order changed by hand, and the file saved where the user chose.
    const library = (await ws.state()).pulls.filter((p) => !p.isSample);
    const electrical = (section) =>
      library.find(
        (p) =>
          p.target.codeId === 'example-electrical-code-2022' &&
          p.target.scope !== 'custom' &&
          (section instanceof RegExp ? section.test(p.target.section) : p.target.section === section),
      );
    const ids = {
      whole: electrical('695.4').id,
      part: electrical(/^695\.4\(/),
      standby: electrical('700.12').id,
      fire: fire.id,
    };
    ids.partLabel = '§ ' + ids.part.target.section;
    ids.part = ids.part.id;
    const combinedFile = path.join(workDir, 'library-combined.pdf');
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: combinedFile });
    await ui(async (ids) => {
      const t = window.t;
      const box = (id) => t.find('tbody tr[data-pull="' + id + '"] input[type="checkbox"]');
      const rows = t.all('tbody tr');
      rows[0].querySelector('input').click();
      rows[2]
        .querySelector('input')
        .dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
      await t.waitFor('a range ticked with Shift', () => t.has('3 pulls ticked'));
      if (!rows.slice(0, 3).every((row) => row.querySelector('input').checked))
        throw Error('Shift-click did not tick the rows between.');
      await t.click('Clear');
      await t.waitFor('every tick cleared', () => !t.has('ticked'));
      for (const id of [ids.standby, ids.whole, ids.part, ids.fire]) box(id).click();
      await t.waitFor('four ticked pulls', () => t.has('4 pulls ticked'));
      t.type(t.find('input[type="search"]'), 'standby samples');
      await t.waitFor('ticks kept through a search', () =>
        /4 pulls ticked \d not shown by the search or filters/.test(t.text(document.body)),
      );
      t.type(t.find('input[type="search"]'), '');
      await t.waitFor('the full list', () => t.all('tbody tr').length >= 10);
      await t.click('Combine into one PDF…');
      await t.waitFor('the combine dialog', () =>
        t.find('h2', (el) => t.text(el) === 'Combine 4 pulls into one PDF'),
      );
      const order = () => t.all('.combine-row').map((li) => li.dataset.pull);
      const expectOrder = (label, wanted) => t.waitFor(label, () => order().join() === wanted.join());
      await expectOrder('the code order', [ids.whole, ids.part, ids.standby, ids.fire]);
      t.expect([
        ids.partLabel + ' is already inside § 695.4',
        'Its text would print twice.',
        '§ 903.4 was pulled more than 30 days ago.',
        'CALIFORNIA · Example Electrical Code 2022',
        ids.partLabel + ' Connection Through Sample Means',
        'Contents page, as it will print',
        /Bookmarks 5/,
        /1 section would print twice/,
      ]);
      if (t.all('.combine-paper tr').length !== 4) throw Error('The contents page lists no 4 rows.');
      t.type(t.control('Order'), 'ticked');
      await expectOrder('the ticked order', [ids.standby, ids.whole, ids.part, ids.fire]);
      await t.click('Move § 903.4 up');
      await expectOrder('the moved row', [ids.standby, ids.whole, ids.fire, ids.part]);
      if (t.control('Order').value !== 'custom') throw Error('A moved row is not "Your order".');
      t.expect('Sort by code and section again');
      await t.click('Leave it out');
      await t.waitFor('the inner pull left out', () =>
        t.find('h2', (el) => t.text(el) === 'Combine 3 pulls into one PDF'),
      );
      await expectOrder('the order without it', [ids.standby, ids.whole, ids.fire]);
      if (t.has('would print twice')) throw Error('The warning stayed.');
      t.plainCopy();
    }, ids);
    await shot('05b-library-combine.png');
    await ui(async () => {
      const t = window.t;
      await t.fill('File name', 'Library combine check');
      await t.click('Combine and save…');
      await t.waitFor('the saved PDF', () => t.has('Saved library-combined.pdf.'));
      t.expect(['3 sections', 'each page checked', '3 pulls ticked']);
      // Every button stays disabled until the save has finished.
      await t.idle();
      if (!t.button('Show in folder')) throw Error('No way to find the saved PDF.');
      t.plainCopy();
      await t.click('Clear');
      await t.click('Dismiss');
      await t.waitFor('the notice dismissed', () => !t.has('Saved library-combined.pdf.'));
    });
    const combinedPages = await pageTexts(fs.readFileSync(combinedFile));
    const contentsPage = combinedPages[0];
    assert.ok(
      contentsPage.indexOf('§ 700.12') < contentsPage.indexOf('§ 695.4') &&
        contentsPage.indexOf('§ 695.4') < contentsPage.indexOf('903.4'),
      'the PDF follows the order set in the dialog: ' + contentsPage,
    );
    assert.ok(!contentsPage.includes('Library combine check'), 'the file name is not printed');
    assert.equal(
      JSON.parse(fs.readFileSync(combinedFile.replace(/\.pdf$/, '.pull.json'), 'utf8')).order,
      'custom',
    );
    // Pull again from a library row: the screen stays, the row says where its pull is, a second
    // click queues nothing more, and Undo takes it back out. The queue is paused so the pull waits.
    await ws.pause(true);
    const plansBefore = (await ws.state()).plans.length;
    await ui(async (ids) => {
      const t = window.t;
      await t.go('Library');
      const row = () => t.find('tbody tr[data-pull="' + ids.standby + '"]');
      await t.waitFor('the row to pull again', () => row() && t.button('Pull again', row()));
      const order = t.all('tbody tr').map((tr) => tr.dataset.pull);
      await t.click('Pull again', row);
      await t.waitFor('the pull waiting', () => t.text(row()).includes('Waiting · queue paused'));
      if (!t.find('h1', (el) => t.text(el) === 'Library')) throw Error('Pull again left the library.');
      if (t.button('Pull again', row())) throw Error('A waiting pull can be queued twice.');
      if (
        t
          .all('tbody tr')
          .map((tr) => tr.dataset.pull)
          .join() !== order.join()
      )
        throw Error('The rows moved when a pull was queued.');
      window.scrollTo(0, 0);
      t.plainCopy();
    }, ids);
    await shot('05c-library-pull-again.png');
    // The same pull again from somewhere else while it waits: the waiting job, and no second plan.
    const waiting = await ws.library('refresh', ids.standby);
    const state = await ws.state();
    assert.equal(state.plans.length, plansBefore + 1, 'one plan for the pull again');
    assert.equal(waiting.alreadyWaiting, true, 'the second request says it queued nothing');
    assert.equal(
      state.jobs.filter((j) => j.status === 'queued' && j.id === waiting.jobId).length,
      1,
      'the waiting job is named',
    );
    await ui(async (ids) => {
      const t = window.t;
      const row = () => t.find('tbody tr[data-pull="' + ids.standby + '"]');
      await t.click('Undo', row);
      await t.waitFor('the pull taken back out', () => t.button('Pull again', row()));
      await t.idle();
    }, ids);
    assert.equal((await ws.state()).jobs.find((j) => j.id === waiting.jobId)?.status, 'cancelled');
    await ws.pause(false);
    await ui(async () => {
      const t = window.t;
      // The whole § 695.4 cites § 700.12, which the plan pulled.
      const whole = t.all('tbody tr').find((tr) => /§ 695\.4 · 2022/.test(t.text(tr)));
      whole.querySelector('button.plain-title').click();
      await t.waitFor('the viewer', () => t.find('h1', (el) => t.text(el) === 'Section 695.4'));
      const cited = () => t.find('.reference-list li', (li) => li.dataset.reference === '700.12');
      await t.waitFor(
        'the cited section',
        () => cited() && t.text(cited()).includes('In your library · pulled'),
      );
      await t.click('Open pull', cited);
      await t.waitFor('the cited pull', () => t.find('h1', (el) => t.text(el) === 'Section 700.12'));
      t.expect(/Versions \(\d+\)/);
      t.plainCopy();
      await t.go('Accounts');
      t.expect(
        /Page loads: \d+ of 40 this hour · \d+ of 250 today/,
        t.find('.job-row', (el) => el.dataset.account === 'Work subscription'),
      );
      window.scrollTo(0, 0);
      t.plainCopy();
    });
    await shot('07-accounts.png');
    await ui(async () => {
      const t = window.t;
      await t.go('Project plans');
      t.expect(['Sacramento lab building', '4 of 4 done', 'Complete']);
      t.plainCopy();
      await t.go('Pull queue');
      t.plainCopy();
      await t.go('New request');
      t.plainCopy();
      await t.go('Settings');
      t.expect(/input tokens · [\d,]+ output tokens · estimated cost (under )?\$[\d.]+/);
      // The page as a user first meets it: the advanced settings hidden.
      t.find('[data-advanced-toggle]').click();
      await t.waitFor('the short Settings page', () => !document.querySelector('select[name="model"]'));
      window.scrollTo(0, 0);
    });
    await shot('08-settings.png');
    await shot('08-settings-whole.png', true);
    await ui(async () => {
      const t = window.t;
      t.find('[data-advanced-toggle]').click();
      await t.waitFor('the advanced settings again', () =>
        document.querySelector('select[name="model"]'),
      );
      t.plainCopy();
      window.scrollTo(0, 0);
    });
    await shot('08b-settings-advanced-whole.png', true);

    // 12. The rest of each screen: the sample, a finished plan and its bundle, the other account
    // actions, diagnostics, and the app without a key.
    const exportsDir = path.join(workDir, 'exports');
    fs.mkdirSync(exportsDir);
    let saveTo = path.join(exportsDir, 'bundle.zip');
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: saveTo });
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [exportsDir] });
    await ui(async () => {
      const t = window.t;
      await t.go('New request');
      await t.click('Open sample pull');
      await t.waitFor('the sample', () => t.find('h1', (el) => t.text(el) === 'Section 210.7'));
      t.expect('Sample', t.find('.page-title'));
      if (t.button('Pull again') || t.button('Queue pull'))
        throw Error('A sample offers pulls from the site.');
      await t.go('Library');
      const sampleRow = await t.waitFor('the sample in the library', () =>
        t.find('tbody tr', (tr) => t.text(tr).includes('Field Recording Handbook')),
      );
      t.expect('Not for a sample', sampleRow);
      if (t.button('Pull again', sampleRow)) throw Error('A sample offers to be pulled again.');
      await t.go('Project plans');
      await t.click('Sacramento lab building');
      await t.waitFor('the plan details', () => t.find('h1', (el) => t.text(el) === 'Plan details'));
      t.expect(['4 of 4 done', 'Complete', 'The facts this plan was drafted from.', 'Cross-reference']);
      const rows = t.all('.items-table tbody tr');
      if (
        rows.length !== 4 ||
        rows.some((row) => !t.text(row).includes('Done') || !t.button('Open pull', row))
      )
        throw Error('The finished plan does not show its four pulls.');
      if (t.all('.items-table input, .facts-table input, .facts-table select').length)
        throw Error('An approved plan can still be edited.');
      await t.click('Export bundle');
      await t.waitFor(
        'the exported bundle',
        () => t.has('Bundle exported to') && t.button('Save ZIP') && t.button('Show in folder'),
      );
      await t.idle();
      await t.click('Save ZIP');
      await t.waitFor('the ZIP', () => t.has('Bundle ZIP saved.'));
      await t.idle();
      window.scrollTo(0, 0);
      t.plainCopy();
    });
    await shot('11-plan-details-whole.png', true);
    const bundle = fs.readdirSync(exportsDir).find((name) => !name.endsWith('.zip'));
    for (const name of ['INDEX.md', 'GAPS.md', 'FACTS.md', 'manifest.json'])
      assert.ok(fs.statSync(path.join(exportsDir, bundle, name)).isFile(), name);
    assert.ok(fs.statSync(saveTo).size > 2000, 'the bundle ZIP was written');

    saveTo = path.join(exportsDir, 'outline.json');
    await ui(async () => {
      const t = window.t;
      await t.go('Accounts');
      const row = (label) => t.find('.job-row', (el) => el.dataset.account === label);
      await t.click('Save page outline', () => row('Work subscription'));
      await t.waitFor('the saved outline', () =>
        t.has('Page outline saved. It holds structure only, no text.'),
      );
      await t.idle();
      await t.click('Check now', () => row('Second seat'));
      await t.idle();
      await t.click('Rename', () => row('Second seat'));
      await t.fill('Name for this account', 'Spare seat');
      await t.click('Save name');
      await t.waitFor('the renamed account', () => row('Spare seat') && t.has('Account renamed.'));
      await t.idle();
      await t.click('Make default', () => row('Spare seat'));
      await t.waitFor(
        'the new default',
        () =>
          t.text(row('Spare seat')).includes('Default') &&
          t.button('Make default', row('Work subscription')),
      );
      await t.idle();
      await t.click('Make default', () => row('Work subscription'));
      await t.waitFor('the first default again', () =>
        t.text(row('Work subscription')).includes('Default'),
      );
      await t.idle();
      // A saved password: typed once into CodePull's own dialog, then never shown again.
      if (
        row('Spare seat').dataset.password === 'saved' ||
        !t.text(row('Spare seat')).includes('No password saved')
      )
        throw Error('An account starts with a saved password.');
      await t.click('Save password…', () => row('Spare seat'));
      await t.waitFor('the password dialog', () =>
        t.has('types it only into UpCodes’ own sign-in form'),
      );
      const secretField = document.querySelector('input[name="sitePassword"]');
      if (secretField.type !== 'password') throw Error('The password is shown as it is typed.');
      if (!t.find('button', (b) => t.text(b) === 'Save password').disabled)
        throw Error('An empty password can be saved.');
      await t.fill('Email or user name for UpCodes', 'spare@example.test');
      await t.fill('Password', 'spare seat password 3');
      await t.click('Save password');
      await t.waitFor(
        'the saved password',
        () =>
          t.has('Password saved for Spare seat.') &&
          t.text(row('Spare seat')).includes('Password saved. CodePull signs this account in again'),
      );
      if (
        document.body.innerText.includes('spare seat password 3') ||
        document.body.innerHTML.includes('spare seat password 3')
      )
        throw Error('The password is still on the page.');
      if (!t.button('Change password…', row('Spare seat')))
        throw Error('No way to change the password.');
      await t.click('Forget password', () => row('Spare seat'));
      await t.waitFor('the forget dialog', () => t.has('deletes the saved password for Spare seat'));
      await t.click('Forget password');
      await t.waitFor(
        'the forgotten password',
        () =>
          t.has('Password removed for Spare seat.') &&
          t.text(row('Spare seat')).includes('No password saved'),
      );
      await t.idle();
      await t.click('Clear browser data', () => row('Spare seat'));
      await t.waitFor('the clear dialog', () => t.has('deletes its cookies and saved site data'));
      await t.click('Clear browser data');
      await t.waitFor(
        'the cleared account',
        () =>
          t.has('Browser data cleared. Sign in to Spare seat again.') &&
          t.text(row('Spare seat')).includes('Browser data cleared. Sign in again.'),
      );
      // A pull for an account that needs a sign-in says so, and offers the sign-in.
      await t.startExact({ section: '695.1', account: 'Spare seat', refresh: true });
      await t.go('Pull queue');
      const waiting = () =>
        t.find('.job-row', (el) => t.text(el).includes('Spare seat') && t.text(el).includes('Waiting'));
      await t.waitFor('the pull that cannot start', waiting);
      t.expect(
        [
          'Not started yet',
          'Spare seat is not signed in, so this pull waits. CodePull does not use another account in its place.',
        ],
        waiting(),
      );
      if (!t.button('Sign in', waiting()))
        throw Error('The waiting pull does not lead to the sign-in window.');
      await t.click('Cancel', waiting);
      await t.click('Cancel pull');
      await t.waitFor('the cancelled pull', () => t.has('Pull cancelled.') && !waiting());
      await t.go('Accounts');
      await t.click('Remove', () => row('Spare seat'));
      await t.waitFor('the remove dialog', () => t.has('Remove Spare seat and its browser session'));
      await t.click('Remove account');
      await t.waitFor('one account left', () => !row('Spare seat') && t.has('Account removed.'));
    });
    const outline = fs.readFileSync(saveTo, 'utf8');
    assert.ok(/"heading":\s*true/.test(outline), 'the outline describes headings');
    for (const word of ['placeholder', 'Sample', 'sample'])
      assert.ok(!outline.includes(word), 'the page outline carries text: ' + word);
    assert.deepEqual(
      (await ws.state()).accounts.map((a) => [a.label, a.isDefault]),
      [['Work subscription', true]],
    );

    // A whole code from the request form: its contents become a plan, and the plan says how many
    // page loads it takes and roughly how long before anything is pulled.
    const loadsBeforeWholeCode = siteA.state.requests.length;
    await ui(async () => {
      const t = window.t;
      await t.go('New request');
      await t.click('Whole code');
      t.expect('one PDF per chapter and appendix, in order');
      await t.fill('Jurisdiction', 'nevada');
      await t.fill('Code', 'example-mechanical-code-2024');
      await t.fill('Edition (year)', '2024');
      if (t.control('Section')) throw Error('A whole code asks for no section.');
      await t.click('Read the contents');
      await t.waitFor('the drafted whole-code plan', () => t.find('[aria-label="Whole code"]'));
      t.expect([
        'The contents of example-mechanical-code-2024 (2024) list 8 chapters',
        '6 to pull, one PDF each, in order; 1 reserved',
        '1 listed with no page, which the site does not host and which stay gaps',
        '6 chapters selected',
        /6 chapters will be read from UpCodes: about \d+ (?:minutes|seconds) at your pacing/,
      ]);
      t.expect(
        [
          'Chapter 3 [Reserved]',
          'Reserved',
          'Appendix A Sample Appendix',
          'Informative Annex B Sample Guidance',
          'Not hosted',
        ],
        t.find('[aria-label="Whole code"]'),
      );
      if (!t.button('Approve and queue') && !t.find('button', (el) => /Approve/.test(t.text(el))))
        throw Error('The plan is not offered for approval.');
      t.plainCopy();
    });
    await shot('12-whole-code-plan.png');
    await ui(async () => {
      const t = window.t;
      await t.go('New request');
      await t.click('Quick pull');
    });
    assert.deepEqual(
      siteA.state.requests.slice(loadsBeforeWholeCode),
      ['/viewer/nevada/example-mechanical-code-2024'],
      'drafting a whole code loads its contents and nothing else',
    );

    // Check for updates. Nothing asked GitHub before the button was chosen. A check that cannot
    // reach GitHub says so, the latest version says so, and a newer release names its installer and
    // opens its own page, built by the main process rather than taken from GitHub's answer.
    assert.deepEqual(releases.state.requests, [], 'nothing checked for updates by itself');
    const { version } = await ws.state();
    const newer = Number(version.split('.')[0]) + 1 + '.0.0';
    releases.state.answers.push(
      new TypeError('net::ERR_INTERNET_DISCONNECTED'),
      { status: 200, body: githubRelease(version) },
      { status: 200, body: githubRelease(newer) },
    );
    await ui(
      async (version, newer) => {
        const t = window.t;
        await t.go('Settings');
        const updates = () => t.find('[aria-label="Updates"]');
        t.expect(['CodePull checks only when you ask.', 'Check for updates'], updates());
        t.expect('One request to GitHub, only when you choose Check for updates');
        await t.click('Check for updates');
        await t.waitFor('the failed check', () =>
          t.find('.notice-warn', (el) => t.text(el).includes('could not reach GitHub'), updates()),
        );
        t.expect('Could not check for updates.', updates());
        await t.idle();
        await t.click('Check for updates');
        await t.waitFor('the current version', () =>
          t.text(updates()).includes('You have the latest version, ' + version + '.'),
        );
        if (t.find('.notice-warn', () => true, updates()) || t.button('Open download page'))
          throw Error('The up-to-date answer still shows the failure or a download.');
        await t.idle();
        await t.click('Check for updates');
        await t.waitFor('the newer release', () => t.find('.update-card', () => true, updates()));
        t.expect(
          [
            'CodePull ' + newer + ' is available. You have ' + version + '.',
            'published',
            'CodePull-Setup-' + newer + '-x64.exe',
            'Quit CodePull, then run what you downloaded.',
            'Your library, accounts, plans and settings stay where they are',
          ],
          updates(),
        );
        updates().querySelector('details.release-notes summary').click();
        const notes = await t.waitFor('the release notes', () =>
          t.find('.release-notes-text', () => true, updates()),
        );
        t.expect(['keeps tables whole.', '• Faster queue with pacing kept.', 'Windows x64'], notes);
        if (/\*\*|`|\]\(|https?:/.test(notes.textContent))
          throw Error('The release notes show markup or an address: ' + notes.textContent);
        await t.idle();
        await t.click('Open download page');
        await t.idle();
        updates().scrollIntoView();
        t.plainCopy();
      },
      version,
      newer,
    );
    await shot('13-updates.png');
    assert.equal(releases.state.requests.length, 3);
    for (const request of releases.state.requests) {
      assert.equal(request.url, 'https://api.github.com/repos/Abe-Borg/CodePull/releases/latest');
      assert.equal(request.credentials, 'omit');
      assert.equal(request.headers['User-Agent'], 'CodePull/' + version);
    }
    assert.deepEqual(releases.state.opened, [
      'https://github.com/Abe-Borg/CodePull/releases/tag/v' + newer,
    ]);
    assert.equal((await ws.state()).update.status, 'available');

    saveTo = path.join(exportsDir, 'diagnostics.zip');
    await ui(async () => {
      const t = window.t;
      await t.go('Settings');
      // A screen's error reaches the activity log, once a minute however often it repeats, with
      // its quoted words and the user's folders left out.
      for (let i = 0; i < 3; i++)
        await window.codepull.reportProblem({
          where: 'screen',
          screen: 'Library',
          kind: 'TypeError',
          message: 'A screen test problem "quoted words"',
          stack:
            'TypeError: x\n    at Viewer (file:///C:/Users/someone/app.asar/dist/ui/assets/index-1.js:1:2)',
        });
      await t.click('Export diagnostics');
      await t.waitFor('the saved diagnostics', () => t.has('Diagnostics saved.'));
      await t.idle();
      await t.click('Refresh models');
      await t.waitFor('the refreshed models', () => t.has('Model list refreshed.'));
      await t.idle();
      await t.click('Remove key');
      await t.waitFor('the remove dialog', () =>
        t.has('Plain-language requests and project plans will need a new key.'),
      );
      await t.click('Remove key');
      await t.waitFor(
        'the app without a key',
        () =>
          t.has('API key removed.') &&
          t.find('.badge', (el) => t.text(el) === 'No key') &&
          document.querySelector('select[name="model"]').disabled,
      );
      await t.go('New request');
      await t.click('Use a written request');
      await t.waitFor('the note about working without a key', () => t.has('No Anthropic API key yet.'));
      // The account's sign-in, proved when it was signed in, still stands after many checks on code
      // pages, which prove nothing either way.
      t.expect(['Not added', '1 signed in', 'type an exact request such as']);
      const key = t.find('[aria-label="Setup checklist"] li', (li) => li.dataset.step === 'key');
      if (key.dataset.done !== 'false') throw Error('The checklist still shows a key.');
      await t.go('Library');
      await t.waitFor('the library without a key', () => t.all('tbody tr').length >= 10);
    });
    assert.equal((await ws.state()).hasKey, false);
    const diagnostics = await JSZip.loadAsync(fs.readFileSync(saveTo));
    assert.deepEqual(Object.keys(diagnostics.files).sort(), [
      'README.txt',
      'SUMMARY.md',
      'claude.json',
      'environment.json',
      'logs.jsonl',
      'problems.json',
      'pulls.json',
      'queue.json',
      'runs.json',
    ]);
    for (const file of Object.values(diagnostics.files)) {
      const content = await file.async('string');
      assert.ok(!content.includes(KEY), file.name + ' holds the key');
      assert.ok(!content.includes('dependable placeholder source'), file.name + ' holds section text');
    }
    const logged = (await diagnostics.file('logs.jsonl').async('string'))
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.ok(
      logged.some((l) => l.component === 'app' && l.event === 'started' && l.data.version),
      'the start of the session is logged',
    );
    const screenErrors = logged.filter((l) => l.component === 'screens' && l.event === 'error');
    // The screen that could not be drawn at step 1 told the log by itself, with where it was.
    const damaged = screenErrors.find((l) => l.data.screen === 'New request');
    assert.ok(damaged, 'the screen that could not be drawn is logged');
    assert.equal(damaged.data.where, 'screen');
    assert.ok(damaged.data.components?.length, 'with the components that were drawing');
    const repeated = screenErrors.filter((l) => l.data.message === 'A screen test problem "…"');
    assert.equal(repeated.length, 1, 'a repeated screen error is one line, its quoted words left out');
    assert.equal(repeated[0].data.screen, 'Library');
    assert.deepEqual(repeated[0].data.at, ['Viewer dist/ui/assets/index-1.js:1:2']);
    assert.ok(!screenErrors.some((l) => JSON.stringify(l).includes('quoted words')), 'no quoted words');
    assert.match(await diagnostics.file('SUMMARY.md').async('string'), /^# CodePull diagnostics/);

    // 13. The home screen. The brand and the breadcrumb lead to it. Each recent list folds away and
    // can lose one entry or all of them; nothing leaves the library and no request loses its plan.
    const before = await ws.state();
    await ui(async () => {
      const t = window.t;
      const home = () => t.find('h1', (el) => t.text(el) === 'New request');
      await t.go('Library');
      t.find('button.brand').click();
      await t.waitFor('home, from the brand', home);
      await t.go('Settings');
      t.find('.crumb-link', (el) => t.text(el) === 'Workspace').click();
      await t.waitFor('home, from the breadcrumb', home);

      const section = (title) => t.find('section', (el) => el.getAttribute('aria-label') === title);
      const toggle = (title) => section(title).querySelector('.section-toggle');
      const rows = (title) => t.all('.list-row', section(title));
      // Folding hides the rows and their actions; opening brings them back.
      if (rows('Recent pulls').length !== 4) throw Error('Expected four recent pulls.');
      toggle('Recent pulls').click();
      await t.waitFor(
        'the folded list of pulls',
        () =>
          toggle('Recent pulls').getAttribute('aria-expanded') === 'false' &&
          !rows('Recent pulls').length &&
          !t.button('Clear list', section('Recent pulls')),
      );
      toggle('Recent pulls').click();
      await t.waitFor('the open list of pulls', () => rows('Recent pulls').length === 4);
      // One pull off the list: the next one takes its place.
      const titles = () => rows('Recent pulls').map((row) => t.text(row.querySelector('.plain-title')));
      const first = titles()[0];
      await t.click('Remove this pull from the list', () => rows('Recent pulls')[0]);
      await t.waitFor('the pull taken off', () => !titles().includes(first) && titles().length === 4);
      await t.idle();
      // Then all of them.
      await t.click('Clear list', () => section('Recent pulls'));
      await t.waitFor(
        'the cleared list of pulls',
        () => t.has('List cleared') && !rows('Recent pulls').length,
      );
      t.expect('Everything you pulled is still in the library.');
      await t.idle();

      // A finished request's panel closes, and requests leave their list one at a time or together.
      await t.click('Show', () => section('Recent requests'));
      await t.waitFor('the request panel', () => t.button('Close this request', t.panel()));
      await t.click('Close this request', () => t.panel());
      await t.waitFor('the panel put away', () => !t.panel());
      // The list shows up to eight, so an older request may move up into the freed row: count what
      // is listed in the workspace, not the rows on screen.
      const listed = async () => (await window.codepull.state()).runs.filter((r) => !r.dismissed).length;
      const requests = await listed();
      await t.click('Remove this request from the list', () => section('Recent requests'));
      for (const end = Date.now() + 10000; (await listed()) !== requests - 1;) {
        if (Date.now() > end) throw Error('The request was not taken off the list.');
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      await t.idle();
      if (section('Recent requests')) {
        await t.click('Clear list', () => section('Recent requests'));
        await t.waitFor('the cleared list of requests', () => !section('Recent requests'));
        await t.idle();
      }
      t.plainCopy();
    });
    await shot('13-home-cleared.png');
    const after = await ws.state();
    assert.equal(after.pulls.length, before.pulls.length, 'every pull is still in the library');
    assert.ok(after.pulls.every((p) => p.dismissed));
    assert.equal(after.plans.length, before.plans.length, 'every plan stays');
    assert.ok(
      after.runs.every((r) => r.dismissed || r.status === 'running' || r.status === 'awaiting_user'),
    );
    assert.deepEqual(after.usage, before.usage, 'the cost of a request stays counted');

    const sent = JSON.stringify(claude.state.calls);
    for (const body of [
      'dependable placeholder source',
      'Standby samples shall start',
      'rated for the placeholder load',
    ])
      assert.ok(!sent.includes(body), 'section text was sent to the model: ' + body);
    assert.ok(!sent.includes(KEY));
    for (const site of [siteA, siteB])
      assert.ok(!site.state.requests.some((p) => /pricing|signup|checkout/.test(p)));
    assert.deepEqual(complaints, [], 'the page logged no warnings or errors');
    assert.equal(win.isVisible(), false);
    console.log(
      'Passed the renderer end to end by clicking and reading the page: first-run checklist, key and models, limits ' +
        'matching the main process, a refused pacing value, sign-in, an exact request to an opened pull, typed slugs and ' +
        'model text, a narrowed subsection with its note, a cross-reference queued from the viewer, a Claude question ' +
        'answered with an option, a project plan with a corrected fact, a re-plan, edits and approval, queue progress, ' +
        'expired sign-in with Sign in and Retry, explicit re-assignment, the site-paused banner and Resume, Pause all, ' +
        'the pacing countdown, cancelling a running pull, capture by hand, library badges and clean-up, a pull put back from the trash, ticking and combining library pulls into one PDF, a library row pulled again and taken back with Undo, ' +
        'a limit question, stopping and restarting a request, a refused credential, the sample, a finished plan and ' +
        'its bundle, the other account actions with a saved password, a whole code drafted with its estimate, checking for updates, diagnostics, the app without a key, ' +
        'the home lists folded and cleared, the brand and breadcrumb leading home, a workspace that began in ' +
        '0.1.3, and a screen that could not be drawn.',
    );
    console.log('Screenshots (' + saved.length + '): ' + shots);
  } finally {
    clock.hold = false;
    clock.release?.();
    await ws.stop().catch(() => {});
    if (!win.isDestroyed()) win.destroy();
    try {
      store.db.close();
    } catch {}
    if (
      path.dirname(path.resolve(workDir)) === path.resolve(os.tmpdir()) &&
      path.basename(workDir).startsWith('codepull-renderer-')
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
  (err) => {
    console.error(err.stack ?? err);
    app.exit(1);
  },
);
