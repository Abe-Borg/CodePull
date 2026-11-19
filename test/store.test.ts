import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, exactKey, now, type StoredResult } from '../src/db/store';
import { type SectionTree } from '../src/document/tree';
import type { Plan, Target } from '../src/shared/bridge';
import { completedPullDetail, localDateStamp, reviewLabel } from '../src/shared/pull-status';
import { draft as draftSchema, plan as planSchema } from '../src/shared/validation';
import Anthropic from '@anthropic-ai/sdk';
import { outputCapacity } from '../src/agent/model-capacity';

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
    reopen: () => {
      db.db.close();
      db = new Store(file, migrations);
      return db;
    },
  };
}
test('opening a legacy workspace removes retired models and preserves supported choices and other preferences', (t) => {
  const setup = workspace(t);
  const old = 'claude-sonnet-4-6';
  const opus = 'claude-opus-5-5';
  const sonnet = 'claude-sonnet-5-5';
  setup.db.set(
    'models',
    [old, opus, sonnet, opus].map((id) => ({ id, name: id })),
  );
  setup.db.set('preferences', {
    model: old,
    plannerModel: opus,
    maxItems: 17,
    maxOutputTokens: 2048,
    stalenessDays: 12,
  });
  const store = setup.reopen();
  assert.deepEqual(store.get('models', []), [
    { id: sonnet, name: 'Claude Sonnet 5.5' },
    { id: opus, name: 'Claude Opus 5.5' },
  ]);
  assert.equal(store.settings().model, sonnet);
  assert.equal(store.settings().plannerModel, opus);
  assert.equal(store.settings().stalenessDays, 12);
  assert.equal('maxItems' in store.settings(), false);
  assert.equal('maxOutputTokens' in store.settings(), false);
  store.set('models', [{ id: old }]);
  const empty = setup.reopen();
  assert.deepEqual(empty.get('models', []), []);
  assert.equal(empty.settings().model, '');
  assert.equal(empty.settings().plannerModel, '');
});
test('legacy model catalogs acquire the provider output maximum once and preserve it on reopen', async (t) => {
  const setup = workspace(t);
  setup.db.setModels([{ id: 'claude-opus-5-5' }, { id: 'claude-sonnet-5-5' }]);
  const [sonnet, opus] = setup.db.models();
  let provided: number | null = null;
  let requests = 0;
  const client = new Anthropic({
    apiKey: 'fixture-key',
    fetch: async (input) => {
      requests++;
      assert.equal(new URL(String(input)).pathname, '/v1/models/' + opus!.id);
      return Response.json({ id: opus!.id, max_tokens: provided });
    },
  });
  await assert.rejects(outputCapacity(client, setup.db, opus!), /did not report an output maximum/);
  assert.equal(setup.db.models()[1]?.maxOutputTokens, undefined);
  provided = 131072;
  assert.equal(await outputCapacity(client, setup.db, opus!), provided);
  assert.equal(setup.db.settings().model, sonnet!.id);
  const reopened = setup.reopen();
  assert.equal(await outputCapacity(client, reopened, reopened.models()[1]!), provided);
  assert.equal(requests, 2);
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

test('large requests and structured proposals survive review and approval with legacy settings', (t) => {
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
  fs.db.session(id, 'unknown', 'Open the account window.');
  assert.equal(fs.db.account(id).status, 'unconfirmed');
  fs.db.session(id, 'signed_in', 'Signed in.');
  assert.equal(fs.db.account(id).status, 'ok');
  fs.db.session(id, 'unknown', 'Open the user menu and check again.');
  const db = fs.reopen();
  assert.equal(db.account(id).status, 'unconfirmed');
  assert.equal(db.account(id).sessionCheckReason, 'Open the user menu and check again.');
  assert.ok(db.account(id).checkedAt);
  db.run("UPDATE accounts SET status='blocked' WHERE id=?", id);
  db.session(id, 'unknown', 'Access denied.');
  assert.equal(db.account(id).status, 'blocked');
  assert.equal(db.account(id).sessionCheckReason, 'Access denied.');
  db.session(id, 'signed_out', 'Sign in to continue.');
  assert.equal(db.account(id).status, 'needs_login');
  assert.equal(db.account(id).sessionCheckReason, undefined);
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
