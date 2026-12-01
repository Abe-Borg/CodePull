// A workspace made by 0.1.3 must open in this version. Both use the same data folder, so this is
// what the first start after an update does.
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, now } from '../src/db/store';
import { plan as planSchema } from '../src/shared/validation';
import { createOldWorkspace, rows } from './fixtures/old-workspace.cjs';

const migrations = path.resolve('src/db/migrations');
interface OldRun {
  id: string;
  status: string;
  input_tokens: number;
  output_tokens: number;
}
const oldRuns = rows.agent_runs as OldRun[];

function upgraded(t: TestContext, tables?: string[]) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codepull-upgrade-'));
  const file = path.join(dir, 'app.db');
  createOldWorkspace(file, migrations, tables);
  const db = new Store(file, migrations);
  t.after(() => {
    db.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { db, file };
}

test('a workspace made by 0.1.3 opens with its accounts, plans, queue, library and settings', (t) => {
  const { db, file } = upgraded(t);
  // The file as it was is kept beside the upgraded one.
  assert.ok(existsSync(file + '.bak-3'));

  assert.deepEqual(
    db.accounts().map((a) => [a.label, a.isDefault, a.status]),
    [
      ['Work subscription', true, 'needs_login'],
      ['Spare seat', false, 'needs_login'],
    ],
  );

  const plans = db.plans();
  assert.deepEqual(plans.map((p) => p.status).sort(), [
    'approved',
    'complete',
    'complete',
    'complete',
    'draft',
  ]);
  // Each one is a plan this version accepts back, so an old draft can be edited and approved.
  for (const plan of plans) planSchema.parse(plan);

  const jobs = db.jobs();
  assert.deepEqual(jobs.map((j) => j.status).sort(), ['cancelled', 'complete', 'complete', 'queued']);
  const waiting = jobs.find((j) => j.status === 'queued')!;
  assert.equal(waiting.target.section, '100.2');
  assert.equal(waiting.attempt, 0);
  // A pull the old version left waiting is still pinned to its account, and nothing starts it.
  assert.equal(waiting.accountId, db.accounts().find((a) => a.isDefault)!.id);

  const pulls = db.pulls();
  assert.deepEqual(pulls.map((p) => [p.target.section, p.target.scope]).sort(), [
    ['100.1', 'custom'],
    ['100.1', 'section'],
  ]);
  assert.equal(db.pulls('Example').length, 2, 'saved text is still searchable');

  // What the old version stored is kept. What it did not have starts at this version's defaults.
  const settings = db.settings();
  // There is no source-access notice and no token limit any more: the stored keys are removed.
  assert.ok(!('acceptedTerms' in settings));
  const stored = JSON.parse(
    String(db.one("SELECT value_json FROM settings WHERE key='preferences'")?.value_json),
  ) as Record<string, unknown>;
  assert.ok(!('acceptedTerms' in stored), 'the old notice key is gone from what is stored');
  assert.equal(settings.stalenessDays, 90);
  assert.equal(settings.autoRefreshStale, true);
  // What this version chooses for the user applies to a workspace that never stored it.
  assert.equal(settings.visualFallback, true);
  assert.equal(settings.spendLimitUsd, 200);
  assert.equal(settings.model, '');
  assert.deepEqual(settings.budgets, { requestIterations: 40, planIterations: 60, maxPlanItems: 60 });
  assert.equal(db.get('paused', false), true, 'a paused queue stays paused');
});

test('requests recorded by 0.1.3 are closed, kept for the usage totals and not listed', (t) => {
  const { db } = upgraded(t);
  assert.deepEqual(db.runs.list(50), []);

  const status = (id: string) => String(db.one('SELECT status FROM agent_runs WHERE id=?', id)?.status);
  for (const run of oldRuns)
    assert.equal(
      status(run.id),
      ['running', 'awaiting_user'].includes(run.status) ? 'cancelled' : run.status,
      'a ' + run.status + ' request',
    );
  // 0.1.3 kept a question as a list of strings. That is not a question here, and nothing waits on it.
  const asked = oldRuns.find((run) => run.status === 'awaiting_user')!;
  const record = db.runs.get(asked.id)!;
  assert.equal(record.question, undefined);
  assert.equal(record.status, 'cancelled');
  assert.equal(
    Number(db.one("SELECT COUNT(*) n FROM agent_runs WHERE status IN ('running','awaiting_user')")?.n),
    0,
  );

  const used = db.one('SELECT SUM(input_tokens) i,SUM(output_tokens) o FROM agent_runs');
  assert.equal(
    Number(used?.i),
    oldRuns.reduce((sum, run) => sum + run.input_tokens, 0),
  );
  assert.equal(
    Number(used?.o),
    oldRuns.reduce((sum, run) => sum + run.output_tokens, 0),
  );
});

test('a saved question in any other form is not handed to the screens as a question', (t) => {
  const { db } = upgraded(t, []);
  const at = now();
  const save = (question: unknown, log: unknown) => {
    const id = randomUUID();
    db.runs.create({
      id,
      kind: 'request',
      status: 'awaiting_user',
      request: 'fire pump power sources',
      model: 'a-model',
      messages: [],
      log: [{ at, text: 'Asked a question.' }],
      result: { pullIds: [], jobIds: [] },
      options: { includeDocx: false, forceRefresh: false },
      usage: { iterations: 1, input: 10, output: 5, cacheRead: 0, cacheWrite: 0, estCostUsd: 0 },
      promptHash: 'hash',
      createdAt: at,
      updatedAt: at,
    });
    db.run(
      'UPDATE agent_runs SET pending_question_json=?,log_json=? WHERE id=?',
      JSON.stringify(question),
      JSON.stringify(log),
      id,
    );
    return db.runs.get(id)!;
  };
  const asked = {
    text: 'Which edition?',
    options: ['2022', '2025'],
    allowFreeText: false,
    kind: 'question',
  };
  assert.deepEqual(save(asked, []).question, asked);
  assert.equal(save(['Which edition?'], []).question, undefined);
  assert.equal(save('Which edition?', []).question, undefined);
  assert.equal(save({ text: 'Which edition?' }, []).question, undefined);
  // What can be kept of a damaged record is kept.
  assert.deepEqual(save({ text: 'Which edition?', options: ['2022', 7] }, []).question, {
    text: 'Which edition?',
    options: ['2022'],
    allowFreeText: false,
    kind: 'question',
  });
  assert.deepEqual(save(asked, [{ at, text: 'Kept.' }, 'not a line', null, { at }]).log, [
    { at, text: 'Kept.' },
  ]);
  assert.deepEqual(save(asked, { not: 'a list' }).log, []);
  assert.equal(db.runs.list(50).length, 7, 'requests of this version are listed');
});
