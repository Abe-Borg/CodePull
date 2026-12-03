// End-to-end automated pulls against the synthetic site, through the same Workspace operations
// the renderer uses. Run after compiling: electron test/automation.electron.cjs
const { app, dialog, session } = require('electron');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { Store } = require('../dist/db/store');
const { Workspace } = require('../dist/main/workspace');
const { readOutline } = require('../dist/extract/page');
const fixture = require('./fixtures/site.cjs');

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codepull-automation-'));
app.setPath('userData', path.join(workDir, 'browser-profile'));
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});
app.on('browser-window-created', (_event, window) => {
  window.show = () => {};
  window.showInactive = () => {};
});

// Virtual time: pacing waits advance the clock at once, so the hard limits are exercised for real.
const clock = {
  t: Date.parse('2026-11-19T15:00:00Z'),
  sleeps: [],
  now() {
    return this.t;
  },
  random: () => 0.5,
  async sleep(ms, signal) {
    if (signal?.aborted) throw new Error('Cancelled.');
    this.sleeps.push(ms);
    this.t += ms;
  },
};
const E = { jurisdiction: 'california', codeId: 'example-electrical-code-2022', edition: '2022' };
const F = { jurisdiction: 'colorado', codeId: 'example-fire-code-2024', edition: '2024' };
const target = (base, section, extra = {}) => ({
  ...base,
  section,
  scope: section.includes('(') ? 'subsection' : 'section',
  textBasis: 'jurisdiction_adopted',
  ...extra,
});

