// What Claude costs while the queue works: what was spent, what the pulls still to run will likely
// cost, what is left under the month's spending limit, and the figures the store gives the screens
// for each job, plan, the history and the month.
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RunRecord } from '../src/agent/services';
import { Store, now } from '../src/db/store';
import type { ClaudeOutlook, Job, ModelPrice, Plan, Target } from '../src/shared/bridge';
import {
  averagePerPull,
  claudeWorking,
  HISTORY_MIN,
  leftUnderLimit,
  likelyFor,
  priceOf,
  queueOutlook,
  spendState,
  spendStopMessage,
  spentOn,
  stillToRun,
} from '../src/shared/claude-cost';

const price: ModelPrice = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 };
const outlook = (patch: Partial<ClaudeOutlook> = {}): ClaudeOutlook => ({
  model: 'model-a',
  plannerModel: 'model-a',
  automatic: { model: 'model-a', plannerModel: 'model-a' },
  prices: { 'model-a': price },
  available: true,
  spend: spendState(0, 200),
  history: { pulls: 0, helped: 0, estCostUsd: 0 },
  ...patch,
});
const close = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);

test('the month’s spending limit is reached at the limit, and what is left under it is never negative', () => {
  assert.deepEqual(spendState(49.5, 200), { monthUsd: 49.5, limitUsd: 200, reached: false });
  close(leftUnderLimit(outlook({ spend: spendState(49.5, 200) }))!, 150.5);
  // At the limit and past it: reached, and nothing is left. One call may carry it past.
  for (const spent of [200, 200.01, 5_000]) {
    const spend = spendState(spent, 200);
    assert.equal(spend.reached, true, String(spent));
    assert.equal(leftUnderLimit(outlook({ spend })), 0);
  }
  assert.equal(spendState(199.999, 200).reached, false);
  // 0 is no limit: never reached, and there is no "left" to show.
  const none = spendState(12_345, 0);
  assert.equal(none.reached, false);
  assert.equal(leftUnderLimit(outlook({ spend: none })), undefined);
  // Figures that are not amounts count as nothing spent and no limit.
  assert.deepEqual(spendState(Number.NaN, Number.POSITIVE_INFINITY), {
    monthUsd: 0,
    limitUsd: 0,
    reached: false,
  });
  assert.deepEqual(spendState(-3, -1), { monthUsd: 0, limitUsd: 0, reached: false });
  // The same words wherever the stop is shown, with what to do about it.
  const message = spendStopMessage({ limitUsd: 2500 });
  assert.match(
    message,
    /^Claude is stopped: this month's estimated cost reached your limit of \$2,500\./,
  );
  assert.match(message, /Raise the limit in Settings to go on, or wait for next month\.$/);
});

test('a model the price list does not know costs an unknown amount, not nothing', () => {
  assert.deepEqual(priceOf(outlook()), price);
  assert.equal(priceOf(outlook({ prices: {} })), undefined);
  assert.equal(priceOf(outlook(), 'model-b'), undefined);
  // A name that is not a model ID is not looked up on the object's prototype.
  assert.equal(priceOf(outlook(), 'constructor'), undefined);
  const enough = outlook({ history: { pulls: 40, helped: 2, estCostUsd: 0.8 } });
  assert.equal(likelyFor(25, { ...enough, prices: {} }), undefined);
});

test('the likely cost waits for enough history', () => {
  const few = outlook({ history: { pulls: HISTORY_MIN - 1, helped: 3, estCostUsd: 9 } });
  assert.equal(averagePerPull(few), undefined);
  assert.equal(likelyFor(10, few), undefined);

  const enough = outlook({ history: { pulls: 40, helped: 2, estCostUsd: 0.8 } });
  close(averagePerPull(enough)!, 0.02);
  close(likelyFor(25, enough)!, 25 * 0.02);
  assert.equal(likelyFor(0, enough), 0);
  assert.equal(likelyFor(-4, enough), 0);
});

