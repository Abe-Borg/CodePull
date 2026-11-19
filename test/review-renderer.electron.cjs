// Run after npm run build with npm run test:review.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, ipcMain } = require('electron');
const { Store } = require('../dist/db/store');
const { Workspace } = require('../dist/main/workspace');

const project = path.resolve(__dirname, '..');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'codepull-review-ui-'));
app.setPath('userData', profile);
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});

// Invented clause text with the same two-subsection/five-marker layout as the historical capture.
const subsections = [
  {
    marker: '(A)',
    title: 'Covered',
    clauses: ['Controller supply wiring.', 'Dedicated disconnect equipment.'],
  },
  {
    marker: '(B)',
    title: 'Not covered',
    clauses: [
      'Routine pump inspection.',
      'Pressure maintenance controls.',
      'Upstream transfer equipment.',
    ],
  },
];

function seed(store) {
  const accountId = store.addAccount('Fixture account');
  const createdAt = new Date().toISOString();
  const target = {
    edition: '2022',
    jurisdiction: 'california',
    codeId: 'ca-electric-code-2022',
    section: '695.1',
    scope: 'section',
    textBasis: 'jurisdiction_adopted',
  };
  const pullId = randomUUID();
  const sections = subsections.flatMap(({ marker, title, clauses }) => [
    { id: 'h' + marker, type: 'heading', marker, text: title, depth: 1, spans: [] },
    ...clauses.flatMap((text, index) => [
      {
        id: 'gap' + marker + index,
        type: 'gap',
        depth: 1,
        reason: 'extraction_unsupported_node',
        detail: 'The source list marker was unavailable.',
      },
      { id: 'clause' + marker + index, type: 'paragraph', depth: 1, variant: 'body', text, spans: [] },
    ]),
  ]);
  const capture = {
    id: pullId,
    target,
    isSample: false,
    accountId,
    accountLabel: 'Fixture account',
    rawLines: [
      '695.1 Scope',
      ...subsections.flatMap(({ marker, title, clauses }) => [marker + ' ' + title, ...clauses]),
      'See Article 430.',
    ],
    artifacts: [],
    appVersion: 'fixture',
    report: { checks: {}, stats: { gaps: 5 }, status: 'verified_with_warnings', warnings: [] },
    tree: {
      schemaVersion: 1,
      meta: {
        codeTitle: 'California Electrical Code 2022',
        headerLine: 'California Electrical Code 2022',
        jurisdiction: target.jurisdiction,
        codeId: target.codeId,
        edition: target.edition,
        targetCanonical: target.section,
        scope: { kind: 'section' },
        sourceUrl: 'https://up.codes/viewer/california/ca-electric-code-2022',
        pulledAt: createdAt,
        extractorVersion: 'fixture',
        heuristicsUsed: [],
      },
      blocks: [
        { id: 'h', type: 'heading', depth: 0, text: 'Scope', marker: '695.1', spans: [] },
        ...sections,
        {
          id: 'p',
          type: 'note',
          kind: 'informational_note',
          depth: 0,
          text: 'See Article 430.',
          spans: [],
        },
      ],
    },
  };
  store.saveResult(capture);
  const planId = randomUUID();
  store.writeDraft(
    {
      id: planId,
      accountId,
      createdAt,
      title: 'Review fixture',
      mode: 'project',
      status: 'draft',
      request: 'Pull 695.1 only.',
      includeDocx: false,
      facts: [],
      questions: [],
      items: [
        {
          ...target,
          id: randomUUID(),
          included: true,
          forceRefresh: false,
          reason: 'Requested section.',
        },
      ],
    },
    true,
  );
  return { planId, capture };
}

