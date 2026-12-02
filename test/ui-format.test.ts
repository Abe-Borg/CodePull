// What the screens work out before they draw: the order and the counts of the queue, what a plan
// is called, which Claude runs are the user's own requests, and what a notice says.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { AgentRun, Job, Plan, PlanItem, Target } from '../src/shared/bridge';
import {
  isUserRun,
  keepPlaces,
  openJobs,
  planKind,
  putBackNotice,
  queueRows,
  removedNotice,
  runToShow,
  showsProgress,
  undoable,
} from '../src/ui/format';

const item = (id: string, section: string): PlanItem => ({
  id,
  jurisdiction: 'california',
  codeId: 'sample-code-2025',
  edition: '2025',
  section,
  scope: 'chapter',
  textBasis: 'jurisdiction_adopted',
  reason: 'Whole code: Chapter ' + section,
  included: true,
  forceRefresh: false,
  origin: 'user',
});
const plan = (id: string, sections: string[], patch: Partial<Plan> = {}): Plan => ({
  id,
  title: 'Plan ' + id,
  mode: 'quick',
  request: '',
  status: 'approved',
  createdAt: '2026-11-30T10:00:00.000Z',
  accountId: 'a1',
  items: sections.map((s) => item(id + ':' + s, s)),
  facts: [],
  questions: [],
  includeDocx: false,
  ...patch,
});
/** A row of the job list: one job as one plan's item sees it. */
const row = (jobId: string, planId: string, section: string, patch: Partial<Job> = {}): Job => ({
  id: jobId,
  planId,
  itemId: planId + ':' + section,
  accountId: 'a1',
  status: 'queued',
  target: {
    jurisdiction: 'california',
    codeId: 'sample-code-2025',
    edition: '2025',
    section,
    scope: 'chapter',
    textBasis: 'jurisdiction_adopted',
  },
  reason: 'Whole code: Chapter ' + section,
  detail: 'Waiting in the queue.',
  fromCache: false,
  attempt: 0,
  updatedAt: '2026-11-30T10:00:00.000Z',
  ...patch,
});
const sections = (rows: { job: Job }[]) => rows.map((r) => r.job.target.section).join(' ');

test('the queue lists a whole code in the order of its chapters, whatever order the jobs come in', () => {
  const chapters = ['1', '2', '3', '4', '5', '6', '7'];
  const whole = plan('A', chapters);
  // As the job list gives them: newest job first, so later chapters come before earlier ones.
  const jobs = ['6', '7', '3', '4', '5', '1', '2'].map((s) => row('job-' + s, 'A', s));
  assert.equal(sections(queueRows(jobs, [whole])), '1 2 3 4 5 6 7');
});

test('plans stay newest first, and each keeps its own order', () => {
  const older = plan('A', ['1', '2', '3']);
  const newer = plan('B', ['10', '11']);
  const jobs = [
    row('a3', 'A', '3'),
    row('b11', 'B', '11'),
    row('a1', 'A', '1'),
    row('b10', 'B', '10'),
    row('a2', 'A', '2'),
  ];
  // The plan list is newest first.
  assert.equal(sections(queueRows(jobs, [newer, older])), '10 11 1 2 3');
  // A job whose plan is not listed keeps the place it came in, after the others.
  const stray = row('x9', 'gone', '9');
  assert.equal(sections(queueRows([stray, ...jobs], [newer, older])), '10 11 1 2 3 9');
});