const target: Target = {
  jurisdiction: 'california',
  codeId: 'sample-code',
  edition: '2025',
  section: '40.2',
  scope: 'section',
  textBasis: 'jurisdiction_adopted',
};
const job = (status: Job['status'], claude?: Job['claude']): Job => ({
  id: randomUUID(),
  planId: 'p',
  itemId: randomUUID(),
  accountId: 'a',
  status,
  target,
  reason: 'Requested section',
  detail: '',
  fromCache: false,
  attempt: 0,
  updatedAt: now(),
  ...(claude && { claude }),
});

test('the queue adds up what was spent and projects only the pulls still to run', () => {
  const live = { estCostUsd: 0.04, tokens: 9_000, unpricedTokens: 0, running: true };
  const jobs = [
    job('queued'),
    job('searching', live),
    job('complete', { estCostUsd: 0.1, tokens: 20_000, unpricedTokens: 0, running: false }),
    job('blocked', { estCostUsd: 0.2, tokens: 30_000, unpricedTokens: 0, running: false }),
    job('failed'),
    // A run recorded as working on a job that is no longer running is not Claude working now.
    job('cancelled', { estCostUsd: 0, tokens: 100, unpricedTokens: 100, running: true }),
  ];
  assert.deepEqual(
    jobs.map(stillToRun),
    [true, true, false, false, false, false],
    'a stopped pull runs again only when the user retries it',
  );
  const q = queueOutlook(jobs, outlook());
  close(q.spent.estCostUsd, 0.34);
  assert.equal(q.spent.tokens, 59_100);
  assert.equal(q.spent.unpricedTokens, 100);
  assert.equal(q.spent.running, true);
  assert.equal(q.remaining, 2);
  assert.equal(q.likelyUsd, undefined, 'too few finished pulls to project from');
  assert.ok(!('ceilingUsd' in q), 'no pull has a ceiling of its own: the month’s limit bounds it');
  // With history, the two pulls still to run are projected at its rate.
  const known = outlook({ history: { pulls: 40, helped: 2, estCostUsd: 0.8 } });
  close(queueOutlook(jobs, known).likelyUsd!, 2 * 0.02);
  assert.deepEqual(
    q.working.map((j) => j.status),
    ['searching'],
  );
  assert.equal(claudeWorking(jobs[5]!), false);

  // Two plans that ask for the same section share one job, listed once for each plan. It is
  // counted once: its cost, its place among the pulls still to run, and Claude working on it.
  const shared = [
    ...jobs,
    ...jobs.slice(0, 3).map((j) => ({ ...j, planId: 'p2', itemId: randomUUID() })),
  ];
  const again = queueOutlook(shared, outlook());
  assert.deepEqual(again.spent, q.spent);
  assert.equal(again.remaining, 2);
  assert.equal(again.working.length, 1);
  assert.deepEqual(spentOn(shared), q.spent);
});

function workspace(t: TestContext, migrations = path.resolve('src/db/migrations')) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codepull-cost-'));
  const file = path.join(dir, 'app.db');
  const opened: Store[] = [];
  const open = (from = migrations) => {
    const store = new Store(file, from);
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
  return { dir, open };
}
function approved(db: Store, accountId: string, section: string): { plan: Plan; job: Job } {
  const plan: Plan = {
    id: randomUUID(),
    mode: 'quick',
    title: '§ ' + section,
    request: 'Pull ' + section,
    status: 'draft',
    createdAt: now(),
    accountId,
    includeDocx: false,
    facts: [],
    questions: [],
    items: [
      {
        ...target,
        section,
        id: randomUUID(),
        reason: 'User request',
        included: true,
        forceRefresh: false,
      },
    ],
  };
  db.writeDraft(plan, true);
  db.approve(plan);
  return { plan, job: db.jobs().find((j) => j.planId === plan.id)! };
}
function claudeRun(db: Store, patch: Partial<RunRecord>): RunRecord {
  const at = now();
  const run: RunRecord = {
    id: randomUUID(),
    kind: 'fallback_nav',
    status: 'complete',
    request: 'Find § 40.2',
    model: 'model-a',
    messages: [],
    log: [],
    result: { pullIds: [], jobIds: [] },
    options: { includeDocx: false, forceRefresh: true },
    usage: {
      iterations: 2,
      input: 1_000,
      output: 200,
      cacheRead: 3_000,
      cacheWrite: 500,
      estCostUsd: 0.1,
    },
    promptHash: 'h',
    createdAt: at,
    updatedAt: at,
    ...patch,
  };
  db.runs.create(run);
  return run;
}