async function reviewInRenderer(approved, expectedExcerpts) {
  const text = (element) => element?.innerText.trim();
  function find(selector, matches) {
    return [...document.querySelectorAll(selector)].find(
      (el) => el.getClientRects().length && matches(el),
    );
  }
  async function waitFor(label, read) {
    const deadline = Date.now() + 6000;
    do {
      const result = read();
      if (result) return result;
      await new Promise((resolve) => setTimeout(resolve, 30));
    } while (Date.now() < deadline);
    throw Error('Missing UI state: ' + label + '. Visible text: ' + document.body.innerText);
  }
  const button = (name) => find('button', (el) => text(el) === name && !el.disabled);
  const checkbox = (label) =>
    find('label', (el) => text(el).includes(label))?.querySelector('input[type=checkbox]');
  const approval = () => button('Approve & queue');
  if (!approved) {
    (await waitFor('settings navigation', () => button('Settings'))).click();
    const selectors = [];
    for (const label of ['Quick request model', 'Project planning model']) {
      const picker = await waitFor(label, () =>
        find('label', (el) => text(el).startsWith(label))?.querySelector('select'),
      );
      const options = [...picker.options].map((option) => option.value + ' ' + option.text);
      if (
        options.length !== 2 ||
        !options.includes('claude-sonnet-5-5 Claude Sonnet 5.5') ||
        !options.includes('claude-opus-5-5 Claude Opus 5.5') ||
        picker.value !== 'claude-sonnet-5-5'
      )
        throw Error('Unexpected upgraded options or selection for ' + label + ': ' + options);
      selectors.push(picker);
    }
    if (/Maximum plan items|Maximum output tokens/.test(document.body.innerText))
      throw Error('Settings still offers retired planning limits.');
    const projectModel = selectors[1];
    projectModel.value = 'claude-opus-5-5';
    projectModel.dispatchEvent(new Event('change', { bubbles: true }));
    (await waitFor('save model preferences', () => button('Save settings'))).click();
    await waitFor('saved model preferences', () =>
      document.body.innerText.includes('Workspace settings saved.'),
    );
  }
  async function openGaps() {
    const summary = await waitFor('five-gap review summary', () =>
      find('summary', (el) => text(el) === 'Needs review · 5 gaps'),
    );
    summary.click();
    await waitFor('all five distinct gap details inline', () => {
      const lines = [...summary.parentElement.querySelectorAll('li')].map(text);
      return (
        lines.length === 5 &&
        new Set(lines).size === 5 &&
        lines.every(
          (line, i) =>
            line.includes('Missing list numbers or bullets') && line.includes(expectedExcerpts[i]),
        )
      );
    });
  }
  (await waitFor('project navigation', () => button('Project plans'))).click();
  (await waitFor('saved fixture plan', () => button('Review fixture'))).click();
  if (approved) {
    await waitFor(
      'approved plan with the original reuse result',
      () =>
        find('h1', (el) => text(el) === 'Plan details') &&
        document.body.innerText.includes('Reused from library') &&
        document.body.innerText.includes('1 reused library pull'),
    );
    await openGaps();
    return;
  }
  const article = await waitFor('Article 430 suggestion', () => checkbox('Article 430'));
  if (article.checked) throw Error('A suggested reference was selected by default.');
  const docx = checkbox('Include DOCX with PDF');
  if (!docx || docx.checked) throw Error('Expected editable output options.');
  docx.click();
  await openGaps();
  if (!docx.checked || !text(find('h1', (el) => text(el) === 'Review plan')))
    throw Error('Opening gap details lost the draft edit or left the review screen.');
  article.click();
  await waitFor(
    'two selected items',
    () => approval() && document.body.innerText.includes('2 selected'),
  );
  checkbox('Article 430').click();
  await waitFor(
    'one selected target and selected-only approval',
    () =>
      approval() &&
      document.body.innerText.includes('1 selected') &&
      document.body.innerText.includes('Approval includes only the selected targets.'),
  );
  approval().click();
  await waitFor('one reused section in the queue', () => {
    const rows = [...document.querySelectorAll('.job-row')];
    return (
      rows.length === 1 &&
      text(rows[0]).includes('§ 695.1') &&
      text(rows[0]).includes('Reused library pull from')
    );
  });
  await openGaps();
}