test('a pull that two plans wait on is listed once and counted once', () => {
  const first = plan('A', ['1', '2', '3']);
  const second = plan('B', ['1', '2', '3']);
  // The second plan asked for chapters the first still owed: it shares their jobs.
  const jobs = ['3', '1', '2'].flatMap((s) => [
    row('job-' + s, 'A', s, s === '2' ? { status: 'blocked' } : {}),
    row('job-' + s, 'B', s, s === '2' ? { status: 'blocked' } : {}),
  ]);
  jobs.push(row('done-9', 'A', '9', { status: 'complete' }));
  assert.equal(jobs.length, 7);

  const rows = queueRows(jobs, [second, first]);
  assert.equal(sections(rows), '1 2 3 9');
  assert.deepEqual(
    rows.map((r) => r.plans),
    [2, 2, 2, 1],
  );
  // Listed under the newer plan, with that plan's own item.
  assert.equal(rows[0]!.job.planId, 'B');
  assert.equal(new Set(rows.map((r) => r.job.id)).size, rows.length, 'one row for one job');

  // Filtered to the older plan, a shared pull is still there, and still says two plans wait on it.
  const onlyFirst = queueRows(
    jobs.filter((j) => j.planId === 'A'),
    [second, first],
    jobs,
  );
  assert.equal(sections(onlyFirst), '1 2 3 9');
  assert.equal(onlyFirst[0]!.job.planId, 'A');
  assert.deepEqual(
    onlyFirst.map((r) => r.plans),
    [2, 2, 2, 1],
  );

  // Counts are of pulls, not of rows: three still open, of which one is stopped.
  assert.equal(openJobs(jobs).length, 3);
  assert.equal(openJobs(jobs).filter((j) => j.status === 'blocked').length, 1);
  assert.equal(openJobs(jobs).filter((j) => j.accountId === 'a1').length, 3);
});

test('a whole code is named as one and has a progress bar once approved', () => {
  const harvest = {
    jurisdiction: 'california',
    codeId: 'sample-code-2025',
    edition: '2025',
    readAt: '2026-11-30T10:00:00.000Z',
    chapters: [],
  };
  const whole = plan('A', ['1'], { harvest });
  const quick = plan('B', ['1']);
  const project = plan('C', ['1'], { mode: 'project' });
  assert.equal(planKind(whole), 'Whole code');
  assert.equal(planKind(quick), 'Quick pull');
  assert.equal(planKind(project), 'Project plan');
  assert.equal(showsProgress(whole), true);
  assert.equal(showsProgress(project), true);
  assert.equal(showsProgress(quick), false, 'one exact request has no bar');
  assert.equal(showsProgress({ ...whole, status: 'draft' }), false);
  assert.equal(showsProgress({ ...project, status: 'draft' }), false);
});

test("only the user's requests are requests: the queue's own Claude runs are not shown as one", () => {
  const run = (id: string, kind: AgentRun['kind'], status: AgentRun['status']): AgentRun => ({
    id,
    kind,
    status,
    request: id,
    log: [],
    pullIds: [],
    jobIds: [],
    usage: { iterations: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, estCostUsd: 0 },
    model: 'a-model',
    createdAt: '2026-11-30T10:00:00.000Z',
    updatedAt: '2026-11-30T10:00:00.000Z',
    dismissed: false,
  });
  assert.equal(isUserRun(run('r', 'request', 'complete')), true);
  assert.equal(isUserRun(run('p', 'project_plan', 'complete')), true);
  assert.equal(isUserRun(run('s', 'fallback_nav', 'running')), false);
  assert.equal(isUserRun(run('x', 'xref_expand', 'running')), false);

  // The queue is searching for a page and looking at one, newest first as the state lists runs.
  const search = run('search', 'fallback_nav', 'running');
  const look = run('look', 'fallback_nav', 'running');
  const finished = run('finished', 'request', 'complete');
  assert.equal(runToShow([look, search, finished], ''), undefined, 'nothing shows by itself');
  // Not even when its ID is asked for.
  assert.equal(runToShow([look, search, finished], 'search'), undefined);
  // A request of the user's own that is working or waiting does show by itself.
  const waiting = run('waiting', 'project_plan', 'awaiting_user');
  assert.equal(runToShow([look, search, waiting, finished], '')?.id, 'waiting');
  // The one the user chose wins.
  assert.equal(runToShow([look, search, waiting, finished], 'finished')?.id, 'finished');
});