test('each pull, plan and the history carry what Claude cost on them, live while a run works', (t) => {
  const w = workspace(t);
  const db = w.open();
  const account = db.addAccount('Engineering');
  const first = approved(db, account, '40.2');
  const second = approved(db, account, '40.3');
  const search = claudeRun(db, { jobId: first.job.id });
  const look = claudeRun(db, {
    jobId: first.job.id,
    status: 'running',
    promptHash: 'visual',
    usage: { iterations: 1, input: 4_000, output: 100, cacheRead: 0, cacheWrite: 0, estCostUsd: 0.02 },
  });
  // The run that drafted the second plan belongs to the plan, not to a pull.
  claudeRun(db, {
    kind: 'request',
    result: { planId: second.plan.id, pullIds: [], jobIds: [] },
    usage: { iterations: 3, input: 9_000, output: 900, cacheRead: 0, cacheWrite: 0, estCostUsd: 0.3 },
  });

  const jobs = new Map(db.jobs().map((j) => [j.id, j]));
  const claude = jobs.get(first.job.id)!.claude!;
  close(claude.estCostUsd, 0.12);
  assert.equal(claude.tokens, 4_700 + 4_100);
  assert.equal(claude.running, true, 'a look still working shows as working');
  assert.ok(!('claude' in jobs.get(second.job.id)!), 'a pull Claude was not asked about has nothing');
  close(db.plan(second.plan.id).claude!.estCostUsd, 0.3);
  assert.equal(db.plan(first.plan.id).claude, undefined);

  // Each reply Claude sends is saved as it comes, so the job's figure grows while it works.
  look.usage = { ...look.usage, iterations: 2, input: 9_000, estCostUsd: 0.05 };
  db.runs.save(look);
  close(db.jobs().find((j) => j.id === first.job.id)!.claude!.estCostUsd, 0.15);
  look.status = 'failed';
  db.runs.save(look);
  assert.equal(db.jobs().find((j) => j.id === first.job.id)!.claude!.running, false);

  // Only finished pulls make the history: the queued second one does not.
  assert.deepEqual(db.claudeHistory(), { pulls: 0, helped: 0, estCostUsd: 0 });
  db.finish(first.job.id, 'blocked', 'Not found.', 'not_found');
  const third = approved(db, account, '40.4');
  db.finish(third.job.id, 'complete', 'Reused library pull.');
  const history = db.claudeHistory();
  assert.equal(history.pulls, 2);
  assert.equal(history.helped, 1);
  close(history.estCostUsd, 0.15);
  assert.equal(db.claudeHistory(1).pulls, 1, 'it looks back over the newest pulls only');

  // The link survives a restart.
  db.db.close();
  const again = w.open();
  assert.equal(again.runs.get(search.id)!.jobId, first.job.id);
  assert.equal(again.runs.get(look.id)!.jobId, first.job.id);
});

test('a run on a model with no listed price is an unknown cost, never a free one', (t) => {
  const db = workspace(t).open();
  const account = db.addAccount('Engineering');
  const priced = approved(db, account, '40.2');
  const unpriced = approved(db, account, '40.3');
  claudeRun(db, { jobId: priced.job.id });
  // `estimateCost` prices a model the list does not have at nothing.
  claudeRun(db, {
    jobId: unpriced.job.id,
    model: 'model-without-a-price',
    usage: { iterations: 1, input: 5_000, output: 300, cacheRead: 0, cacheWrite: 0, estCostUsd: 0 },
  });
  const jobs = new Map(db.jobs().map((j) => [j.id, j]));
  assert.equal(jobs.get(priced.job.id)!.claude!.unpricedTokens, 0);
  assert.deepEqual(jobs.get(unpriced.job.id)!.claude, {
    estCostUsd: 0,
    tokens: 5_300,
    unpricedTokens: 5_300,
    running: false,
  });
  // The projection learns only from pulls whose cost is known.
  db.finish(priced.job.id, 'complete', 'Saved.');
  db.finish(unpriced.job.id, 'complete', 'Saved.');
  const history = db.claudeHistory();
  assert.equal(history.pulls, 1);
  assert.equal(history.helped, 1);
  close(history.estCostUsd, 0.1);
});

