// What Claude costs while the queue works: the ceiling for one pull, the projection for the pulls
// still to run, and the figures the store gives the screens for each job, plan and the history.
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { estimateCost, limitsFor, QUEUE_SEARCH_TOKENS } from '../src/agent/budget';
import type { RunRecord } from '../src/agent/services';
import { VISUAL_LIMITS } from '../src/agent/visual';
import { Store, now } from '../src/db/store';
import type { ClaudeOutlook, Job, ModelPrice, Plan, Target } from '../src/shared/bridge';
import {
  averagePerPull,
  claudeWorking,
  HISTORY_MIN,
  spentOn,
  project,
  pullCeiling,
  queueOutlook,
  runCeiling,
  stillToRun,
} from '../src/shared/claude-cost';
import { defaultSettings } from '../src/shared/validation';

const price: ModelPrice = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 };
// What `Workspace.state` sends for the queue's search: its fixed budgets.
const searchTokens = (() => {
  const { tokens } = limitsFor('fallback_nav', defaultSettings);
  return { inputTokens: tokens!.input, outputTokens: tokens!.output };
})();
const outlook = (patch: Partial<ClaudeOutlook> = {}): ClaudeOutlook => ({
  model: 'model-a',
  prices: { 'model-a': price },
  available: true,
  search: { ...searchTokens, perCall: 128_000 },
  look: {
    inputTokens: VISUAL_LIMITS.inputTokens,
    outputTokens: VISUAL_LIMITS.actions * VISUAL_LIMITS.maxTokens,
  },
  history: { pulls: 0, helped: 0, estCostUsd: 0 },
  ...patch,
});
const close = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);

test('a run at its limits never costs more than its ceiling, however its input was billed', () => {
  // Every input token at the dearest rate: a cache write here.
  close(runCeiling(price, 1_000_000, 1_000_000), 5 + 20);
  close(runCeiling({ ...price, cacheWrite: 1 }, 1_000_000, 0), 4);
  const ceiling = pullCeiling(outlook(), false)!;
  // The search the queue starts sends at most its input budget, and receives its output budget plus
  // one whole reply, which may ask for the model's whole output.
  for (const billed of [
    { input_tokens: QUEUE_SEARCH_TOKENS.input },
    { cache_creation_input_tokens: QUEUE_SEARCH_TOKENS.input },
    { cache_read_input_tokens: QUEUE_SEARCH_TOKENS.input },
  ])
    assert.ok(
      estimateCost(
        'model-a',
        { ...billed, output_tokens: QUEUE_SEARCH_TOKENS.output + 128_000 },
        { 'model-a': price },
      ) <=
        ceiling.search + 1e-12,
    );
  // The look at the page: its own fixed limits, no cache.
  assert.ok(
    estimateCost(
      'model-a',
      {
        input_tokens: VISUAL_LIMITS.inputTokens,
        output_tokens: VISUAL_LIMITS.actions * VISUAL_LIMITS.maxTokens,
      },
      { 'model-a': price },
    ) <= ceiling.look,
  );
});

test('the ceiling for one pull counts the look at the page only while it is on, and nothing without Claude', () => {
  const off = pullCeiling(outlook(), false)!;
  const on = pullCeiling(outlook(), true)!;
  close(off.total, off.search);
  close(on.total, on.search + on.look);
  close(off.search, (150_000 * 5 + (24_000 + 128_000) * 20) / 1_000_000);
  // A model that may write more in one reply raises it.
  assert.ok(
    pullCeiling(outlook({ search: { ...searchTokens, perCall: 256_000 } }), false)!.search > off.search,
  );
  // Without a key or a model the queue cannot call Claude: the most it can cost is nothing.
  assert.equal(pullCeiling(outlook({ available: false }), true)!.total, 0);
  // A model the price list does not know costs an unknown amount, not nothing.
  assert.equal(pullCeiling(outlook({ prices: {} }), true), undefined);
  assert.equal(pullCeiling(outlook(), true, 'model-b'), undefined);
  // A name that is not a model ID is not looked up on the object's prototype.
  assert.equal(pullCeiling(outlook(), true, 'constructor'), undefined);
});

test('the likely cost waits for enough history and never exceeds the ceiling', () => {
  const ceiling = pullCeiling(outlook(), false)!;
  const few = outlook({ history: { pulls: HISTORY_MIN - 1, helped: 3, estCostUsd: 9 } });
  assert.equal(averagePerPull(few), undefined);
  assert.deepEqual(Object.keys(project(10, few, ceiling)), ['ceilingUsd']);

  const enough = outlook({ history: { pulls: 40, helped: 2, estCostUsd: 0.8 } });
  close(averagePerPull(enough)!, 0.02);
  const projection = project(25, enough, ceiling);
  close(projection.ceilingUsd!, 25 * ceiling.total);
  close(projection.likelyUsd!, 25 * 0.02);
  // An average dearer than the current limits allow is capped by them.
  const dear = outlook({ history: { pulls: 10, helped: 10, estCostUsd: 1000 } });
  close(project(3, dear, ceiling).likelyUsd!, 3 * ceiling.total);
  assert.deepEqual(project(5, enough, undefined), {}, 'no price, no amounts');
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
  const ceiling = pullCeiling(outlook(), true)!;
  const q = queueOutlook(jobs, outlook(), ceiling);
  close(q.spent.estCostUsd, 0.34);
  assert.equal(q.spent.tokens, 59_100);
  assert.equal(q.spent.unpricedTokens, 100);
  assert.equal(q.spent.running, true);
  assert.equal(q.remaining, 2);
  close(q.ceilingUsd!, 2 * ceiling.total);
  assert.equal(q.likelyUsd, undefined);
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
  const again = queueOutlook(shared, outlook(), ceiling);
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
  const q = queueOutlook(rows, outlook(), pullCeiling(outlook(), false));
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