async function exercise() {
  await app.whenReady();
  const project = path.resolve(__dirname, '..');
  const dbFile = path.join(workDir, 'app.db');
  const store = new Store(dbFile, path.join(project, 'src', 'db', 'migrations'));
  const notices = [];
  const ws = new Workspace(store, workDir, path.join(project, 'reference'), () => {}, {
    clock,
    notify: (title, body) => notices.push([title, body]),
    assetsDir: path.join(project, 'assets'),
    signInPollMs: 100,
    // CI machines may have no keyring. The operating system's encryption is still used.
    passwordEncryption: async () => true,
  });
  const until = async (label, check, timeoutMs = 40_000) => {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const value = await check(await ws.state());
      if (value) return value;
      if (Date.now() > end) {
        const state = await ws.state();
        throw new Error(
          'Timed out waiting for ' +
            label +
            '. Jobs: ' +
            JSON.stringify(
              state.jobs.map((j) => [j.target.section, j.status, j.blockedReason, j.detail]),
            ) +
            ' Accounts: ' +
            JSON.stringify(state.accounts.map((x) => [x.label, x.status, x.working, x.pace])) +
            ' Automation: ' +
            JSON.stringify(state.automation) +
            ' Log: ' +
            JSON.stringify(store.logs(8).map((row) => [row.component, row.event, row.data_json])),
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  };
  const jobFor = (state, runOrPlan) => state.jobs.find((j) => j.planId === runOrPlan);
  const finished = (planId, status = 'complete') =>
    until('job ' + status, (s) => {
      const job = jobFor(s, planId);
      return job && job.status === status ? job : undefined;
    });
  const tree = (pullId) => JSON.parse(String(store.pullRow(pullId).tree_json));
  const quick = async (accountId, t, extra = {}) => {
    const runId = await ws.startRun({
      mode: 'quick',
      request: '',
      accountId,
      includeDocx: false,
      forceRefresh: false,
      target: t,
      ...extra,
    });
    const run = (await ws.state()).runs.find((r) => r.id === runId);
    assert.equal(run.status, 'complete');
    assert.equal(run.usage.iterations, 0, 'an exact request never calls Claude');
    return run.planId;
  };
  try {
    ws.start();
    // There is no notice to accept: the settings do not carry one, and none can be saved.
    assert.ok(!('acceptedTerms' in (await ws.state()).settings));
    await assert.rejects(ws.settings({ acceptedTerms: true }), /acceptedTerms|Unrecognized/);
    await ws.account('add', '', 'Account A');
    await ws.account('add', '', 'Account B');
    const [A, B] = (await ws.state()).accounts;
    const sites = {};
    for (const account of [A, B]) {
      const site = fixture.createSite();
      const times = [];
      sites[account.id] = { ...site, times };
      session.fromPartition('persist:acct-' + account.id).protocol.handle('https', (request) => {
        times.push(clock.now());
        // Lets a test act while a page is loading, the way a user does.
        sites[account.id].onRequest?.();
        return site.handle(request);
      });
    }
    const a = sites[A.id],
      b = sites[B.id];
    const viewerLoads = (site) => site.state.requests.filter((p) => p.startsWith('/viewer/'));

    // A job never starts for an account that has not signed in.
    const waiting = await quick(A.id, target(E, '695.1'));
    await new Promise((resolve) => setTimeout(resolve, 600));
    assert.equal(jobFor(await ws.state(), waiting).status, 'queued');
    assert.equal(a.state.requests.length, 0);
    await ws.job('cancel', jobFor(await ws.state(), waiting).id);

    // Sign in by hand, once. The app only watches for the result and says when it sees it.
    a.state.expired = true; // the window opens on the signed-out home page
    await ws.account('open', A.id);
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal((await ws.state()).accounts.find((x) => x.id === A.id).status, 'needs_login');
    // The sign-in lands on the home page, whose picture is slow to arrive. The page is read in and
    // showing, so the watcher reads it now rather than once the picture has come.
    a.state.expired = false;
    a.state.homePictureMs = 15_000;
    const landing = ws.driver.show(A.id, 'Account A', fixture.origin + '/home').catch(() => {});
    await until(
      'sign-in to be noticed',
      (s) => s.accounts.find((x) => x.id === A.id).status === 'ok',
      10_000,
    );
    assert.ok(ws.driver.isLoading(A.id), 'noticed while the home page was still loading its picture');
    a.state.homePictureMs = 0;
    assert.ok(store.logs().some((row) => row.event === 'session.confirmed'));
    assert.ok((await ws.state()).accounts.find((x) => x.id === A.id).confirmedAt);
    assert.equal(
      await ws.driver.evaluate(A.id, () => document.querySelectorAll('input').length),
      0,
      'watching reads the page and never types into it',
    );
    assert.equal(a.state.requests.filter((p) => p.startsWith('/viewer/')).length, 0);
    await ws.account('done', A.id);
    assert.equal((await ws.state()).accounts.find((x) => x.id === A.id).status, 'ok');
    // Done on the home page proves the sign-in again.
    const confirmedAt = (await ws.state()).accounts.find((x) => x.id === A.id).confirmedAt;
    assert.ok(confirmedAt);

    // 1. An exact viewer address: one page load, no contents page, a verified pull.
    const runId = await ws.startRun({
      mode: 'quick',
      request: fixture.origin + fixture.chapter6 + '#695.3',
      accountId: A.id,
      includeDocx: false,
      forceRefresh: false,
    });
    const first = (await ws.state()).runs.find((r) => r.id === runId);
    assert.equal(first.usage.iterations, 0);
    const job1 = await finished(first.planId);
    await landing;
    assert.deepEqual(viewerLoads(a), [fixture.chapter6]);
    assert.equal(job1.attempt, 1);
    // The window now shows a code page, whose sign-out control is in a closed menu: a check there
    // proves nothing either way, and does not take back the sign-in proved on the home page.
    assert.equal(
      await ws.driver.evaluate(
        A.id,
        () => document.querySelector('[aria-label="Open user menu"]') !== null,
      ),
      true,
    );
    for (const action of ['check', 'open', 'done']) await ws.account(action, A.id);
    const kept = (await ws.state()).accounts.find((x) => x.id === A.id);
    assert.equal(kept.status, 'ok', 'still signed in, not "Sign-in not confirmed"');
    assert.equal(kept.confirmedAt, confirmedAt);
    assert.equal(kept.sessionCheckReason, undefined);
    const detail = await ws.pull(job1.pullId);
    assert.equal(detail.headerLine, 'Example Electrical Code 2022 · Chapter 6 · Article 695 Fire Pumps');
    assert.equal(detail.banner, 'Adopts With Amendments NFPA 70, 2020');
    assert.equal(detail.sourceUrl, fixture.origin + fixture.chapter6 + '#695.3');
    for (const check of ['V1', 'V2', 'V3', 'V5', 'V6', 'V8'])
      assert.equal(detail.checks.find((c) => c.id === check).status, 'pass', check);
    const t1 = tree(job1.pullId);
    assert.deepEqual(
      t1.blocks.filter((x) => x.type === 'heading').map((x) => x.marker),
      ['695.3', '(A)', '(1)', '(2)', '(B)'],
      'the whole section, through to the next peer heading',
    );
    assert.equal(
      t1.blocks[0].text,
      'Placeholder Sources for Sample Pumps',
      'control labels are not text',
    );
    const amended = t1.blocks.find((x) => x.text?.includes('[OSPHD 1, 1R, 2, 3, 4 & 5]'));
    assert.ok(amended, 'a misspelled agency tag is kept as printed');
    for (const mark of ['i', 'amend', 'amend_tag'])
      assert.ok(
        amended.spans.some((s) => s.marks.includes(mark)),
        mark,
      );
    assert.deepEqual(
      t1.blocks.filter((x) => x.type === 'note').map((x) => x.kind),
      ['informational_note', 'exception'],
    );
    assert.deepEqual(
      t1.blocks.filter((x) => x.type === 'list_item').map((x) => [x.marker, x.text, x.level]),
      [
        ['(1)', 'First listed sample combination', 1],
        ['(2)', 'Second listed sample combination', 1],
        ['a.', 'Nested first sample', 2],
        ['b.', 'Nested second sample', 2],
      ],
    );
    const extract = t1.blocks.find((x) => x.text?.endsWith('[20:9.2.2]'));
    assert.ok(extract.spans.some((s) => s.marks.includes('xref_extract')));
    assert.ok(
      extract.spans.some((s) => s.marks.includes('b') && extract.text.slice(s.start, s.end) === '20'),
    );
    assert.ok(extract.text.includes('listed sources'), 'inline clickable terms stay in the sentence');
    const printed = JSON.stringify(t1.blocks);
    for (const label of [
      'Copy link',
      'Link to section',
      'UpCodes Diagrams',
      'Start Free Trial',
      'Code Compare',
    ])
      assert.ok(!printed.includes(label), label);
    assert.ok(
      !t1.blocks.some((x) => x.type === 'gap'),
      'the boundary was confirmed by the next heading',
    );
    assert.deepEqual(t1.meta.heuristicsUsed, ['interactive_text_kept']);
    assert.equal(detail.needsReview, true);

    // 2. No address given: the chapter was learned from the first pull and is still loaded.
    const plan2 = await quick(A.id, target(E, '695.4(B)'));
    const job2 = await finished(plan2);
    assert.deepEqual(
      viewerLoads(a),
      [fixture.chapter6],
      'a loaded chapter is reused without a page load',
    );
    assert.ok(clock.sleeps.includes(1500), 'the short settle between extractions');
    const t2 = tree(job2.pullId);
    assert.deepEqual(
      t2.blocks.filter((x) => x.type === 'heading').map((x) => x.marker),
      ['(B)', '(1)', '(2)'],
    );
    assert.deepEqual(
      t2.blocks.filter((x) => x.variant === 'titled').map((x) => [x.marker, x.title, x.titleTerminator]),
      [
        ['(a)', 'General', '.'],
        ['(b)', 'Feeder Sources', '.'],
      ],
    );
    const pull2 = await ws.pull(job2.pullId);
    assert.equal(
      pull2.needsReview,
      false,
      'a clean automated pull needs no review: ' +
        JSON.stringify(pull2.checks.filter((c) => c.status !== 'pass' && c.status !== 'skipped')),
    );
    assert.equal(pull2.status, 'verified');
    assert.deepEqual(pull2.references, ['700.12']);

    // A deeper request with no heading of its own is narrowed, and says so.
    const plan3 = await quick(A.id, target(E, '695.4(B)(1)(a)'));
    const job3 = await finished(plan3);
    assert.match(job3.note, /no separate heading/i);
    assert.equal((await ws.pull(job3.pullId)).target.section, '695.4(B)(1)');

    // 3. A code never seen before: read its contents once, then find the chapter by convention.
    const plan4 = await quick(A.id, target(F, '903.4', { textBasis: 'model_via_unamended_page' }));
    const job4 = await finished(plan4);
    assert.deepEqual(viewerLoads(a).slice(1), [fixture.fire, fixture.chapter9]);
    const t4 = tree(job4.pullId);
    assert.deepEqual(
      t4.blocks.filter((x) => x.type === 'heading').map((x) => [x.marker, x.text]),
      [
        ['903.4', 'Sample system supervision and alarms.'],
        ['903.4.1', 'Monitoring.'],
        ['903.4.2', 'Alarms.'],
      ],
      'run-in headings split from their paragraphs; the section ends before SECTION 904',
    );
    assert.deepEqual(
      t4.blocks.filter((x) => x.type === 'list_item').map((x) => x.marker),
      ['1.', '2.'],
    );
    const pull4 = await ws.pull(job4.pullId);
    assert.equal(pull4.isModelText, true);
    assert.equal(pull4.banner, 'Adopts Without Amendments');
    assert.equal(pull4.headerLine, 'Example Fire Code 2024 · Chapter 9');
    assert.equal(pull4.needsReview, false);
    // Model text is only ever claimed from a banner read on the page. A page whose banner does not
    // say so is pulled all the same, and saved as the jurisdiction's adopted text, saying why.
    const amendedPlan = await quick(A.id, target(E, '695.5', { textBasis: 'model_via_unamended_page' }));
    const notModel = await finished(amendedPlan);
    const amendedPull = await ws.pull(notModel.pullId);
    assert.equal(amendedPull.isModelText, false);
    assert.equal(amendedPull.target.textBasis, 'jurisdiction_adopted');
    assert.match(amendedPull.banner, /^Adopts With Amendments/);
    assert.match(notModel.note, /banner says the code is adopted with amendments/);
    assert.match(notModel.note, /saved as the jurisdiction’s adopted text, not as model text/);

    // 4. A batch: jobs on the loaded chapter go first, and every page load is paced.
    const before = a.state.requests.length;
    const batch = await ws.draft({
      mode: 'quick',
      request: '',
      accountId: A.id,
      includeDocx: false,
      forceRefresh: false,
      target: target(E, '700.12'),
    });
    const { randomUUID } = require('node:crypto');
    batch.items.push(
      { ...batch.items[0], id: randomUUID(), section: '695.5' },
      { ...batch.items[0], id: randomUUID(), section: '700.16' },
    );
    await ws.approve(batch);
    await until('batch', (s) =>
      s.jobs.filter((j) => j.planId === batch.id).every((j) => j.status === 'complete'),
    );
    assert.deepEqual(
      a.state.requests.slice(before),
      [fixture.electrical, fixture.chapter7],
      '695.5 was read from the chapter already open, then one contents read and one load served both 700 sections',
    );
    // The sign-in visit is the user's own. Every load after it was made by the queue.
    const automated = a.times.filter((_, i) => a.state.requests[i].startsWith('/viewer/'));
    const gaps = automated.slice(1).map((t, i) => t - automated[i]);
    assert.equal(gaps.length, 5);
    assert.ok(
      Math.min(...gaps) >= 16_000,
      'page loads are at least 12 s + jitter apart: ' + gaps.join(','),
    );
    await assert.rejects(ws.settings({ pacing: { minDelaySec: 1 } }), /minDelaySec|Too small|>=/);
    await assert.rejects(ws.settings({ pacing: { maxPerHour: 500 } }));
    assert.equal(ws.pacing.config().minDelaySec, 12);

    // 5. A repeat request is served from the library: no page load.
    const loads = a.state.requests.length;
    const again = await quick(A.id, target(E, '695.5'));
    assert.equal(jobFor(await ws.state(), again).fromCache, true);
    assert.equal(a.state.requests.length, loads);

    // 6. Sign-in expires on A. A stops; B carries on; nothing moves from A to B.
    await ws.account('open', B.id);
    await ws.account('done', B.id);
    a.state.expired = true;
    const stuck = await quick(A.id, target(E, '695.1'), { forceRefresh: true });
    const fine = await quick(B.id, target(E, '700.1'), {
      sourceUrl: fixture.origin + fixture.chapter6,
    });
    const blocked = await finished(stuck, 'blocked');
    assert.equal(blocked.blockedReason, 'session_expired');
    await finished(fine);
    let state = await ws.state();
    assert.equal(state.accounts.find((x) => x.id === A.id).status, 'expired');
    assert.equal(jobFor(state, stuck).accountId, A.id);
    assert.ok(!b.state.requests.includes(fixture.chapter6 + '-never') && viewerLoads(b).length === 1);
    assert.ok(notices.some(([title]) => /Sign-in needed for Account A/.test(title)));
    const attempts = jobFor(state, stuck).attempt;
    await new Promise((resolve) => setTimeout(resolve, 700));
    assert.equal(
      jobFor(await ws.state(), stuck).attempt,
      attempts,
      'a blocked job is never retried by itself',
    );
    // Retry does nothing until the user has signed in again.
    await ws.job('retry', blocked.id);
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(jobFor(await ws.state(), stuck).status, 'queued');
    a.state.expired = false;
    await ws.account('open', A.id);
    // Choosing Done while the sign-in form is still showing leaves the account waiting.
    await ws.account('done', A.id);
    assert.equal((await ws.state()).accounts.find((x) => x.id === A.id).status, 'needs_login');
    await ws.account('open', A.id);
    await ws.driver.show(A.id, 'Account A', fixture.origin + '/home'); // the user signs in
    await ws.account('done', A.id);
    await finished(stuck);

    // 6b. A saved password: when the site signs the account out, CodePull signs in again on the
    // site's own form and the pull carries on. The user is not needed. Each pull below is on the
    // other chapter from the one before, so it loads a page and meets the sign-out.
    const secret = a.state.account.password;
    const email = a.state.account.email;
    const signBackIn = async (job) => {
      // What the user does after a stop: sign in by hand, then let the pull run.
      await ws.job('retry', jobFor(await ws.state(), job).id);
      a.state.expired = false;
      await ws.account('open', A.id);
      await ws.driver.show(A.id, 'Account A', fixture.origin + '/home');
      await ws.account('done', A.id);
      await finished(job);
    };
    await assert.rejects(
      ws.sitePassword(A.id, { username: ' ', password: secret }),
      /Enter the address/,
    );
    assert.equal((await ws.state()).accounts.find((x) => x.id === A.id).hasSavedPassword, false);
    await ws.sitePassword(A.id, { username: email, password: secret });
    assert.equal((await ws.state()).accounts.find((x) => x.id === A.id).hasSavedPassword, true);
    a.state.expired = true;
    const signedOut = await quick(A.id, target(E, '700.12'), { forceRefresh: true });
    await finished(signedOut);
    assert.deepEqual(a.state.signIns, ['accepted']);
    state = await ws.state();
    assert.notEqual(state.accounts.find((x) => x.id === A.id).status, 'expired');
    assert.ok(state.accounts.find((x) => x.id === A.id).autoSignedInAt);
    for (const never of ['/sign-up', '/forgot', '/pricing'])
      assert.ok(!a.state.requests.includes(never), never + ' was opened while signing in');
    // A second sign-out soon after is not answered with another sign-in: something is wrong.
    a.state.expired = true;
    const soonAfter = await quick(A.id, target(E, '695.3'), { forceRefresh: true });
    const tooSoon = await finished(soonAfter, 'blocked');
    assert.equal(tooSoon.blockedReason, 'session_expired');
    assert.match(tooSoon.detail, /within half an hour/);
    assert.deepEqual(a.state.signIns, ['accepted']);
    assert.equal((await ws.state()).accounts.find((x) => x.id === A.id).status, 'expired');
    await signBackIn(soonAfter);
    // A password the site refuses stops the account once. It is not tried again.
    await ws.sitePassword(A.id, { username: email, password: 'not the password' });
    a.state.expired = true;
    const badPassword = await quick(A.id, target(E, '700.16'), { forceRefresh: true });
    const wrong = await finished(badPassword, 'blocked');
    assert.equal(wrong.blockedReason, 'session_expired');
    assert.match(wrong.detail, /did not accept the saved password/);
    assert.deepEqual(a.state.signIns, ['accepted', 'refused']);
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.deepEqual(a.state.signIns, ['accepted', 'refused'], 'a refused password is not retried');
    await signBackIn(badPassword);
    // A verification code is the user's to answer. CodePull stops there.
    await ws.sitePassword(A.id, { username: email, password: secret });
    a.state.askCode = true;
    a.state.expired = true;
    const coded = await quick(A.id, target(E, '695.5'), { forceRefresh: true });
    const asked = await finished(coded, 'blocked');
    assert.match(asked.detail, /verification code/);
    assert.deepEqual(a.state.signIns, ['accepted', 'refused', 'code']);
    a.state.askCode = false;
    await signBackIn(coded);
    // A sign-in form still loading a slow picture when the pull meets it: the page is read at once,
    // and the password is typed once the page has finished loading, as before. The picture outlasts
    // the load's grace and the reader's wait for a page without headings. The same chapter is loaded
    // again, so the next step finds the page it expects.
    a.state.signInPictureMs = 22_000;
    a.state.expired = true;
    ws.driver.invalidate(A.id);
    const slowForm = await quick(A.id, target(E, '695.5'), { forceRefresh: true });
    await finished(slowForm);
    assert.deepEqual(a.state.signIns, ['accepted', 'refused', 'code', 'accepted']);
    a.state.signInPictureMs = 0;
    // The password is nowhere but in its encrypted file: not in the database, the log, or any
    // other file CodePull or its browser wrote.
    const holders = [];
    const locked = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
          continue;
        }
        let bytes;
        try {
          bytes = fs.readFileSync(full);
        } catch (error) {
          // On Windows, Chromium keeps some of its own profile files locked while it runs.
          if (!['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) throw error;
          locked.push(path.relative(workDir, full));
          continue;
        }
        if (bytes.includes(secret)) holders.push(path.relative(workDir, full));
      }
    };
    walk(workDir);
    assert.deepEqual(holders, [], 'the saved password was found in plain text');
    // Every file CodePull writes itself was read. Only the browser profile may hold locked files.
    const profile = path.relative(workDir, path.join(workDir, 'browser-profile'));
    assert.deepEqual(
      locked.filter((file) => !file.startsWith(profile + path.sep)),
      [],
      'a file CodePull writes could not be read',
    );
    assert.ok(!JSON.stringify(store.logs()).includes(email), 'the sign-in name reached the log');
    assert.equal(
      Number(store.one('SELECT has_saved_password n FROM accounts WHERE id=?', A.id).n),
      1,
      'only the fact that a password is saved is in the database',
    );
    await ws.sitePassword(A.id, null);
    assert.equal((await ws.state()).accounts.find((x) => x.id === A.id).hasSavedPassword, false);
    assert.ok(!fs.existsSync(path.join(workDir, 'site-passwords', A.id + '.bin')));

    // 7. A rate limit stops the whole site until the user resumes.
    a.state.limited = true;
    const limited = await quick(A.id, target(E, '700.16'), { forceRefresh: true });
    assert.equal((await finished(limited, 'blocked')).blockedReason, 'rate_limited');
    state = await ws.state();
    assert.equal(state.automation.sitePaused, true);
    const held = await quick(B.id, target(E, '695.3'), { forceRefresh: true });
    await new Promise((resolve) => setTimeout(resolve, 700));
    assert.equal(
      jobFor(await ws.state(), held).status,
      'queued',
      'no account pulls while the site is paused',
    );
    // The stop sits under every automated page load: catalog reads and Claude's tools use the
    // same door as the queue, so a healthy account cannot load a page either.
    const quiet = b.state.requests.length;
    const halted = (error) => error.name === 'Halted' && /paused for every account/.test(error.message);
    await assert.rejects(ws.pulls.listCodes(B.id, 'colorado', true), halted);
    await assert.rejects(ws.pulls.readContents(B.id, 'colorado', 'example-fire-code-2024'), halted);
    await assert.rejects(
      ws.pulls.pull({ target: target(E, '700.12'), accountId: B.id, accountLabel: 'Account B' }),
      halted,
    );
    assert.deepEqual(await ws.catalog('codes', 'colorado', B.id, true), [], 'no index read either');
    assert.equal(b.state.requests.length, quiet);
    a.state.limited = false;
    await ws.pause(false);
    await finished(held);
    await ws.account('resume', A.id);
    await ws.job('retry', jobFor(await ws.state(), limited).id);
    await finished(limited);

    // The user's pause is the same stop.
    await ws.pause(true);
    await assert.rejects(
      ws.pulls.pull({ target: target(E, '700.12'), accountId: B.id, accountLabel: 'Account B' }),
      (error) => error.name === 'Halted' && /Pulling is paused/.test(error.message),
    );
    await ws.pause(false);

    // A place of two words: its list of codes is read from the address the site uses for it,
    // `/codes/north_carolina`, never `/codes/north-carolina`, a page the site does not have.
    const carolinaFrom = b.state.requests.length;
    // A code listed by the state's own year is filed under the edition its address names.
    assert.deepEqual(
      (await ws.catalog('codes', 'north_carolina', B.id, true)).map((c) => [
        c.jurisdiction,
        c.codeId,
        c.edition,
      ]),
      [
        ['north_carolina', 'example-state-fire-code-2024', '2024'],
        ['north_carolina', 'example-fire-code-2021', '2021'],
      ],
    );
    assert.deepEqual(b.state.requests.slice(carolinaFrom), ['/codes/north_carolina']);

    // When the user opens an account's window, whatever was using that account stops at once
    // and waits. Nothing else touches the page until they choose Done.
    let taken;
    b.onRequest = () => {
      b.onRequest = undefined;
      taken = ws.account('open', B.id);
    };
    await assert.rejects(
      ws.pulls.pull({ target: target(E, '700.12'), accountId: B.id, accountLabel: 'Account B' }),
      (error) => error.name === 'TakenByUser',
      'an operation in flight ends when the user takes the window',
    );
    await taken;
    const mine = b.state.requests.length;
    await assert.rejects(
      ws.pulls.identify(B.id, target(E, '700.12')),
      (error) => error.name === 'TakenByUser',
    );
    const waits = await quick(B.id, target(E, '700.12'), { forceRefresh: true });
    await new Promise((resolve) => setTimeout(resolve, 600));
    assert.equal(jobFor(await ws.state(), waits).status, 'queued', 'the queue waits for Done');
    assert.equal(b.state.requests.length, mine, 'nothing loads in a window the user is using');
    await ws.account('done', B.id);
    await finished(waits);

    // At the page-load limit, a section on the chapter that is already open still comes: it costs
    // no page load. A section on another chapter waits for the limit.
    const usedThisHour = (await ws.state()).accounts.find((x) => x.id === B.id).pace.loadsLastHour;
    await ws.settings({ pacing: { maxPerHour: usedThisHour } });
    const sameChapter = await quick(B.id, target(E, '700.16'), { forceRefresh: true });
    const loadedNow = b.state.requests.length;
    await finished(sameChapter);
    assert.equal(b.state.requests.length, loadedNow);
    const otherChapter = await quick(B.id, target(E, '695.5'), { forceRefresh: true });
    const deferred = await until('a deferred job', (s) => {
      const job = jobFor(s, otherChapter);
      return job && job.status === 'queued' && job.notBefore ? job : undefined;
    });
    assert.match(deferred.detail, /page-load limit/);
    assert.equal(b.state.requests.length, loadedNow);
    await ws.settings({ pacing: { maxPerHour: 40 } });
    await ws.job('cancel', deferred.id);

    // A stop is cleared only by Resume. Looking at the account window is not that, and neither
    // is a session check.
    const statusOf = async (id) => (await ws.state()).accounts.find((x) => x.id === id).status;
    a.state.paywalled = true;
    const denied = await quick(A.id, target(E, '110.1'), { forceRefresh: true });
    assert.equal((await finished(denied, 'blocked')).blockedReason, 'paywall');
    assert.equal(await statusOf(A.id), 'blocked');
    a.state.paywalled = false;
    await ws.account('open', A.id);
    await ws.account('done', A.id);
    assert.equal(await statusOf(A.id), 'blocked', 'closing the window does not clear a stop');
    await ws.account('check', A.id);
    assert.equal(await statusOf(A.id), 'blocked', 'nor does a session check');
    const parkedA = await quick(A.id, target(E, '695.5'), { forceRefresh: true });
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(jobFor(await ws.state(), parkedA).status, 'queued', 'a stopped account gets no work');
    await ws.account('resume', A.id);
    await finished(parkedA);
    // The stop page sat at the chapter's own address. The retry loads the chapter afresh instead
    // of reading the stop page again as if it were the chapter.
    const beforeRetry = viewerLoads(a).length;
    await ws.job('retry', jobFor(await ws.state(), denied).id);
    await finished(denied);
    assert.deepEqual(viewerLoads(a).slice(beforeRetry), [fixture.chapter1]);

    // A human check is often served with a "denied" status. It is still a human check: every
    // account stops, not only the one that met it.
    b.state.challenged403 = true;
    const checked = await quick(B.id, target(E, '110.1'), { forceRefresh: true });
    assert.equal((await finished(checked, 'blocked')).blockedReason, 'challenge');
    assert.equal((await ws.state()).automation.sitePaused, true);
    b.state.challenged403 = false;
    await ws.account('resume', B.id);
    await ws.pause(false);
    await ws.job('retry', jobFor(await ws.state(), checked).id);
    await finished(checked);

    // A server fault is the site's trouble, not the account's: tried again later, like a network fault.
    a.state.serverErrors = 1;
    const shaky = await quick(A.id, target(E, '700.12'), { forceRefresh: true });
    await until('the server-fault backoff', (s) => {
      const job = jobFor(s, shaky);
      return job && job.status === 'queued' && job.attempt === 1 && /Network problem/.test(job.detail)
        ? job
        : undefined;
    });
    assert.notEqual(await statusOf(A.id), 'blocked', 'the account is not stopped for the site’s fault');
    clock.t += 31_000;
    ws.scheduler.wake();
    await finished(shaky);

    // Three pulls in a row that cannot be read stop the account, so a queue never drains into a
    // site that has changed or is failing.
    const unreadable = [];
    for (const section of ['800.1', '800.2', '800.3'])
      unreadable.push(await quick(B.id, target(E, section)));
    await until('the account to be stopped', async () => (await statusOf(B.id)) === 'blocked', 90_000);
    assert.deepEqual(
      (await ws.state()).jobs.filter((j) => unreadable.includes(j.planId)).map((j) => j.blockedReason),
      ['layout_changed', 'layout_changed', 'layout_changed'],
    );
    assert.ok(
      notices.some(
        ([title, body]) => /Account B was stopped/.test(title) && /3 pulls in a row/.test(body),
      ),
    );
    const afterStop = b.state.requests.length;
    const parkedB = await quick(B.id, target(E, '695.1'), { forceRefresh: true });
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(jobFor(await ws.state(), parkedB).status, 'queued');
    assert.equal(b.state.requests.length, afterStop);
    await ws.account('resume', B.id);
    await finished(parkedB);

    // Watching costs nothing: the window shows what the pull loads and loads nothing of its own.
    await ws.settings({ showBrowser: true });
    await ws.driver.closeAccount(B.id);
    const beforeWatch = b.state.requests.length;
    const watched = await quick(B.id, target(E, '700.16'), { forceRefresh: true });
    await finished(watched);
    assert.deepEqual(b.state.requests.slice(beforeWatch), [fixture.chapter7]);
    await ws.settings({ showBrowser: false });

    // 8. A network fault is retried later, with a delay. Nothing else is.
    a.state.offline = 1;
    const flaky = await quick(A.id, target(E, '700.1'), { forceRefresh: true });
    const delayed = await until('network backoff', (s) => {
      const job = jobFor(s, flaky);
      return job && job.status === 'queued' && job.attempt === 1 && /Network problem/.test(job.detail)
        ? job
        : undefined;
    });
    assert.ok(delayed);
    clock.t += 31_000;
    ws.scheduler.wake();
    assert.equal((await finished(flaky)).attempt, 2);

    // 9. A section that is not on the page is a stop, with the reason and what to do.
    const missing = await quick(A.id, target(E, '695.99'));
    const absent = await finished(missing, 'blocked');
    assert.equal(absent.blockedReason, 'not_found');
    assert.match(absent.detail, /not printed/);
    // Only the user can move a stopped job to another of their accounts.
    await ws.job('reassign', absent.id, B.id);
    const moved = await finished(missing, 'blocked');
    assert.equal(moved.accountId, B.id);
    assert.ok(store.logs().some((row) => row.event === 'manual_reassign'));

    // 10. Purchase and sign-up addresses are never loaded, by the app or by a link on the page.
    await assert.rejects(ws.driver.open(A.id, fixture.origin + '/pricing'), /outside/);
    await ws.driver.evaluate(A.id, () => {
      const link = document.querySelector('a[href="/pricing"]');
      if (link) link.click();
      return true;
    });
    await new Promise((resolve) => setTimeout(resolve, 400));
    for (const site of [a, b])
      assert.ok(!site.state.requests.some((p) => /pricing|signup|checkout/.test(p)));

    // 11. The diagnostics outline describes structure and carries no text.
    const outline = JSON.stringify(await ws.driver.evaluate(A.id, readOutline));
    assert.ok(outline.includes('"heading":true'));
    // It also says where each adoption label is and which banner rule would set it aside.
    const labels = JSON.parse(outline).adoption;
    assert.ok(labels.length >= 1, 'the adoption label is described');
    for (const label of labels)
      assert.deepEqual(
        [
          label.kind,
          label.leaf,
          label.readableTag,
          label.inChrome,
          label.fixed,
          label.shown,
          label.afterChapterHeading,
        ],
        ['with', true, true, false, false, true, false],
      );
    for (const word of ['placeholder', 'Sample', 'sample']) assert.ok(!outline.includes(word), word);

    // 12. Capture by hand, the recovery for a pull that could not be read. With the queue paused
    // nothing navigates by itself; the user selects, and the same checks apply.
    await ws.pause(true);
    const loadsBefore = a.state.requests.length;
    const byHand = await quick(A.id, target(E, '700.12'), {
      forceRefresh: true,
      sourceUrl: fixture.origin + fixture.chapter7,
    });
    await new Promise((resolve) => setTimeout(resolve, 600));
    const manual = jobFor(await ws.state(), byHand);
    assert.equal(manual.status, 'queued');
    assert.equal(a.state.requests.length, loadsBefore);
    await ws.job('open', manual.id);
    await ws.driver.evaluate(A.id, () => {
      const start = document.getElementById('700.12');
      const end = document.getElementById('700.16');
      const range = document.createRange();
      range.setStartBefore(start);
      range.setEndBefore(end);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return true;
    });
    await ws.job('capture', manual.id);
    const captured = jobFor(await ws.state(), byHand);
    assert.equal(captured.status, 'complete');
    assert.deepEqual(tree(captured.pullId).meta.heuristicsUsed, ['user_selected_section_boundary']);
    // With nothing highlighted, the requested section is read from the page the user opened.
    const handsFree = await quick(A.id, target(E, '700.16'), {
      forceRefresh: true,
      sourceUrl: fixture.origin + fixture.chapter7,
    });
    const openJob = jobFor(await ws.state(), handsFree);
    await ws.job('open', openJob.id);
    await ws.driver.evaluate(A.id, () => (getSelection().removeAllRanges(), true));
    const loadsOpen = a.state.requests.length;
    await ws.job('capture', openJob.id);
    const readJob = jobFor(await ws.state(), handsFree);
    assert.equal(readJob.status, 'complete');
    assert.equal(a.state.requests.length, loadsOpen, 'capturing loads nothing');
    assert.deepEqual(
      tree(readJob.pullId)
        .blocks.filter((x) => x.type === 'heading')
        .map((x) => x.marker),
      ['700.16'],
    );
    assert.ok(!tree(readJob.pullId).meta.heuristicsUsed.includes('user_selected_section_boundary'));
    // A section that the open page does not print is not guessed at.
    const wrongPage = await quick(A.id, target(E, '695.5'), {
      forceRefresh: true,
      sourceUrl: fixture.origin + fixture.chapter7,
    });
    const misplaced = jobFor(await ws.state(), wrongPage);
    await ws.job('open', misplaced.id);
    await assert.rejects(ws.job('capture', misplaced.id), /not printed on the open page/);
    assert.equal(jobFor(await ws.state(), wrongPage).blockedReason, 'user_action_required');
    await ws.job('cancel', misplaced.id);
    await ws.account('done', A.id);
    await ws.pause(false);

    // 13. A whole code: its contents read once, then one job per chapter through the same queue,
    // pacing and stop rules. A chapter the contents mark reserved is never loaded; one whose page
    // prints it as reserved gets no document; a page the site does not have is a gap. The bundle
    // lists every chapter, in order, with what became of it.
    const N = { jurisdiction: 'nevada', codeId: 'example-mechanical-code-2024', edition: '2024' };
    const loadsBeforeContents = viewerLoads(a).length;
    const wholeCode = await ws.harvest({
      ...N,
      textBasis: 'jurisdiction_adopted',
      accountId: A.id,
      includeDocx: true,
    });
    assert.deepEqual(
      viewerLoads(a).slice(loadsBeforeContents),
      [fixture.mechanical],
      'one page load drafts the plan: the contents',
    );
    assert.equal(wholeCode.status, 'draft', 'nothing is pulled before approval');
    assert.deepEqual(
      wholeCode.harvest.chapters.map((c) => [c.designation, c.contents]),
      [
        ['1', 'text'],
        ['2', 'text'],
        ['3', 'reserved'],
        ['4', 'text'],
        ['5', 'text'],
        ['6', 'text'],
        ['A', 'text'],
        ['B', 'gap'],
      ],
    );
    assert.deepEqual(
      wholeCode.harvest.chapters.filter((c) => c.unlinked).map((c) => [c.title, c.url, c.itemId]),
      [['Informative Annex B Sample Guidance', fixture.origin + fixture.mechanical, undefined]],
      'an annex the contents list with no link is recorded, never given a page or an item',
    );
    assert.deepEqual(
      wholeCode.items.map((i) => [i.section, i.scope, i.sourceUrl]),
      [
        ['1', 'chapter', fixture.origin + fixture.mech1],
        ['2', 'chapter', fixture.origin + fixture.mech2],
        ['4', 'chapter', fixture.origin + fixture.mech4],
        ['5', 'chapter', fixture.origin + fixture.mech5],
        ['6', 'chapter', fixture.origin + fixture.mech6],
        ['A', 'chapter', fixture.origin + fixture.mechA],
      ],
    );
    await ws.approve(wholeCode);
    const chapterJobs = await until(
      'every chapter job to finish',
      (s) => {
        const jobs = s.jobs.filter((j) => j.planId === wholeCode.id);
        return (
          jobs.length === 6 &&
          jobs.every((j) => ['complete', 'blocked', 'failed'].includes(j.status)) &&
          jobs
        );
      },
      180_000,
    );
    const chapterJob = Object.fromEntries(chapterJobs.map((j) => [j.target.section, j]));
    for (const n of ['1', '2', '4', 'A'])
      assert.ok(chapterJob[n].status === 'complete' && chapterJob[n].pullId, 'chapter ' + n + ' pulled');
    assert.deepEqual(
      tree(chapterJob['1'].pullId)
        .blocks.filter((x) => x.type === 'heading')
        .map((x) => x.marker),
      ['Chapter 1', '101.1', '101.2'],
      'one document holds the whole chapter',
    );
    assert.equal(chapterJob['6'].status, 'complete');
    assert.equal(chapterJob['6'].pullId, undefined, 'a chapter printed as reserved has no document');
    assert.match(chapterJob['6'].detail, /^Reserved/);
    assert.notEqual(chapterJob['5'].status, 'complete');
    assert.ok(
      !a.state.requests.includes(fixture.mech3),
      'a chapter reserved in the contents is never loaded',
    );
    const chapterDir = path.join(workDir, 'whole-code');
    fs.mkdirSync(chapterDir);
    const chooseFolder = dialog.showOpenDialog;
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chapterDir] });
    let codeBundle;
    try {
      codeBundle = await ws.bundle(wholeCode.id);
    } finally {
      dialog.showOpenDialog = chooseFolder;
    }
    const codeManifest = JSON.parse(fs.readFileSync(path.join(codeBundle, 'manifest.json'), 'utf8'));
    assert.deepEqual(
      codeManifest.harvest.chapters.map((c) => [c.title, c.status]),
      [
        ['Chapter 1 Administration Samples', 'TEXT'],
        ['Chapter 2 Formatting Samples', 'TEXT'],
        ['Chapter 3 [Reserved]', 'RESERVED'],
        ['Chapter 4 Long Samples', 'TEXT'],
        ['Chapter 5 Sample Hydronics', 'GAP'],
        ['Chapter 6 Sample Plumbing', 'RESERVED'],
        ['Appendix A Sample Appendix', 'TEXT'],
        ['Informative Annex B Sample Guidance', 'GAP'],
      ],
    );
    for (const c of codeManifest.harvest.chapters.filter((x) => x.status === 'TEXT')) {
      const bytes = fs.readFileSync(path.join(codeBundle, c.pdf));
      assert.equal(createHash('sha256').update(bytes).digest('hex'), c.sha256, c.title + ' checksum');
      assert.ok(c.pages >= 1 && c.sourceUrl && c.pulledAt, c.title + ' record');
    }
    // Named in the contents' order, so the folder lists them that way.
    const chapterPdfs = fs.readdirSync(path.join(codeBundle, 'pdf')).filter((f) => f.endsWith('.pdf'));
    assert.deepEqual(
      chapterPdfs.sort().map((f) => f.slice(0, 3)),
      ['01-', '02-', '04-', '07-'],
    );
    for (const c of codeManifest.harvest.chapters.filter((x) => x.status === 'TEXT')) {
      assert.match(c.check, /^(?:Verified|Needs review)/, c.title + ' check');
      assert.equal(typeof c.gaps, 'number');
      assert.match(c.adoptionBanner, /^Adopts With Amendments/, c.title + ' banner as printed');
    }
    const codeIndex = fs.readFileSync(path.join(codeBundle, 'INDEX.md'), 'utf8');
    assert.match(
      codeIndex,
      /\| # \| Chapter \| Status \| Pages \| Check \| PDF \| PDF sha256 \| Note \|/,
    );
    assert.match(codeIndex, /## Chapters/);
    assert.match(codeIndex, /\| 3 \| Chapter 3 \\\[Reserved\\\] \| RESERVED \|/);
    assert.match(codeIndex, /\| 5 \| Chapter 5 Sample Hydronics \| GAP \|/);
    assert.match(
      codeIndex,
      /\| 8 \| Informative Annex B Sample Guidance \| GAP \|.*the site does not host it\. Not loaded\. \|/,
    );
    assert.match(
      fs.readFileSync(path.join(codeBundle, 'GAPS.md'), 'utf8'),
      /## Chapters the site does not host[\s\S]*- 8\. Informative Annex B Sample Guidance — listed with no page\. Not loaded\./,
    );
    assert.match(
      fs.readFileSync(path.join(codeBundle, 'GAPS.md'), 'utf8'),
      /## Reserved chapters[\s\S]*§ 6 — Printed as reserved on its page\./,
    );

    // 13a. The diagnostics export alone says how each chapter ended, why, how long it took and
    // where that time went: pacing, loading, scrolling, the documents. None of it is code text.
    const files = await ws.diagnosticsFiles();
    const codeRun = JSON.parse(files['runs.json']).find((p) => p.id === wholeCode.id);
    assert.equal(codeRun.name, 'Whole code · example-mechanical-code-2024 2024 (nevada)');
    assert.deepEqual(
      codeRun.jobs.map((j) => j.unit),
      ['Chapter 1', 'Chapter 2', 'Chapter 4', 'Chapter 5', 'Chapter 6', 'Appendix A'],
    );
    const runOf = Object.fromEntries(codeRun.jobs.map((j) => [j.target.section, j]));
    for (const n of ['1', '2', '4', 'A']) {
      const job = runOf[n];
      assert.match(job.outcome, /^Saved · (?:verified|needs review)$/, n + ': ' + job.outcome);
      assert.ok(job.time.total > 0 && job.time.loading > 0, n + ': its time and its page load');
      assert.ok(job.time.checking > 0, n + ': making and checking the documents is timed');
      const { total, ...parts } = job.time;
      assert.equal(
        Object.values(parts).reduce((x, y) => x + y, 0),
        total,
        n + ': the parts add up to the whole',
      );
      assert.ok(job.pageLoads >= 1, n + ': its page load is counted');
      assert.match(job.notes, /\d+ lines/, n + ': its notes');
    }
    assert.equal(runOf['6'].outcome, 'Reserved (no text)');
    assert.match(runOf['5'].outcome, /^(?:Stopped|Failed) · /);
    const codeLines = files['logs.jsonl'].split('\n').map((line) => JSON.parse(line));
    for (const n of ['1', '2', '4', 'A']) {
      const own = codeLines.filter((l) => l.jobId === chapterJob[n].id);
      const loads = own.filter((l) => l.event === 'page.load' && l.data.outcome === 'loaded');
      assert.ok(loads.length >= 1, n + ': its page load is logged with the pull');
      assert.ok(
        loads.every((l) => !/[?#]/.test(l.data.address)),
        'addresses carry no query',
      );
      assert.ok(
        own.some((l) => l.event === 'page.scrolled'),
        n + ': the scroll through the chapter is logged',
      );
      assert.ok(
        codeLines.some((l) => l.event === 'pull.saved' && l.pullId === chapterJob[n].pullId),
        n + ': its save is logged',
      );
    }
    const summaryMd = files['SUMMARY.md'];
    assert.match(summaryMd, /### Whole code · example-mechanical-code-2024 2024 \(nevada\)/);
    assert.match(summaryMd, /\| 6 \| Appendix A \| Saved/);
    const words = tree(chapterJob['1'].pullId).blocks.find((x) => x.type === 'paragraph').text;
    for (const [name, content] of Object.entries(files)) {
      assert.ok(!content.includes(words), name + ' holds section text');
      // The notices that named an account ("Account A was stopped") are logged without its name.
      for (const label of ['Account A', 'Account B'])
        assert.ok(!content.includes(label), name + ' holds the name ' + label);
    }

    // 13b. A whole chapter named by a section in it, as a plan may name Appendix A "A101", is
    // that chapter, found from the contents already read, and the job's note says so.
    const byFirstSection = await quick(A.id, target(N, 'A101', { scope: 'chapter' }), {
      forceRefresh: true,
    });
    const appendixJob = await finished(byFirstSection);
    assert.equal(
      tree(appendixJob.pullId).blocks.find((x) => x.type === 'heading').marker,
      'Appendix A',
      'Appendix A, not a section numbered A101',
    );
    assert.match(appendixJob.note ?? '', /Asked for “A101” as a whole chapter.*Appendix A/);

    // 13c. A code adopted with amendments that delete whole chapters. A chapter the contents strike
    // through is never loaded; one struck through only in the contents beside its own page, which
    // shows no code text, ends with no document and no stop. A page that shows no code text and
    // whose entry is printed plainly still stops, as a page CodePull cannot read.
    const U = { jurisdiction: 'utah', codeId: 'example-amended-code-2021', edition: '2021' };
    // An hour on, so the hourly page-load limit the steps above reached has room again.
    clock.t += 60 * 60_000;
    const amendedCode = await ws.harvest({
      ...U,
      textBasis: 'jurisdiction_adopted',
      accountId: A.id,
      includeDocx: false,
    });
    assert.deepEqual(
      amendedCode.harvest.chapters.map((c) => [c.designation, c.contents]),
      [
        ['1', 'text'],
        ['2', 'deleted'],
        ['3', 'text'],
        ['4', 'text'],
      ],
    );
    assert.deepEqual(
      amendedCode.items.map((i) => i.section),
      ['1', '3', '4'],
    );
    await ws.approve(amendedCode);
    const amendedJobs = await until(
      'every amended chapter job to finish',
      (s) => {
        const jobs = s.jobs.filter((j) => j.planId === amendedCode.id);
        return (
          jobs.length === 3 &&
          jobs.every((j) => ['complete', 'blocked', 'failed'].includes(j.status)) &&
          jobs
        );
      },
      120_000,
    );
    const amendedJob = Object.fromEntries(amendedJobs.map((j) => [j.target.section, j]));
    assert.ok(amendedJob['1'].status === 'complete' && amendedJob['1'].pullId, 'chapter 1 pulled');
    assert.equal(amendedJob['3'].status, 'complete', 'a deleted chapter is not a stop');
    assert.equal(amendedJob['3'].pullId, undefined, 'a deleted chapter has no document');
    assert.match(amendedJob['3'].detail, /^Deleted: /);
    assert.equal(amendedJob['4'].status, 'blocked');
    assert.equal(
      amendedJob['4'].blockedReason,
      'layout_changed',
      'an empty page not struck still stops',
    );
    assert.ok(
      !a.state.requests.includes(fixture.amend2),
      'a chapter the contents strike through is never loaded',
    );
    assert.equal(
      (await ws.state()).accounts.find((x) => x.id === A.id).status,
      'ok',
      'a deleted chapter is not trouble with the site',
    );
    const amendedDir = path.join(workDir, 'amended-code');
    fs.mkdirSync(amendedDir);
    const chooseAmendedFolder = dialog.showOpenDialog;
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [amendedDir] });
    let amendedBundle;
    try {
      amendedBundle = await ws.bundle(amendedCode.id);
    } finally {
      dialog.showOpenDialog = chooseAmendedFolder;
    }
    assert.deepEqual(
      JSON.parse(
        fs.readFileSync(path.join(amendedBundle, 'manifest.json'), 'utf8'),
      ).harvest.chapters.map((c) => [c.title, c.status]),
      [
        ['Chapter 1 Sample Scope', 'TEXT'],
        ['Chapter 2 Sample Hangars', 'DELETED'],
        ['Chapter 3 Sample Laboratories', 'DELETED'],
        ['Chapter 4 Sample Blank', 'GAP'],
      ],
    );
    const amendedGaps = fs.readFileSync(path.join(amendedBundle, 'GAPS.md'), 'utf8');
    assert.match(
      amendedGaps,
      /## Chapters deleted by the jurisdiction[\s\S]*- 2\. Chapter 2 Sample Hangars — struck through in the contents\. Not loaded\.[\s\S]*§ 3 — Struck through as deleted on its page, with no code text\./,
    );
    const amendedRun = JSON.parse((await ws.diagnosticsFiles())['runs.json']).find(
      (p) => p.id === amendedCode.id,
    );
    assert.equal(
      amendedRun.jobs.find((j) => j.target.section === '3').outcome,
      'Deleted by the jurisdiction (no text)',
    );
    await ws.job('cancel', amendedJob['4'].id);

    // 13d. A code a state wrote itself: chapters and sections numbered with a word in front
    // ("Chapter SPS 381", "SPS 381.01"), an appendix listed beside one chapter, and a title that
    // prints no year anywhere. Every chapter is placed, the appendix is a unit of its own, the
    // struck chapter is never loaded, and each pull says the year is the one given.
    const W = {
      jurisdiction: 'wisconsin',
      codeId: 'example-state-plumbing-code-1',
      edition: '2025',
    };
    clock.t += 60 * 60_000;
    const stateCode = await ws.harvest({
      ...W,
      textBasis: 'jurisdiction_adopted',
      accountId: A.id,
      includeDocx: false,
    });
    assert.deepEqual(
      stateCode.harvest.chapters.map((c) => [c.designation, c.contents]),
      [
        ['SPS381', 'text'],
        ['SPS382', 'text'],
        ['SPS386', 'deleted'],
        ['SPS382-APPENDIX', 'text'],
      ],
    );
    assert.deepEqual(
      stateCode.items.map((i) => i.section),
      ['SPS381', 'SPS382', 'SPS382-APPENDIX'],
    );
    await ws.approve(stateCode);
    const stateJobs = await until(
      'every state chapter job to finish',
      (s) => {
        const jobs = s.jobs.filter((j) => j.planId === stateCode.id);
        return (
          jobs.length === 3 &&
          jobs.every((j) => ['complete', 'blocked', 'failed'].includes(j.status)) &&
          jobs
        );
      },
      120_000,
    );
    const stateJob = Object.fromEntries(stateJobs.map((j) => [j.target.section, j]));
    for (const unit of ['SPS381', 'SPS382', 'SPS382-APPENDIX'])
      assert.ok(
        stateJob[unit].status === 'complete' && stateJob[unit].pullId,
        unit +
          ' pulled: ' +
          JSON.stringify([stateJob[unit].status, stateJob[unit].blockedReason, stateJob[unit].detail]),
      );
    const stateOne = tree(stateJob.SPS381.pullId);
    assert.equal(
      stateOne.meta.headerLine,
      'Example State Plumbing Code · Chapter SPS 381 Sample Definitions',
    );
    assert.deepEqual(
      stateOne.blocks.filter((b) => b.type === 'heading').map((b) => b.marker),
      ['Chapter SPS 381', 'SPS 381.01', 'SPS 381.02', 'SPS 381.03'],
      'the numbers are kept as printed',
    );
    assert.match(stateJob.SPS381.note ?? '', /prints no edition year\. 2025 is the edition given/);
    assert.equal(
      tree(stateJob['SPS382-APPENDIX'].pullId).blocks.find((b) => b.type === 'heading').marker,
      'Chapter SPS 382 Appendix',
      'the appendix, not chapter SPS 382 again',
    );
    assert.notEqual(stateJob.SPS382.pullId, stateJob['SPS382-APPENDIX'].pullId);
    assert.ok(!a.state.requests.includes(fixture.sps386), 'a struck chapter is never loaded');
    assert.equal(
      (await ws.state()).accounts.find((x) => x.id === A.id).status,
      'ok',
      'a code numbered this way is no trouble with the site',
    );
    // A section asked for by its printed number is found in the chapter its number names.
    const stateSection = await finished(await quick(A.id, target(W, 'SPS 382.20')));
    assert.equal((await ws.pull(stateSection.pullId)).target.section, 'SPS382.20');
    assert.deepEqual(
      tree(stateSection.pullId)
        .blocks.filter((b) => b.type === 'heading')
        .map((b) => b.marker),
      ['SPS 382.20'],
    );
    // A model code's name in front of a number is the code, not part of the number.
    await assert.rejects(quick(A.id, target(F, 'IBC 903.2')), /without the code’s name/);

    // 13e. A model code a state titles by the year it adopted it: its address names the model
    // code's edition (2021), and its title, search box and window title print only the state's
    // (2024), as North Carolina's 2024 fire code is the 2021 IFC at `ifc-2021`. Every chapter is
    // pulled under the edition the address names, each pull says what the title prints, and a
    // code titled this way is no trouble with the site.
    const C = { jurisdiction: 'north_carolina', codeId: 'example-fire-code-2021', edition: '2021' };
    clock.t += 60 * 60_000;
    const carolinaCode = await ws.harvest({
      ...C,
      textBasis: 'jurisdiction_adopted',
      accountId: A.id,
      includeDocx: false,
    });
    assert.deepEqual(
      carolinaCode.items.map((i) => i.section),
      ['1', '2'],
    );
    await ws.approve(carolinaCode);
    const carolinaJobs = await until(
      'every chapter of the code titled by its state year to finish',
      (s) => {
        const jobs = s.jobs.filter((j) => j.planId === carolinaCode.id);
        return (
          jobs.length === 2 &&
          jobs.every((j) => ['complete', 'blocked', 'failed'].includes(j.status)) &&
          jobs
        );
      },
      120_000,
    );
    for (const job of carolinaJobs) {
      assert.ok(
        job.status === 'complete' && job.pullId,
        'chapter ' +
          job.target.section +
          ' pulled: ' +
          JSON.stringify([job.status, job.blockedReason, job.detail]),
      );
      assert.match(
        job.note ?? '',
        /title prints 2024, not 2021\. Its address on the site, example-fire-code-2021, names the 2021 edition asked for/,
      );
      assert.equal((await ws.pull(job.pullId)).target.edition, '2021');
    }
    const carolinaOne = tree(carolinaJobs.find((j) => j.target.section === '1').pullId);
    assert.equal(
      carolinaOne.meta.headerLine,
      '2024 Example Carolina Fire Code · Chapter 1 Sample Administration',
      'the header prints the title the page prints',
    );
    assert.equal(
      (await ws.state()).accounts.find((x) => x.id === A.id).status,
      'ok',
      'a code titled by its state year is no trouble with the site',
    );
    // Asked for under a year neither its title nor its address prints, it is still refused, and
    // the pull says which year the title prints.
    const wrongYear = await finished(
      await quick(A.id, target({ ...C, edition: '2018' }, '101.1')),
      'blocked',
    );
    assert.match(wrongYear.detail, /title prints 2024, not the 2018 edition asked for/);

    // 14. A capture interrupted by a crash returns to the queue for the same account.
    const interrupted = await quick(A.id, target(E, '700.16'), { forceRefresh: true });
    await finished(interrupted);
    store.run(
      "UPDATE queue_jobs SET status='extracting',attempt=1 WHERE id=?",
      jobFor(await ws.state(), interrupted).id,
    );
    await ws.stop();
    store.db.close();
    const reopened = new Store(dbFile, path.join(project, 'src', 'db', 'migrations'));
    const recovered = reopened.jobs().find((j) => j.planId === interrupted);
    assert.equal(recovered.status, 'queued');
    assert.equal(recovered.accountId, A.id);
    assert.equal(
      reopened.pulls().filter((p) => p.target.section === '700.16').length,
      1,
      'nothing half-saved',
    );
    reopened.db.close();
    console.log(
      'Passed automated pulls: exact address, learned and conventional chapter lookup, contents read, chapter reuse, pacing limits, ' +
        'run-in and semantic headings, lists, titled paragraphs, amendments, narrowed subsection, model-text banner, library reuse, ' +
        'expired session without account switching, signing in again with a saved password (also on a sign-in page still loading a slow picture, and stopping on a refused password, a verification code or a repeat sign-out), a site-wide stop that holds for every automated load, handing an account to the user, ' +
        'reuse of a loaded chapter at the page-load limit, a stop that only Resume clears, a human check served as "denied", ' +
        'a server fault retried, an account stopped after three unreadable pulls, a watch window that loads nothing, ' +
        'network retry, not-found stop, manual reassignment, ' +
        'forbidden addresses, text-free diagnostics, capture by hand, a whole code chapter by chapter (reserved and missing ' +
        'chapters included) with its chapter index, chapters the jurisdiction deleted, a state-written code numbered with a word ' +
        'and no year in its title, a model code titled by the year its state adopted it, and crash recovery.',
    );
  } finally {
    await ws.stop().catch(() => {});
    try {
      store.db.close();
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
