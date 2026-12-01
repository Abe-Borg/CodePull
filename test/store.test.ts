import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  RUN_FACTS_PREFIX,
  Store,
  exactKey,
  migrationScripts,
  now,
  type StoredResult,
} from '../src/db/store';
import { type SectionTree } from '../src/document/tree';
import type { Plan, Target } from '../src/shared/bridge';
import {
  completedPullDetail,
  localDateStamp,
  reviewLabel,
  stoppedRequestNote,
} from '../src/shared/pull-status';
import {
  draft as draftSchema,
  mergeSettings,
  plan as planSchema,
  settingsPatch,
} from '../src/shared/validation';

const target: Target = {
  jurisdiction: 'california',
  codeId: 'sample-code',
  edition: '2025',
  section: '40.2',
  scope: 'section',
  textBasis: 'jurisdiction_adopted',
};
function workspace(t: TestContext) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codepull-store-'));
  const file = path.join(dir, 'workspace.sqlite');
  const migrations = path.resolve('src/db/migrations');
  let db = new Store(file, migrations);
  t.after(() => {
    db.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    db,
    file,
    reopen: () => {
      db.db.close();
      db = new Store(file, migrations);
      return db;
    },
  };
}
test('every database step has its own number, and two sharing one are refused before the data folder is touched', (t) => {
  const all = path.resolve('src/db/migrations');
  const numbers = migrationScripts(all).map((script) => parseInt(script));
  assert.equal(new Set(numbers).size, numbers.length, 'no two steps share a number');

  const dir = mkdtempSync(path.join(os.tmpdir(), 'codepull-steps-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const shared = path.join(dir, 'shared');
  mkdirSync(shared);
  for (const script of readdirSync(all)) cpSync(path.join(all, script), path.join(shared, script));
  const last = Math.max(...numbers);
  writeFileSync(
    path.join(shared, `${String(last).padStart(4, '0')}_from_another_branch.sql`),
    'SELECT 1;',
  );
  const file = path.join(dir, 'app.db');
  assert.throws(() => new Store(file, shared), /share the number/);
  assert.ok(!existsSync(file), 'the data folder is not opened, so no database and no backup');
});
test('a data folder from before the trash, the chosen settings and the month’s spending takes all three', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codepull-upgrade-'));
  const file = path.join(dir, 'app.db');
  const all = path.resolve('src/db/migrations');
  const before = path.join(dir, 'before');
  mkdirSync(before);
  for (const script of readdirSync(all))
    if (parseInt(script) < 10) cpSync(path.join(all, script), path.join(before, script));
  new Store(file, before).db.close();
  const db = new Store(file, all);
  t.after(() => {
    db.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  assert.equal(db.one('SELECT MAX(version) v FROM schema_migrations')?.v, 12);
  assert.ok(db.all('PRAGMA table_info(pulls)').some((c) => c.name === 'removed_at'));
  assert.ok(db.one("SELECT name FROM sqlite_master WHERE name='claude_months'"));
  assert.equal(db.settings().visualFallback, true);
});
test('the model list is whatever the key offers, and no model is written as the user’s pick', (t) => {
  const setup = workspace(t);
  const offered = ['model-b', 'model-a', 'model-c'].map((id) => ({
    id,
    name: id,
    maxOutputTokens: 64000,
  }));
  setup.db.setModels(offered);
  assert.deepEqual(
    setup.db.models().map((m) => m.id),
    ['model-b', 'model-a', 'model-c'],
  );
  // Automatic is an empty pick. Saving the list does not turn it into a model.
  assert.equal(setup.db.settings().model, '');
  assert.equal(setup.db.settings().plannerModel, '');
  // A pick by hand the key still offers is kept; one it no longer offers goes back to automatic.
  setup.db.set('preferences', { ...setup.db.settings(), model: 'model-a', plannerModel: 'model-c' });
  setup.db.setModels(offered.slice(0, 2));
  assert.equal(setup.db.settings().model, 'model-a');
  assert.equal(setup.db.settings().plannerModel, '');
  const db = setup.reopen();
  assert.equal(db.models().length, 2);
  db.setModels([]);
  assert.equal(db.settings().model, '');
});
test('an install that already exists moves to the values CodePull now chooses, once', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codepull-chosen-'));
  const file = path.join(dir, 'workspace.sqlite');
  const all = path.resolve('src/db/migrations');
  const before = path.join(dir, 'before');
  mkdirSync(before);
  for (const script of readdirSync(all))
    if (parseInt(script) < 11) cpSync(path.join(all, script), path.join(before, script));
  const opened: Store[] = [];
  const open = (migrations: string) => {
    const store = new Store(file, migrations);
    opened.push(store);
    return store;
  };
  t.after(() => {
    for (const store of opened)
      try {
        store.db.close();
      } catch {
        // Closed by the test already.
      }
    rmSync(dir, { recursive: true, force: true });
  });
  // What the previous version stored: every value, the earlier defaults among them.
  const earlier = {
    model: 'model-the-app-picked',
    plannerModel: 'model-the-app-picked-for-plans',
    stalenessDays: 30,
    autoRefreshStale: true,
    keepVersions: 3,
    textSharing: 'excerpts',
    visualFallback: false,
    pacing: { minDelaySec: 20, jitterSec: 8, maxPerHour: 40, maxPerDay: 250 },
    budgets: { requestIterations: 14, planIterations: 24, maxPlanItems: 30 },
    showBrowser: true,
    includeAdoptionTable: false,
  };
  const old = open(before);
  old.set('preferences', earlier);
  old.db.close();

  const db = open(all);
  const s = db.settings();
  // Both models are automatic: the app cannot tell its own pick from the user's.
  assert.equal(s.model, '');
  assert.equal(s.plannerModel, '');
  // The earlier defaults give way to the new ones.
  assert.deepEqual(s.budgets, { requestIterations: 40, planIterations: 60, maxPlanItems: 60 });
  assert.equal(s.visualFallback, true);
  assert.equal(s.spendLimitUsd, 200);
  // Everything the user chose is as it was. Pacing is never touched.
  assert.equal(s.stalenessDays, 30);
  assert.equal(s.autoRefreshStale, true);
  assert.equal(s.textSharing, 'excerpts');
  assert.equal(s.showBrowser, true);
  assert.equal(s.pacing.minDelaySec, 20);

  // Only once: what the user sets afterwards stays through every later start.
  db.set('preferences', {
    ...s,
    model: 'model-by-hand',
    visualFallback: false,
    budgets: { requestIterations: 14, planIterations: 24, maxPlanItems: 30 },
  });
  db.db.close();
  const again = open(all).settings();
  assert.equal(again.model, 'model-by-hand');
  assert.equal(again.visualFallback, false);
  assert.deepEqual(again.budgets, { requestIterations: 14, planIterations: 24, maxPlanItems: 30 });
});
test('step limits the user changed by hand survive the move to the new defaults', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codepull-chosen-'));
  const file = path.join(dir, 'workspace.sqlite');
  const all = path.resolve('src/db/migrations');
  const before = path.join(dir, 'before');
  mkdirSync(before);
  for (const script of readdirSync(all))
    if (parseInt(script) < 11) cpSync(path.join(all, script), path.join(before, script));
  const old = new Store(file, before);
  old.set('preferences', {
    visualFallback: true,
    budgets: { requestIterations: 9, planIterations: 24, maxPlanItems: 12 },
  });
  old.db.close();
  const db = new Store(file, all);
  t.after(() => {
    db.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  assert.deepEqual(db.settings().budgets, {
    requestIterations: 9,
    planIterations: 60,
    maxPlanItems: 12,
  });
  assert.equal(db.settings().visualFallback, true);
});
test('rule_R15_pacing_enforced_below_agent: saved settings are clamped to the hard limits', (t) => {
  const { db } = workspace(t);
  assert.ok(!('acceptedTerms' in db.settings()), 'there is no notice to accept');
  assert.equal(db.settings().textSharing, 'outline');
  // The owner's decision, 1 December 2026: looking at the page is on unless the user turns it
  // off. What Claude may see as text stays at outlines.
  assert.equal(db.settings().visualFallback, true);
  assert.equal(db.settings().spendLimitUsd, 200, 'a spending limit is set from the start');
  assert.equal(db.settings().model, '', 'the model is chosen for the user');
  assert.deepEqual(db.settings().pacing, {
    minDelaySec: 12,
    jitterSec: 8,
    maxPerHour: 40,
    maxPerDay: 250,
    intraChapterDelayMs: 1500,
    activeWorkers: 2,
  });
  // A hand-edited database cannot push pacing or budgets past their limits.
  db.set('preferences', {
    pacing: {
      minDelaySec: 0,
      maxPerHour: 9999,
      maxPerDay: 99999,
      intraChapterDelayMs: 1,
      activeWorkers: 50,
    },
    budgets: { maxPlanItems: 500, requestIterations: 1000 },
    visualFallback: 'no',
    spendLimitUsd: -50,
    stalenessDays: 30,
  });
  const s = db.settings();
  assert.deepEqual(
    [
      s.pacing.minDelaySec,
      s.pacing.maxPerHour,
      s.pacing.maxPerDay,
      s.pacing.intraChapterDelayMs,
      s.pacing.activeWorkers,
    ],
    [6, 120, 600, 500, 4],
  );
  assert.equal(s.budgets.maxPlanItems, 60);
  assert.equal(s.budgets.requestIterations, 200);
  assert.equal(
    s.visualFallback,
    true,
    'a stored value of the wrong kind is not read: the default stands',
  );
  assert.equal(s.spendLimitUsd, 200, 'a limit that is not an amount is not read either');
  assert.equal(s.stalenessDays, 30);
  // Settings from the version with an access-mode switch are read without it.
  db.set('preferences', {
    automationMode: 'assistive',
    automationAcknowledged: false,
    stalenessDays: 9,
  });
  assert.equal(db.settings().stalenessDays, 9);
  assert.ok(!('automationMode' in db.settings()));
  assert.throws(() => settingsPatch.parse({ automationMode: 'automated' }));
  assert.throws(() => settingsPatch.parse({ pacing: { minDelaySec: 5 } }));
  assert.throws(() => settingsPatch.parse({ pacing: { maxPerHour: 121 } }));
  assert.throws(() => settingsPatch.parse({ budgets: { maxPlanItems: 61 } }));
  assert.deepEqual(mergeSettings(s, { pacing: { minDelaySec: 20 } }).pacing.minDelaySec, 20);
  assert.equal(mergeSettings(s, { pacing: { minDelaySec: 20 } }).pacing.maxPerHour, 120);
});
function draft(
  db: Store,
  accountId: string,
  overrides: Partial<Target> = {},
  forceRefresh = false,
): Plan {
  const plan: Plan = {
    id: randomUUID(),
    mode: 'quick',
    title: 'Example section',
    request: 'Pull requested section',
    status: 'draft',
    createdAt: now(),
    accountId,
    includeDocx: true,
    facts: [],
    questions: [],
    items: [
      {
        ...target,
        ...overrides,
        id: randomUUID(),
        reason: 'User request',
        included: true,
        forceRefresh,
      },
    ],
  };
  db.writeDraft(plan, true);
  return plan;
}
function result(accountId: string, body: string, edition: Target = target): StoredResult {
  const tree: SectionTree = {
    schemaVersion: 1,
    meta: {
      codeTitle: 'Example Code ' + edition.edition,
      headerLine: 'Example Code ' + edition.edition,
      jurisdiction: edition.jurisdiction,
      codeId: edition.codeId,
      edition: edition.edition,
      targetCanonical: edition.section,
      scope: { kind: 'section' },
      pulledAt: now(),
      extractorVersion: 'test',
      sourceUrl: 'https://up.codes/viewer/california/sample-code',
      heuristicsUsed: [],
    },
    blocks: [
      { id: 'b1', type: 'heading', marker: edition.section, depth: 0, text: 'Example', spans: [] },
      { id: 'b2', type: 'paragraph', variant: 'body', text: body, spans: [], depth: 0 },
    ],
  };
  return {
    id: randomUUID(),
    accountId,
    accountLabel: 'Engineering',
    target: edition,
    tree,
    rawLines: [edition.section + ' Example', body],
    report: { status: 'verified', warnings: [] },
    isSample: false,
    appVersion: 'test',
    artifacts: [],
  };
}
function jobFor(db: Store, p: Plan) {
  return db.jobs().find((j) => j.planId === p.id)!;
}

test('large requests and structured proposals survive review and approval', (t) => {
  const { db } = workspace(t);
  db.set('preferences', { maxItems: 1, maxOutputTokens: 2048 });
  const account = db.addAccount('QA');
  const p = draft(db, account);
  const req = draftSchema.parse({ ...p, request: 'project notes '.repeat(6000), forceRefresh: false });
  p.request = req.request;
  p.title = 'Project title '.repeat(20).trim();
  p.facts = Array.from({ length: 111 }, (_, i) => ({
    id: 'fact-' + i + '-' + 'x'.repeat(65),
    label: 'Label '.repeat(24),
    value: 'value '.repeat(120),
    quote: 'source '.repeat(120),
    confidence: 'stated',
  }));
  const factIds = p.facts.map((fact) => fact.id);
  p.items = Array.from({ length: 130 }, (_, i) => ({
    ...p.items[0]!,
    id: randomUUID(),
    section: '50.' + i,
    reason: 'Target rationale '.repeat(45).trim(),
    factIds,
  }));
  p.questions = Array.from({ length: 18 }, (_, i) => 'Question ' + i + ' ' + 'q'.repeat(700));
  db.tx(() => db.writeDraft(planSchema.parse(p)));
  const saved = db.plan(p.id);
  assert.equal(saved.request, p.request);
  assert.deepEqual(saved.questions, p.questions);
  assert.deepEqual(saved.facts, p.facts);
  assert.equal(saved.items.length, p.items.length);
  assert.equal(saved.items.at(-1)?.reason, p.items.at(-1)?.reason);
  assert.deepEqual(saved.items.at(-1)?.factIds, factIds);
  assert.throws(() => db.approve(saved), /open questions/);
  db.approve(planSchema.parse({ ...saved, questions: [] }));
  assert.equal(db.jobs().length, p.items.length);
});

test('library search applies every prefix term in a long query', (t) => {
  const { db } = workspace(t);
  const account = db.addAccount('QA');
  const terms = Array.from({ length: 2048 }, (_, i) => 'term' + i.toString().padStart(4, '0'));
  const selected = result(account, terms.join(' '));
  db.saveResult(selected);
  db.saveResult(result(account, terms.slice(0, -1).join(' '), { ...target, section: '40.3' }));
  // Historical reports without a stats object still use the same review summary.
  assert.deepEqual(db.pulls(terms.join(' ')), [db.summary(db.pullRow(selected.id))]);
  assert.deepEqual(db.pulls(terms.join(' ') + ' missing'), []);
});

test('live and reused jobs expose review and gap counts for the exact captured revision', (t) => {
  const { db } = workspace(t);
  const account = db.addAccount('QA');
  const original = draft(db, account);
  db.approve(original);
  const capture = result(account, 'Five missing labels');
  const report = { status: 'verified_with_warnings', warnings: [], stats: { gaps: 5 } };
  capture.report = report;
  db.saveResult(capture);
  db.finish(jobFor(db, original).id, 'complete', 'Captured and verified 2026-11-19', null, capture.id);
  const reused = draft(db, account);
  db.approve(reused);
  assert.deepEqual(db.pulls(), [db.summary(db.pullRow(capture.id))]);
  // A newer clean revision must never mask the gaps in an earlier export.
  db.saveResult(result(account, 'Corrected numbering'));
  for (const plan of [original, reused]) {
    const job = jobFor(db, plan);
    assert.equal(job.pull?.id, capture.id);
    assert.equal(reviewLabel(job.pull!), 'Needs review · 5 gaps');
    assert.equal(job.detail, completedPullDetail(job.pull!, plan === reused));
    assert.doesNotMatch(job.detail, /captured and verified/i);
  }
  assert.equal(db.summary(db.pullRow(capture.id)).gapCount, 5);
  db.run('UPDATE pulls SET needs_review=0, reviewed_at=? WHERE id=?', now(), capture.id);
  assert.match(jobFor(db, reused).detail, /Reviewed · 5 gaps/);
});

test('capture filenames use the local calendar date across the UTC rollover', () => {
  const originalZone = process.env.TZ;
  try {
    process.env.TZ = 'America/Los_Angeles';
    assert.equal(localDateStamp(new Date('2026-11-19T01:07:10.653Z')), '20261118');
    assert.equal(localDateStamp(new Date('2027-01-01T01:00:00Z')), '20261231');
  } finally {
    if (originalZone === undefined) delete process.env.TZ;
    else process.env.TZ = originalZone;
  }
});

test('inconclusive checks expose their reason without presenting stale sign-in or clearing a block', (t) => {
  const fs = workspace(t);
  const id = fs.db.addAccount('Session fixture');
  assert.equal(fs.db.account(id).status, 'needs_login');
  // A check that proves nothing does not turn an account that needs a sign-in into a usable one.
  fs.db.session(id, 'unknown', 'Open the account window.');
  assert.equal(fs.db.account(id).status, 'needs_login');
  // Signed in by hand, then Done on a page that proves nothing: the account may pull, unconfirmed.
  fs.db.setAccountStatus(id, 'ok');
  fs.db.session(id, 'unknown', 'Open the user menu and check again.');
  const db = fs.reopen();
  assert.equal(db.account(id).status, 'unconfirmed');
  assert.equal(db.account(id).sessionCheckReason, 'Open the user menu and check again.');
  assert.equal(db.account(id).confirmedAt, undefined);
  assert.ok(db.account(id).checkedAt);
  db.run("UPDATE accounts SET status='blocked' WHERE id=?", id);
  db.session(id, 'unknown', 'Access denied.');
  assert.equal(db.account(id).status, 'blocked');
  assert.equal(db.account(id).sessionCheckReason, 'Access denied.');
  // Reading a page never clears a stop, whatever the page shows. Only Resume does.
  db.session(id, 'signed_in', 'Signed in.');
  assert.equal(db.account(id).status, 'blocked');
  db.session(id, 'signed_out', 'Sign in to continue.');
  assert.equal(db.account(id).status, 'blocked');
  assert.equal(db.account(id).sessionCheckReason, undefined);
  db.setAccountStatus(id, 'ok');
  db.session(id, 'signed_out', 'Sign in to continue.');
  assert.equal(db.account(id).status, 'needs_login');
  assert.equal(db.account(id).confirmedAt, undefined);
});

test('a check that proves nothing never takes back a sign-in a page proved', (t) => {
  const fs = workspace(t);
  const id = fs.db.addAccount('Session fixture');
  fs.db.session(id, 'signed_in', 'A visible sign-out control is present.');
  const proved = fs.db.account(id).confirmedAt;
  assert.equal(fs.db.account(id).status, 'ok');
  assert.ok(proved);
  // Done, Check now or Resume on a code page, where the site's sign-out control is in a closed
  // menu: the read proves nothing either way, and the account stays signed in.
  fs.db.session(id, 'unknown', 'Sign-in could not be confirmed.');
  const db = fs.reopen();
  assert.equal(db.account(id).status, 'ok');
  assert.equal(db.account(id).confirmedAt, proved);
  assert.equal(db.account(id).sessionCheckReason, undefined);
  // A stop is not a sign-out: the proof is still there when the user resumes.
  db.setAccountStatus(id, 'blocked');
  db.session(id, 'unknown', 'Sign-in could not be confirmed.');
  assert.equal(db.account(id).status, 'blocked');
  db.setAccountStatus(id, 'ok');
  assert.equal(db.account(id).status, 'ok');
  assert.equal(db.account(id).confirmedAt, proved);
  // A pull that met a sign-in form ends the proof: after signing in again by hand, a read that
  // proves nothing leaves the account unconfirmed, never signed in on the strength of old proof.
  db.setAccountStatus(id, 'expired');
  db.session(id, 'unknown', 'Sign-in could not be confirmed.');
  db.setAccountStatus(id, 'ok');
  assert.equal(db.account(id).status, 'unconfirmed');
  assert.equal(db.account(id).confirmedAt, undefined);
  assert.equal(db.account(id).sessionCheckReason, 'Sign-in could not be confirmed.');
  // So does a page showing a sign-in form.
  db.session(id, 'signed_in', 'A visible sign-out control is present.');
  db.session(id, 'signed_out', 'The account window is showing a sign-in form.');
  db.session(id, 'unknown', 'Sign-in could not be confirmed.');
  assert.equal(db.account(id).status, 'needs_login');
  // And clearing the account's browser data, which deletes its cookies.
  db.setAccountStatus(id, 'ok');
  db.session(id, 'signed_in', 'A visible sign-out control is present.');
  db.setAccountStatus(id, 'needs_login');
  db.session(id, 'unknown', 'Browser data cleared. Sign in again.', { forget: true });
  db.setAccountStatus(id, 'ok');
  assert.equal(db.account(id).status, 'unconfirmed');
  assert.equal(db.account(id).confirmedAt, undefined);
});

test('rule_R10_no_account_rotation and rule_R11_blocked_not_retried across restart', (t) => {
  const fs = workspace(t),
    a = fs.db.addAccount('A'),
    b = fs.db.addAccount('B');
  const p = draft(fs.db, a);
  fs.db.approve(p);
  const j = jobFor(fs.db, p);
  fs.db.tx(() => fs.db.finish(j.id, 'blocked', 'Subscription needed.', 'paywall'));
  fs.db.defaultAccount(b);
  const db = fs.reopen(),
    blocked = jobFor(db, p);
  assert.equal(blocked.accountId, a);
  assert.equal(blocked.status, 'blocked');
  assert.equal(blocked.attempt, 0);
  assert.equal(db.jobs().filter((job) => job.accountId === b).length, 0);
  assert.throws(() => db.removeAccount(a), /pending/i);
});
test('crash recovery retains pinned retryable jobs and finalizes exhausted jobs and linked plans', (t) => {
  const fs = workspace(t),
    account = fs.db.addAccount('A');
  const first = draft(fs.db, account),
    last = draft(fs.db, account, { section: '40.3' });
  fs.db.approve(first);
  fs.db.approve(last);
  fs.db.run("UPDATE queue_jobs SET status='extracting',attempt=1 WHERE id=?", jobFor(fs.db, first).id);
  fs.db.run(
    "UPDATE queue_jobs SET status='checking',attempt=max_attempts WHERE id=?",
    jobFor(fs.db, last).id,
  );
  const db = fs.reopen();
  assert.equal(jobFor(db, first).status, 'queued');
  assert.equal(jobFor(db, first).accountId, account);
  assert.equal(jobFor(db, last).status, 'failed');
  assert.equal(db.one('SELECT result FROM pull_items WHERE id=?', last.items[0]!.id)!.result, 'failed');
  assert.equal(db.plan(last.id).status, 'complete');
});
test('rule_R12_jurisdiction_not_aliased and exact edition, scope, site, and unamended-basis lookup', (t) => {
  const { db } = workspace(t),
    account = db.addAccount('A'),
    r = result(account, 'Sample.');
  db.tx(() => db.saveResult(r));
  assert.equal(db.cache(target)!.id, r.id);
  for (const variant of [
    { ...target, jurisdiction: 'wyoming' },
    { ...target, edition: '2024' },
    { ...target, scope: 'article' as const },
  ]) {
    assert.notEqual(exactKey(variant), exactKey(target));
    assert.equal(db.find(variant), undefined);
  }
  assert.equal(db.find(target, 'reference'), undefined);
  assert.equal(db.cache({ ...target, textBasis: 'model_via_unamended_page' }), undefined);
  db.run("UPDATE pulls SET pulled_at='2001-01-01T00:00:00.000Z' WHERE id=?", r.id);
  db.set('preferences', { stalenessDays: 30, autoRefreshStale: true });
  assert.equal(db.cache(target), undefined);
  db.set('preferences', { stalenessDays: 30, autoRefreshStale: false });
  assert.equal(db.cache(target)!.id, r.id);
});
test('refresh preserves old version on failure and atomically promotes a verified revision with searchable text', (t) => {
  const { db } = workspace(t),
    account = db.addAccount('Engineering');
  const old = result(account, 'Original engineering wording.');
  db.tx(() => db.saveResult(old));
  const reuse = draft(db, account);
  db.approve(reuse);
  assert.equal(jobFor(db, reuse).fromCache, true);
  assert.equal(jobFor(db, reuse).pullId, old.id);
  const refresh = draft(db, account, {}, true);
  db.approve(refresh);
  assert.equal(jobFor(db, refresh).status, 'queued');
  const invalid = result(account, 'Unverified replacement.');
  invalid.report.status = 'failed';
  assert.throws(() => db.tx(() => db.saveResult(invalid)), /verified/);
  assert.equal(db.find(target)!.id, old.id);
  const updated = result(account, 'Revised vocabulary.');
  db.tx(() => {
    db.saveResult(updated);
    db.finish(jobFor(db, refresh).id, 'complete', 'Verified.', null, updated.id);
  });
  assert.equal(db.cache(target)!.id, updated.id);
  assert.equal(db.pullRow(old.id).superseded_by, updated.id);
  assert.equal(db.pullRow(old.id).status, 'superseded');
  assert.equal(db.summary(db.pullRow(updated.id)).changed, true);
  assert.deepEqual(
    db.pulls('rev voc').map((p) => p.id),
    [updated.id],
  );
  assert.equal(db.pulls('original').length, 0);
  assert.equal(jobFor(db, reuse).pullId, old.id);
});
test('plan approval rejects unresolved items, deduplicates pending work, keeps captures pinned, and propagates completion', (t) => {
  const { db } = workspace(t),
    a = db.addAccount('A'),
    b = db.addAccount('B');
  const first = draft(db, a);
  assert.equal(db.jobs().length, 0);
  assert.throws(() => db.approve({ ...first, questions: ['Which edition?'] }), /questions/);
  assert.equal(db.jobs().length, 0);
  db.approve(first);
  assert.throws(() => db.approve(first), /already been approved/);
  const same = draft(db, a);
  db.approve(same);
  const separate = draft(db, b);
  db.approve(separate);
  assert.equal(jobFor(db, same).id, jobFor(db, first).id);
  assert.notEqual(jobFor(db, separate).id, jobFor(db, first).id);
  const saved = result(a, 'Example source.');
  db.tx(() => {
    db.saveResult(saved);
    db.finish(jobFor(db, first).id, 'complete', 'Verified.', null, saved.id);
  });
  assert.equal(jobFor(db, same).pullId, saved.id);
  assert.equal(db.plan(same.id).status, 'complete');
  assert.equal(jobFor(db, separate).status, 'queued');
});
test('a pull asked for again while one is waiting finds the waiting job, and a listed pull names its account', (t) => {
  const { db } = workspace(t),
    a = db.addAccount('A'),
    b = db.addAccount('B');
  const saved = result(a, 'Example source.');
  db.tx(() => db.saveResult(saved));
  assert.equal(db.pulls().find((p) => p.id === saved.id)?.accountId, a);
  // Pull again from the library: a fresh pull with the account it was pulled with.
  const again = draft(db, a, {}, true);
  assert.equal(db.pendingJob(again.items[0]!, a), undefined, 'nothing waits before approval');
  db.approve(again);
  const waiting = db.pendingJob(again.items[0]!, a);
  assert.equal(waiting, jobFor(db, again).id);
  // The same section again, before the first has run: the same job, not a second one.
  assert.equal(db.pendingJob(draft(db, a, {}, true).items[0]!, a), waiting);
  // A pull that may reuse the library, or one with another account, is other work.
  assert.equal(db.pendingJob(draft(db, a).items[0]!, a), undefined);
  assert.equal(db.pendingJob(draft(db, b, {}, true).items[0]!, b), undefined);
  // Once the job ends, nothing waits any more.
  db.tx(() => db.finish(waiting!, 'cancelled', 'Cancelled by user.'));
  assert.equal(db.pendingJob(again.items[0]!, a), undefined);
});
test("a deferred job's wait is judged on the queue's clock, not the computer's", (t) => {
  const fs = workspace(t),
    account = fs.db.addAccount('A');
  const p = draft(fs.db, account);
  fs.db.approve(p);
  const job = jobFor(fs.db, p);
  // A queue running on a clock behind the computer's, as the app checks do on a virtual clock.
  const queueNow = '2020-01-01T10:00:00.000Z';
  const until = '2020-01-01T10:30:00.000Z';
  fs.db.requeue(job.id, 'Waiting for the page-load limit to allow another page.', until);
  assert.equal(fs.db.jobs(queueNow).find((j) => j.id === job.id)?.notBefore, until);
  assert.deepEqual(fs.db.queuedJobs(account, queueNow), [], 'not runnable before its time');
  assert.equal(
    fs.db.jobs().find((j) => j.id === job.id)?.notBefore,
    undefined,
    'by the computer’s clock the wait is long over',
  );
});

function storedRun(
  db: Store,
  request: string,
  status: 'complete' | 'running' | 'awaiting_user' = 'complete',
) {
  const at = now();
  const run = {
    id: randomUUID(),
    kind: 'request' as const,
    status,
    request,
    model: 'model-a',
    messages: [{ role: 'user', content: request }],
    log: [{ at, text: 'Looked up the code.' }],
    summary: 'Done.',
    result: { pullIds: [], jobIds: [] },
    options: { includeDocx: false, forceRefresh: false },
    usage: {
      iterations: 3,
      input: 1200,
      output: 300,
      cacheRead: 5000,
      cacheWrite: 800,
      estCostUsd: 0.25,
    },
    promptHash: 'h',
    createdAt: at,
    updatedAt: at,
  };
  db.runs.create(run);
  return run.id;
}

test('the home lists drop an entry or all of them, and nothing else changes', (t) => {
  const { db } = workspace(t),
    account = db.addAccount('A');
  const one = result(account, 'First.');
  const two = result(account, 'Second.', { ...target, section: '40.3' });
  db.tx(() => {
    db.saveResult(one);
    db.saveResult(two);
  });
  db.dismiss('pulls', one.id);
  assert.deepEqual(
    db
      .pulls()
      .map((p) => [p.id, p.dismissed])
      .sort(),
    [
      [one.id, true],
      [two.id, false],
    ].sort(),
  );
  db.dismiss('pulls');
  assert.ok(db.pulls().every((p) => p.dismissed));
  assert.equal(db.pulls().length, 2, 'every pull stays in the library');

  const done = storedRun(db, 'fire pump power');
  const working = storedRun(db, 'still going', 'running');
  assert.throws(() => db.dismiss('requests', working), /still working/);
  db.dismiss('requests');
  assert.deepEqual([...db.dismissedRuns()], [done], 'a request still working stays listed');
  assert.equal(db.runs.list(10).length, 2, 'a dismissed request keeps its record');
});

test('deleting all content keeps accounts, settings, the catalog and the month’s usage', (t) => {
  const { db, reopen } = workspace(t),
    account = db.addAccount('Engineering');
  db.set('preferences', mergeSettings(db.settings(), { stalenessDays: 30 }));
  db.catalogSet('upcodes', 'codes', 'california', [{ codeId: 'sample-code' }]);
  const p = draft(db, account);
  db.approve(p);
  const saved = result(account, 'Example source.');
  db.tx(() => {
    db.saveResult(saved);
    db.finish(jobFor(db, p).id, 'complete', 'Verified.', null, saved.id);
  });
  db.saveResult(result(account, 'Revised.'));
  const runId = storedRun(db, 'project notes that mention the client');
  db.run("INSERT INTO logs(ts,level,component,event) VALUES(?, 'info', 'queue', 'job.done')", now());
  // The facts a plan run gathered from the user's notes are kept under one settings key per run.
  db.set(RUN_FACTS_PREFIX + runId, { rows: [{ id: 'f1', value: 'Four storeys, as the notes say' }] });
  db.set(RUN_FACTS_PREFIX + randomUUID(), { rows: [] });
  // A key that only looks alike is a setting, and stays.
  db.set('run_factsheet', { keep: true });
  const usageBefore = db.one('SELECT SUM(est_cost_usd) c, SUM(output_tokens) o FROM agent_runs');

  assert.deepEqual(db.clearContent(), [], 'nothing was left behind');
  assert.equal(
    Number(db.one("SELECT count(*) n FROM settings WHERE key LIKE 'run!_facts:%' ESCAPE '!'")?.n),
    0,
    'the facts of every plan run are deleted with the content',
  );
  assert.deepEqual(db.get('run_factsheet', null), { keep: true });
  const count = (table: string) => Number(db.one(`SELECT count(*) n FROM ${table}`)?.n);
  for (const table of [
    'pulls',
    'pulls_fts',
    'artifacts',
    'plans',
    'pull_items',
    'queue_jobs',
    'job_items',
    'bundles',
    'reissues',
    'logs',
  ])
    assert.equal(count(table), 0, table + ' is emptied');
  assert.deepEqual(db.pulls(), []);
  assert.deepEqual(db.plans(), []);
  assert.deepEqual(db.jobs(), []);
  assert.deepEqual(db.runs.list(10), [], 'no request is listed');
  // The request's words and transcript are gone; its tokens and cost are kept for the totals.
  const row = db.one('SELECT * FROM agent_runs WHERE id=?', runId)!;
  assert.equal(row.request_text, null);
  assert.equal(row.messages_json, '[]');
  assert.equal(row.log_json, '[]');
  assert.equal(row.summary, null);
  assert.deepEqual(
    db.one('SELECT SUM(est_cost_usd) c, SUM(output_tokens) o FROM agent_runs'),
    usageBefore,
  );

  const after = reopen();
  assert.deepEqual(
    after.accounts().map((a) => a.label),
    ['Engineering'],
  );
  assert.equal(after.settings().stalenessDays, 30, 'settings stay');
  assert.ok(after.catalogGet('upcodes', 'codes', 'california'), 'the code lists read stay');
});

test('deleting all content removes the copies of the database made before an update, and the text from the file', (t) => {
  const { db, file } = workspace(t),
    account = db.addAccount('Engineering');
  const words = 'Quillwort manifold clearance wording ' + randomUUID();
  db.tx(() => db.saveResult(result(account, words)));
  // What an update leaves beside the database: every pull's text as of that update.
  for (const n of [3, 8]) writeFileSync(file + '.bak-' + n, 'earlier database holding ' + words);
  const other = path.join(path.dirname(file), 'notes.bak-1');
  writeFileSync(other, 'not a copy of the database');
  const holds = () =>
    readdirSync(path.dirname(file))
      .filter((name) => name.startsWith(path.basename(file)))
      .filter((name) => readFileSync(path.join(path.dirname(file), name)).includes(words));
  assert.notDeepEqual(holds(), [], 'before: the database and its copies hold the text');

  assert.deepEqual(db.clearContent(), []);
  assert.equal(existsSync(file + '.bak-3'), false);
  assert.equal(existsSync(file + '.bak-8'), false);
  assert.equal(existsSync(other), true, "only the database's own copies go");
  // Deleted rows would stay readable in the file's free pages and its write-ahead log.
  assert.deepEqual(holds(), [], 'no file of the database holds the deleted text');
  assert.deepEqual(
    db.accounts().map((a) => a.label),
    ['Engineering'],
    'the database still works',
  );
});

test('a copy of the database that cannot be removed is reported, and never stops the deletion', (t) => {
  const { db, file } = workspace(t),
    account = db.addAccount('Engineering');
  db.tx(() => db.saveResult(result(account, 'Example source.')));
  writeFileSync(file + '.bak-3', 'earlier database');
  writeFileSync(file + '.bak-8', 'earlier database');
  // Another program has one of the two open.
  const held = (target: string) => {
    if (target.endsWith('.bak-3')) throw Object.assign(Error('resource busy'), { code: 'EBUSY' });
    rmSync(target);
  };
  assert.deepEqual(db.removeBackups(held), [path.basename(file) + '.bak-3']);
  assert.equal(existsSync(file + '.bak-8'), false, 'the other one went');
  const removeBackups = db.removeBackups.bind(db);
  t.mock.method(db, 'removeBackups', () => removeBackups(held));
  assert.deepEqual(db.clearContent(), [path.basename(file) + '.bak-3'], 'named, not thrown');
  assert.deepEqual(db.pulls(), [], 'the rows are gone all the same');
});

test('deleting the current pull makes the earlier revision of the same section current again', (t) => {
  const { db } = workspace(t),
    account = db.addAccount('Engineering');
  const first = result(account, 'First wording.');
  const second = result(account, 'Second wording.');
  const third = result(account, 'Third wording.');
  const elsewhere = result(account, 'Another section.', { ...target, section: '40.3' });
  for (const pull of [first, second, third, elsewhere]) db.tx(() => db.saveResult(pull));
  assert.equal(db.find(target)!.id, third.id);

  // The revision it replaced is current again: the library and reuse fall back to it.
  assert.equal(db.deletePull(third.id), second.id);
  assert.equal(db.find(target)!.id, second.id);
  assert.equal(db.cache(target)!.id, second.id);
  assert.equal(db.pullRow(second.id).superseded_by, null);
  assert.deepEqual(
    db
      .pulls()
      .map((p) => p.id)
      .sort(),
    [second.id, elsewhere.id].sort(),
  );
  assert.deepEqual(
    db.pulls('second').map((p) => p.id),
    [second.id],
    'and it is found by its text again',
  );
  assert.throws(() => db.pullRow(third.id), /not found/i);

  // Removing an earlier revision changes nothing else.
  assert.equal(db.deletePull(first.id), undefined);
  assert.equal(db.find(target)!.id, second.id);
  // With no earlier revision left, the section leaves the library.
  assert.equal(db.deletePull(second.id), undefined);
  assert.equal(db.find(target), undefined);
  assert.equal(
    db.find({ ...target, section: '40.3' })!.id,
    elsewhere.id,
    'another section is untouched',
  );
});

test('retry and capture by hand of a failed job say so when the same pull is already in the queue', (t) => {
  const { db } = workspace(t),
    account = db.addAccount('Engineering');
  const first = draft(db, account);
  db.approve(first);
  const failed = jobFor(db, first);
  db.tx(() => db.finish(failed.id, 'failed', 'Unexpected problem.'));
  // A failed job is closed, so asking again queues the pull as a new job.
  const again = draft(db, account);
  db.approve(again);
  assert.notEqual(jobFor(db, again).id, failed.id);

  // A sentence a person can act on, never the database's "UNIQUE constraint failed".
  const sentence = {
    message:
      'This pull is already in the queue as another job, which is waiting. Use that job, or cancel it and try this one again.',
  };
  assert.throws(() => db.retryJob(failed.id), sentence);
  // Capture by hand starts by moving the job to "extracting".
  assert.throws(
    () => db.moveJob(failed.id, 'failed', 'extracting', 'Reading the selected source.', true),
    sentence,
  );
  assert.equal(jobFor(db, first).status, 'failed', 'the failed job is left as it was');
  assert.equal(jobFor(db, first).attempt, 0);

  // Once the other job is out of the way, both work.
  db.tx(() => db.finish(jobFor(db, again).id, 'cancelled', 'Cancelled by user.'));
  db.retryJob(failed.id);
  assert.equal(jobFor(db, first).status, 'queued');
  db.tx(() => db.finish(failed.id, 'failed', 'Unexpected problem.'));
  assert.equal(
    db.moveJob(failed.id, 'failed', 'extracting', 'Reading the selected source.', true),
    true,
  );
});

test('an exact request that joins a stopped job says so instead of "Queued"', (t) => {
  const { db } = workspace(t),
    account = db.addAccount('Engineering');
  const first = draft(db, account, { section: '5', scope: 'chapter' });
  db.approve(first);
  const detail =
    'Document verification failed (V2). The documents did not match the source. Retry, or compare the source by hand.';
  db.tx(() => db.finish(jobFor(db, first).id, 'blocked', detail, 'verification_failed'));

  // Asking for the same chapter again does not queue it: the queue holds one open job for a pull.
  const again = draft(db, account, { section: '5', scope: 'chapter' });
  db.approve(again);
  const job = jobFor(db, again);
  assert.equal(job.id, jobFor(db, first).id);
  assert.equal(job.status, 'blocked');
  assert.equal(db.queuedJobs(account).length, 0, 'nothing will run');

  const note = stoppedRequestNote(job.target, job);
  assert.match(
    note.lines[0]!,
    /^Not queued again: an earlier pull of Chapter 5 is in the queue and stopped/,
  );
  assert.match(note.lines[0]!, /the documents did not match the source/);
  assert.equal(note.lines[1], detail, "the stopped job's own detail follows");
  assert.equal(
    note.summary,
    'Chapter 5 is not running: its pull stopped earlier (the documents did not match the source). Retry it in the queue.',
  );
  assert.doesNotMatch(note.lines.join(' ') + note.summary, /is in the pull queue|^Queued/);
  // A stop on the account is dealt with there first.
  assert.match(
    stoppedRequestNote(target, { blockedReason: 'session_expired', detail: '' }).summary,
    /^§ 40\.2 is not running: its pull stopped earlier \(the account was signed out\)\. Deal with the account in Accounts, then retry it in the queue\.$/,
  );
});

test('the screens are given every request still working or waiting for an answer, and the newest twelve', (t) => {
  const { db } = workspace(t);
  const at = (minute: number) => new Date(Date.UTC(2026, 10, 30, 12, minute)).toISOString();
  const make = (minute: number, status: 'complete' | 'awaiting_user' | 'running', request: string) => {
    const id = storedRun(db, request, status);
    db.run('UPDATE agent_runs SET created_at=?,updated_at=? WHERE id=?', at(minute), at(minute), id);
    return id;
  };
  // Two old requests the user has not finished with, then the queue's own runs pile up after them.
  const question = make(0, 'awaiting_user', 'a plan waiting for an answer');
  const working = make(1, 'running', 'a request still working');
  const old = make(2, 'complete', 'an old finished request');
  const newer = Array.from({ length: 14 }, (_, i) => make(10 + i, 'complete', 'search ' + i));

  assert.equal(
    db.runs.list(12).some((r) => r.id === question),
    false,
    'the newest twelve alone miss it',
  );
  const shown = db.shownRuns(12).map((r) => r.id);
  assert.deepEqual(
    shown,
    [...newer.slice(2).reverse(), working, question],
    'newest first, open ones kept',
  );
  assert.equal(shown.includes(old), false, 'an old finished request is not kept');
  assert.equal(new Set(shown).size, shown.length, 'no request twice');
  // A request the screens cannot show (recorded without its words by an early version) stays out.
  db.run('UPDATE agent_runs SET request_text=NULL WHERE id=?', working);
  assert.equal(
    db.shownRuns(12).some((r) => r.id === working),
    false,
  );
});