async function checkStopPlanning(ws, win, store) {
  const originalFetch = globalThis.fetch;
  let started = false;
  let aborted = false;
  const notes = 'Fixture project description. '.repeat(2500);
  const model = { id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5', max_tokens: 128000 };
  globalThis.fetch = async (url, init) => {
    const endpoint = new URL(url);
    assert.equal(endpoint.origin, 'https://api.anthropic.com');
    if (endpoint.pathname === '/v1/models')
      return Response.json({ data: [model], first_id: model.id, last_id: model.id, has_more: false });
    if (endpoint.pathname === '/v1/models/' + model.id) return Response.json(model);
    assert.equal(endpoint.pathname, '/v1/messages');
    const body = JSON.parse(init.body);
    assert.equal(body.model, model.id);
    assert.equal(body.max_tokens, model.max_tokens);
    assert.equal(body.stream, true);
    assert.equal(JSON.parse(body.messages[0].content).request, notes.trim());
    started = true;
    return new Promise((_resolve, reject) => {
      init.signal.addEventListener(
        'abort',
        () => {
          aborted = true;
          reject(init.signal.reason);
        },
        { once: true },
      );
    });
  };
  try {
    await ws.key('set', 'fixture-key-for-cancellation');
    await ws.settings({ acceptedTerms: true });
    const before = store.plans().map((plan) => plan.id);
    const renderer = (code) => win.webContents.executeJavaScript(code);
    await renderer("document.querySelector('nav button').click()");
    await renderer(`
      const area = document.querySelector('.request-text');
      if (area.maxLength !== -1) throw Error('Legacy request length limit still active.');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(area, ${JSON.stringify(notes)});
      area.dispatchEvent(new Event('input', { bubbles: true }));
    `);
    await renderer("document.querySelector('.request-text').closest('form').requestSubmit()");
    const deadline = Date.now() + 10000;
    while (!started && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25));
    assert.ok(started, 'large project request reached the streaming client');
    await renderer(
      `[...document.querySelectorAll('.working-indicator button')].find(b => b.textContent === 'Stop planning').click()`,
    );
    let stopped = false;
    const stopDeadline = Date.now() + 6000;
    while (!stopped && Date.now() < stopDeadline) {
      stopped = await renderer(
        "document.querySelector('.toast')?.textContent.includes('Planning stopped.')",
      );
      if (!stopped) await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.ok(aborted && stopped, 'stopping planning aborts the provider request and settles the UI');
    assert.equal(
      store.one('SELECT status FROM agent_runs ORDER BY rowid DESC LIMIT 1').status,
      'cancelled',
    );
    assert.deepEqual(
      store.plans().map((plan) => plan.id),
      before,
    );
    assert.equal(await renderer("document.querySelector('.request-text').value"), notes);
  } finally {
    ws.stopAllDrafts();
    globalThis.fetch = originalFetch;
  }
}

async function exercise() {
  await app.whenReady();
  const database = path.join(profile, 'review.db');
  const migrations = path.join(project, 'src/db/migrations');
  const legacy = new Store(database, migrations);
  legacy.set('models', [
    { id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6' },
    { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
    { id: 'claude-haiku-4-5', name: 'Claude Haiku 4.5' },
    { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
  ]);
  legacy.set('preferences', {
    ...legacy.settings(),
    model: 'claude-haiku-4-5',
    plannerModel: 'claude-sonnet-4-6',
  });
  legacy.db.close();
  const store = new Store(database, migrations);
  const { planId, capture } = seed(store);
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
  const ws = new Workspace(store, profile, path.join(project, 'reference'), () =>
    win.webContents.send('codepull:changed'),
  );
  for (const method of [
    'state',
    'settings',
    'knownReferences',
    'pull',
    'approve',
    'draft',
    'stopDraft',
  ]) {
    ipcMain.handle('codepull:' + method, (_event, ...args) => ws[method](...args));
  }
  const excerpts = subsections.flatMap(({ marker, clauses }) =>
    clauses.map((text) => '§ 695.1' + marker + ' · “' + text + '”'),
  );
  const review = (approved) =>
    win.webContents.executeJavaScript(
      '(' + reviewInRenderer.toString() + ')(' + approved + ',' + JSON.stringify(excerpts) + ')',
    );
  try {
    await win.loadFile(path.join(project, 'dist/ui/index.html'));
    await review(false);
    assert.equal(store.settings().model, 'claude-sonnet-5-5');
    assert.equal(store.settings().plannerModel, 'claude-opus-5-5');
    const plan = store.plan(planId);
    assert.equal(plan.includeDocx, true, 'review preserved the output edit through approval');
    assert.equal(plan.status, 'complete');
    assert.deepEqual(
      plan.items.filter((i) => i.included).map((i) => i.section),
      ['695.1'],
    );
    assert.deepEqual(
      store.jobs().map((j) => [j.pullId, j.fromCache, j.status]),
      [[capture.id, true, 'complete']],
    );
    // Reopening an approved plan must show evidence from its job, even after library replacement.
    const replacementId = randomUUID();
    store.saveResult({
      ...capture,
      id: replacementId,
      report: { checks: {}, stats: { gaps: 0 }, status: 'verified', warnings: [] },
      tree: { ...capture.tree, blocks: capture.tree.blocks.filter((b) => b.type !== 'gap') },
    });
    assert.equal(store.cache(capture.target).id, replacementId);
    assert.equal(store.summary(store.pullRow(replacementId)).gapCount, 0);
    await win.loadFile(path.join(project, 'dist/ui/index.html'));
    await review(true);
    await checkStopPlanning(ws, win, store);
    assert.equal(win.isVisible(), false);
    console.log(
      'Passed hidden planning cancellation: long request, provider output maximum, aborted stream, and preserved project notes.',
    );
    console.log(
      'Passed hidden Settings upgrade: both model selectors offer only Sonnet 5.5 and Opus 5.5, and the saved project choice persisted.',
    );
    console.log(
      'Passed hidden renderer review, queue and approved plan: five inline gaps, preserved draft edit, Article 430 inclusion/exclusion, and the original reused §695.1 revision after replacement.',
    );
  } finally {
    win.destroy();
    store.db.close();
  }
}

exercise().then(
  () => app.exit(0),
  (err) => {
    console.error(err);
    app.exit(1);
  },
);