test('the month’s spending counts every run begun in the month, and survives deleting all content', (t) => {
  const db = workspace(t).open();
  const account = db.addAccount('Engineering');
  const { job } = approved(db, account, '40.2');
  const month = now().slice(0, 7) + '-01';
  assert.deepEqual(db.monthSpend(month), { input: 0, output: 0, estCostUsd: 0 });
  // A queue run, a request of the user's own, and one on a model with no listed price.
  claudeRun(db, { jobId: job.id });
  claudeRun(db, { kind: 'request', usage: { ...claudeRun(db, {}).usage, estCostUsd: 1.5 } });
  claudeRun(db, {
    model: 'model-without-a-price',
    usage: { iterations: 1, input: 5_000, output: 300, cacheRead: 0, cacheWrite: 0, estCostUsd: 0 },
  });
  // A run from an earlier month is not this month's spending.
  claudeRun(db, { createdAt: '2020-01-15T00:00:00.000Z', updatedAt: '2020-01-15T00:00:00.000Z' });
  const spent = db.monthSpend(month);
  close(spent.estCostUsd, 0.1 + 0.1 + 1.5);
  assert.equal(spent.input, 3 * 4_500 + 5_000);
  assert.equal(spent.output, 3 * 200 + 300);
  assert.equal(spendState(spent.estCostUsd, 1).reached, true);
  assert.equal(spendState(spent.estCostUsd, 2).reached, false);
  // Deleting all content keeps what was spent, so it cannot be used to reset the limit.
  db.clearContent();
  close(db.monthSpend(month).estCostUsd, 1.7);
});

test('a run continued in a later month counts each reply in the month it was recorded', (t) => {
  const db = workspace(t).open();
  const usage = (estCostUsd: number, output: number) => ({
    iterations: 1,
    input: 1_000,
    output,
    cacheRead: 0,
    cacheWrite: 0,
    estCostUsd,
  });
  // Begun, and paused for an answer, at the end of one month.
  const run = claudeRun(db, {
    kind: 'request',
    status: 'awaiting_user',
    createdAt: '2026-11-30T23:50:00.000Z',
    updatedAt: '2026-11-30T23:55:00.000Z',
    usage: usage(0.4, 200),
  });
  close(db.monthSpend('2026-11-01').estCostUsd, 0.4);
  assert.equal(db.monthSpend('2026-12-01').estCostUsd, 0);
  // Continued in the next: what it adds is that month's spending, and the limit sees it.
  db.runs.save({ ...run, updatedAt: '2026-12-01T00:10:00.000Z', usage: usage(3.4, 900) });
  close(db.monthSpend('2026-11-01').estCostUsd, 0.4);
  close(db.monthSpend('2026-12-01').estCostUsd, 3);
  assert.equal(db.monthSpend('2026-12-01').output, 700);
  assert.equal(spendState(db.monthSpend('2026-12-01').estCostUsd, 3).reached, true);
  // Saving it again with nothing new adds nothing, and a smaller figure takes nothing away.
  db.runs.save({ ...run, updatedAt: '2026-12-02T00:00:00.000Z', usage: usage(3.4, 900) });
  db.runs.save({ ...run, updatedAt: '2026-12-02T00:00:00.000Z', usage: usage(1, 100) });
  close(db.monthSpend('2026-12-01').estCostUsd, 3);
  // The run itself still carries its whole cost, for the pull and the plan it worked for.
  close(db.runs.get(run.id)!.usage.estCostUsd, 1);
});