test('removing a pull says so when the earlier version of its section became current again', () => {
  assert.equal(
    removedNotice({ restoredPullId: 'an-earlier-pull' }),
    'Pull moved to the trash. The earlier version of this section is current again.',
  );
  // Nothing came back, or nothing to tell: the notice says where the pull went.
  const moved = 'Pull moved to the trash. You can put it back from the Library’s Trash.';
  assert.equal(removedNotice(undefined), moved);
  assert.equal(removedNotice({}), moved);
});

test('putting a pull back says when a newer pull of its section stays current', () => {
  assert.equal(putBackNotice({ putBack: 'current' }), 'Pull put back in the library.');
  assert.equal(
    putBackNotice({ putBack: 'earlier' }),
    'Pull put back as an earlier version. A newer pull of this section is current.',
  );
  assert.equal(putBackNotice(undefined), 'Pull put back in the library.');
});

test('a section pulled again keeps its row in the library while the screen is open', () => {
  const at = (section: string, scope: Target['scope'] = 'section'): Target => ({
    jurisdiction: 'california',
    codeId: 'sample-code-2025',
    edition: '2025',
    section,
    scope,
    textBasis: 'jurisdiction_adopted',
  });
  const row = (id: string, section: string, scope?: Target['scope']) => ({
    id,
    target: at(section, scope),
  });
  // The screen opens on the order given: newest first.
  const opened = keepPlaces(undefined, [row('c', '903.4'), row('b', '903.2'), row('a', '9', 'chapter')]);
  assert.deepEqual(
    opened.rows.map((p) => p.id),
    ['c', 'b', 'a'],
  );
  assert.equal(opened.replaced.size, 0);
  // § 903.2 is pulled again. Its new pull is listed first, newest first, but takes the old row.
  const again = keepPlaces(opened, [row('b2', '903.2'), row('c', '903.4'), row('a', '9', 'chapter')]);
  assert.deepEqual(
    again.rows.map((p) => p.id),
    ['c', 'b2', 'a'],
  );
  assert.deepEqual([...again.replaced], [['b', 'b2']]);
  // A pull new to the screen goes where the newest-first order puts it among the rows that are in
  // that order: a new pull on top, an older one at the end. A removed one leaves.
  const later = keepPlaces(again, [
    row('d', '905.3'),
    row('b2', '903.2'),
    row('c', '903.4'),
    row('f', '912.2'),
  ]);
  assert.deepEqual(
    later.rows.map((p) => p.id),
    ['d', 'c', 'b2', 'f'],
  );
  assert.equal(later.replaced.size, 0);
  assert.deepEqual([...later.kept], ['b2'], 'a row pulled again stays out of date order');
  // One put back from the trash is newer than § 903.4 and older than § 905.3. § 903.2, pulled
  // again, is newer than all of them but is not counted: it stays where it was.
  const putBack = keepPlaces(later, [
    row('d', '905.3'),
    row('b2', '903.2'),
    row('g', '907.2'),
    row('c', '903.4'),
    row('f', '912.2'),
  ]);
  assert.deepEqual(
    putBack.rows.map((p) => p.id),
    ['d', 'g', 'c', 'b2', 'f'],
  );
  // A chapter is not its first section: only the same target takes a row's place.
  const chapter = keepPlaces(putBack, [row('e', '9', 'chapter'), row('d', '905.3'), row('c', '903.4')]);
  assert.deepEqual(
    chapter.rows.map((p) => p.id),
    ['e', 'd', 'c'],
  );
});

test('Undo on a library row takes back only its own click, never work another plan waits on', () => {
  const mine = row('j1', 'refresh-plan', '903.2');
  // Put in the queue from the library screen, waiting, and no other plan waits on it.
  assert.equal(undoable(mine, [mine], ['j1']), true);
  // A job the screen did not queue: a project plan's, or one a refresh found already waiting.
  assert.equal(undoable(mine, [mine], []), false);
  // Another plan joined it: cancelling would end that plan's pull too.
  const joined = row('j1', 'project-plan', '903.2');
  assert.equal(undoable(mine, [mine, joined], ['j1']), false);
  // Once it runs, the queue is where it is stopped.
  assert.equal(undoable({ ...mine, status: 'searching' }, [mine], ['j1']), false);
});