test('runs recorded before each reply was dated count in the month they began', (t) => {
  const w = workspace(t);
  const before = path.join(w.dir, 'before');
  mkdirSync(before);
  for (const script of readdirSync(path.resolve('src/db/migrations')))
    if (parseInt(script) < 11)
      cpSync(path.join(path.resolve('src/db/migrations'), script), path.join(before, script));
  const old = w.open(before);
  const insert = (id: string, at: string, cost: number) =>
    old.run(
      `INSERT INTO agent_runs(id,kind,status,request_text,messages_json,model,input_tokens,output_tokens,cache_read_tokens,est_cost_usd,created_at,updated_at)
       VALUES(?,'request','complete','x','[]','model-a',1000,200,3000,?,?,?)`,
      id,
      cost,
      at,
      at,
    );
  insert('october', '2026-10-09T10:00:00.000Z', 2);
  insert('november-a', '2026-11-03T10:00:00.000Z', 0.5);
  insert('november-b', '2026-11-28T10:00:00.000Z', 0.25);
  old.db.close();
  const db = w.open();
  assert.deepEqual(db.monthSpend('2026-11-01'), { input: 8_000, output: 400, estCostUsd: 0.75 });
  assert.deepEqual(db.monthSpend('2026-10-01'), { input: 4_000, output: 200, estCostUsd: 2 });
  assert.deepEqual(db.monthSpend('2026-12-01'), { input: 0, output: 0, estCostUsd: 0 });
});

test('a section two plans ask for is one pull, and its Claude cost is counted once', (t) => {
  const db = workspace(t).open();
  const account = db.addAccount('Engineering');
  const first = approved(db, account, '40.2');
  const second = approved(db, account, '40.2');
  assert.equal(second.job.id, first.job.id, 'the second plan waits on the same pull');
  claudeRun(db, { jobId: first.job.id });
  const rows = db.jobs().filter((j) => j.id === first.job.id);
  assert.equal(rows.length, 2, 'listed once for each plan');
  close(spentOn(rows).estCostUsd, 0.1);
  const q = queueOutlook(rows, outlook());
  close(q.spent.estCostUsd, 0.1);
  assert.equal(q.remaining, 1);
});

test('runs recorded by the previous version are linked to their pulls from the log and the look’s own result', (t) => {
  const w = workspace(t);
  // A data folder as the previous version left it: every migration before this one.
  const before = path.join(w.dir, 'migrations-0.3');
  mkdirSync(before);
  for (const script of readdirSync(path.resolve('src/db/migrations')))
    if (parseInt(script) < 9)
      cpSync(path.join(path.resolve('src/db/migrations'), script), path.join(before, script));
  const old = w.open(before);
  const at = now();
  const insert = (id: string, promptHash: string, result: string) =>
    old.run(
      `INSERT INTO agent_runs(id,kind,status,request_text,messages_json,model,est_cost_usd,result_json,prompt_hash,created_at,updated_at)
       VALUES(?,'fallback_nav','complete','Find § 40.2','[]','model-a',0.1,?,?,?,?)`,
      id,
      result,
      promptHash,
      at,
      at,
    );
  insert('search-run', 'h', '{"pullIds":[],"jobIds":[]}');
  old.log({
    level: 'info',
    component: 'queue',
    event: 'fallback_nav.started',
    jobId: 'job-1',
    runId: 'search-run',
  });
  insert('look-run', 'visual', '{"pullIds":[],"jobIds":["job-2"]}');
  insert('unlinked-run', 'h', '{"pullIds":[],"jobIds":[]}');
  old.db.close();

  const db = w.open();
  assert.equal(db.runs.get('search-run')!.jobId, 'job-1');
  assert.equal(db.runs.get('look-run')!.jobId, 'job-2');
  assert.equal(
    db.runs.get('unlinked-run')!.jobId,
    undefined,
    'a search whose log is gone stays unlinked',
  );
});
