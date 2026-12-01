// The queue's handling of a pull that ends in trouble, with a real store and a pull service that
// fails as told. No browser and no page: what is tested is what the scheduler does next.
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, now } from '../src/db/store';
import { loadReference, VerificationError, verifySource } from '../src/document';
import { createLog } from '../src/main/log';
import { Scheduler, type SchedulerDeps } from '../src/queue/scheduler';
import type { Plan, Target } from '../src/shared/bridge';
import { BlockedError, NetworkError, NotUnamended, PageTimeout } from '../src/sites/adapter';
import { sanitizeError } from '../src/agent';

const target: Target = {
  jurisdiction: 'nevada',
  codeId: 'example-mechanical-code-2024',
  edition: '2024',
  section: '9',
  scope: 'chapter',
  textBasis: 'jurisdiction_adopted',
};

/** A report as the document step leaves it when the PDF does not read back as the page text. */
async function failedReport() {
  const { tree, rawLines } = await loadReference(path.resolve('reference'));
  const report = verifySource({
    tree,
    rawLines,
    accountLabel: 'Fixture',
    appVersion: 'test',
    boundaryConfirmed: true,
  });
  report.status = 'failed';
  report.checks.V2 = {
    ok: false,
    details: {
      firstDifferentCharacter: 4120,
      actualCharacters: 9001,
      expectedCharacters: 9000,
      expected: 'letter',
      printed: 'U+002D',
      page: 7,
      blockId: 'b0412',
      blockType: 'table',
      footerOk: true,
    },
  };
  return report;
}

function setup(t: TestContext, fail: (section: string) => Error, extra: Partial<SchedulerDeps> = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codepull-scheduler-'));
  const store = new Store(path.join(dir, 'workspace.sqlite'), path.resolve('src/db/migrations'));
  t.after(() => {
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const accountId = store.addAccount('Account A');
  store.setAccountStatus(accountId, 'ok');
  const notices: string[] = [];
  const pulled: string[] = [];
  const deps: SchedulerDeps = {
    store,
    library: { discard: async () => {} } as unknown as SchedulerDeps['library'],
    pulls: {
      pull: async (request: { target: Target }) => {
        pulled.push(request.target.section);
        throw fail(request.target.section);
      },
    } as unknown as SchedulerDeps['pulls'],
    pacing: { config: () => ({ activeWorkers: 2 }) } as unknown as SchedulerDeps['pacing'],
    catalog: { view: () => ({ chapters: [], outlines: [] }) } as unknown as SchedulerDeps['catalog'],
    adapter: () =>
      ({ parseViewerURL: () => null, resolveUrl: () => [] }) as unknown as ReturnType<
        SchedulerDeps['adapter']
      >,
    settings: () => store.settings(),
    loadedPage: () => '',
    userBrowsing: () => false,
    notify: (title) => notices.push(title),
    changed: () => {},
    log: createLog(store),
    sanitize: sanitizeError,
    ...extra,
  };
  const scheduler = new Scheduler(deps);
  const queue = (section: string, scope: Target['scope'] = target.scope) => {
    const plan: Plan = {
      id: randomUUID(),
      mode: 'quick',
      title: 'Chapter ' + section,
      request: 'Pull chapter ' + section,
      status: 'draft',
      createdAt: now(),
      accountId,
      includeDocx: true,
      facts: [],
      questions: [],
      items: [
        {
          ...target,
          section,
          scope,
          id: randomUUID(),
          reason: 'User request',
          included: true,
          forceRefresh: true,
        },
      ],
    };
    store.writeDraft(plan, true);
    store.approve(plan);
    return plan.id;
  };
  const settled = async (plans: string[]) => {
    scheduler.wake();
    for (let i = 0; i < 400; i++) {
      const jobs = store.jobs().filter((j) => plans.includes(j.planId));
      if (jobs.length === plans.length && jobs.every((j) => j.status === 'blocked')) return jobs;
      if (store.account(accountId).status === 'blocked') return jobs;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('The queue did not settle.');
  };
  t.after(() => scheduler.stop());
  return { store, accountId, scheduler, queue, settled, notices, pulled };
}

test('a document that fails its own check blocks its pull, says where it differs, and never stops the account', async (t) => {
  const report = await failedReport();
  const q = setup(t, () => new VerificationError(report));
  // More in a row than would stop the account for trouble reading pages.
  const plans = ['9', '10', '31', '32'].map(q.queue);
  const jobs = await q.settled(plans);
  assert.deepEqual(
    jobs.map((j) => [j.status, j.blockedReason]),
    plans.map(() => ['blocked', 'verification_failed']),
  );
  assert.deepEqual(q.pulled.sort(), ['10', '31', '32', '9'], 'every pull had its turn');
  assert.equal(q.store.account(q.accountId).status, 'ok', 'the account keeps working');
  assert.ok(!q.notices.some((title) => /was stopped/.test(title)));
  // The job says what differed and where, and that a retry will not help.
  for (const job of jobs) {
    assert.match(job.detail ?? '', /on page 7 of the PDF, in block b0412 \(a table\)/);
    assert.match(job.detail ?? '', /a letter where the PDF has a hyphen \(U\+002D\)/);
    assert.match(job.detail ?? '', /A retry reads the same page and ends the same way/);
  }
  // So does the log, which is what a diagnostics export carries: numbers and codes, no text.
  const blocked = q.store
    .logs()
    .filter((row) => row.event === 'job.blocked')
    .map((row) => ({ jobId: row.job_id, data: JSON.parse(String(row.data_json)) }));
  assert.equal(blocked.length, 4);
  for (const line of blocked) {
    assert.ok(
      jobs.some((j) => j.id === line.jobId),
      'the line names its job',
    );
    assert.equal(line.data.reason, 'verification_failed');
    assert.deepEqual(line.data.checks.V2, report.checks.V2.details);
  }
});

test('a page that is not model text blocks its pull, holds that code’s other model-text pulls unloaded, and never stops the account', async (t) => {
  const q = setup(t, (section) =>
    ['7', '8'].includes(section)
      ? new BlockedError('not_found', 'No such section on the page.')
      : new NotUnamended('with_amendments'),
  );
  const model = 'model_via_unamended_page' as const;
  const approve = (over: Partial<Target>) => {
    const plan: Plan = {
      id: randomUUID(),
      mode: 'quick',
      title: 'Chapter ' + over.section,
      request: 'Pull chapter ' + over.section,
      status: 'draft',
      createdAt: now(),
      accountId: q.accountId,
      includeDocx: true,
      facts: [],
      questions: [],
      items: [
        {
          ...target,
          ...over,
          id: randomUUID(),
          reason: 'User request',
          included: true,
          forceRefresh: true,
        },
      ],
    };
    q.store.writeDraft(plan, true);
    q.store.approve(plan);
    return plan.id;
  };
  // More model-text chapters of one code than would stop the account for trouble reading pages,
  // the same code's adopted text, and another code's model text.
  const plans = [
    ...['1', '2', '3', '4'].map((section) => approve({ section, textBasis: model })),
    approve({ section: '7', textBasis: 'jurisdiction_adopted' }),
    approve({ section: '8', textBasis: model, codeId: 'example-fire-code-2024' }),
  ];
  const jobs = await q.settled(plans);
  assert.ok(jobs.every((j) => j.status === 'blocked'));
  assert.equal(q.store.account(q.accountId).status, 'ok', 'the account keeps working');
  assert.ok(!q.notices.some((title) => /was stopped/.test(title)));
  // One page was loaded for that code's model text. The pulls it cannot answer were left alone.
  const chapters = ['1', '2', '3', '4'];
  assert.equal(q.pulled.filter((s) => chapters.includes(s)).length, 1);
  assert.ok(q.pulled.includes('7') && q.pulled.includes('8'));
  const model4 = jobs.filter((j) => chapters.includes(j.target.section));
  assert.deepEqual(
    model4.map((j) => j.blockedReason),
    chapters.map(() => 'verification_failed'),
  );
  for (const job of model4) {
    assert.match(job.detail ?? '', /adopted with amendments/);
    assert.match(job.detail ?? '', /Pull this jurisdiction’s adopted text instead/);
    assert.doesNotMatch(job.detail ?? '', /did not match what CodePull expects/);
  }
  assert.equal(model4.filter((j) => /^Not loaded/.test(j.detail ?? '')).length, 3);
  assert.ok(
    jobs
      .filter((j) => !chapters.includes(j.target.section))
      .every((j) => j.blockedReason === 'not_found'),
  );
  // The log says which check and what the banner said, as a status, for every one of them.
  const blocked = q.store
    .logs()
    .filter((row) => row.event === 'job.blocked')
    .map((row) => ({ jobId: String(row.job_id), data: JSON.parse(String(row.data_json)) }))
    .filter((line) => model4.some((j) => j.id === line.jobId));
  assert.equal(blocked.length, 4);
  for (const { data } of blocked) {
    assert.equal(data.check, 'V5');
    assert.equal(data.banner, 'with_amendments');
  }
  assert.equal(blocked.filter(({ data }) => data.notLoaded).length, 3);
});

test('three pulls in a row that cannot be read still stop the account', async (t) => {
  const q = setup(
    t,
    () => new BlockedError('layout_changed', 'The page did not hold the section where expected.'),
  );
  const plans = ['9', '10', '31', '32'].map(q.queue);
  const jobs = await q.settled(plans);
  assert.equal(q.store.account(q.accountId).status, 'blocked');
  assert.equal(jobs.filter((j) => j.blockedReason === 'layout_changed').length, 3);
  assert.equal(q.pulled.length, 3, 'the fourth pull was not started');
  assert.ok(q.notices.some((title) => /Account A was stopped/.test(title)));
});

test('a page that did not answer fails its pull once, with its own words, and is not retried as a network fault', async (t) => {
  const q = setup(t, () => new PageTimeout('The page did not answer CodePull within 20 seconds.'));
  const [plan] = ['9'].map(q.queue);
  q.scheduler.wake();
  let job = q.store.jobs().find((j) => j.planId === plan)!;
  for (let i = 0; i < 400 && job.status !== 'failed'; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    job = q.store.jobs().find((j) => j.planId === plan)!;
  }
  assert.equal(job.status, 'failed');
  assert.equal(job.blockedReason ?? null, null);
  assert.match(
    job.detail ?? '',
    /did not answer CodePull within 20 seconds\. Retry loads the page afresh/,
  );
  assert.ok(!/Unexpected problem|Network problem|Check the connection/.test(job.detail ?? ''));
  assert.deepEqual(q.pulled, ['9'], 'tried once');
  const line = q.store.logs().find((row) => row.event === 'job.error')!;
  const data = JSON.parse(String(line.data_json));
  assert.deepEqual([data.transient, data.kind], [false, 'PageTimeout']);
  // A network fault is still what is tried again later.
  const net = setup(t, () => new NetworkError('The account browser could not load this page.'));
  const [again] = ['10'].map(net.queue);
  net.scheduler.wake();
  let waiting = net.store.jobs().find((j) => j.planId === again)!;
  for (let i = 0; i < 400 && !/Network problem/.test(waiting.detail ?? ''); i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    waiting = net.store.jobs().find((j) => j.planId === again)!;
  }
  assert.equal(waiting.status, 'queued');
  assert.match(waiting.detail ?? '', /Network problem\. Trying again shortly/);
});

test('at the month’s spending limit the queue asks Claude nothing, says why, and may ask after a retry', async (t) => {
  const stop =
    "Claude is stopped: this month's estimated cost reached your limit of $200. Raise the limit in Settings to go on, or wait for next month.";
  let stopped: string | undefined = stop;
  const asked: string[] = [];
  const q = setup(t, () => new BlockedError('not_found', 'The section is not on this page.'), {
    claudeStopped: () => stopped,
    visualFallback: () => true,
    findPage: async (job) => (asked.push('search ' + job.target.section), undefined),
    lookAtPage: async (job) => (asked.push('look ' + job.target.section), undefined),
  });
  const [first] = [q.queue('40.2', 'section')];
  const [job] = await q.settled([first!]);
  assert.equal(job!.status, 'blocked');
  assert.equal(job!.blockedReason, 'not_found');
  assert.deepEqual(asked, [], 'neither the search nor the look was started');
  assert.ok((job!.detail ?? '').includes(stop), job!.detail);
  // Nothing was used up: once the limit is raised, a retry searches and looks as usual.
  assert.deepEqual(q.store.jobCheckpoint(job!.id), {});
  stopped = undefined;
  const [second] = [q.queue('40.3', 'section')];
  const [later] = await q.settled([second!]);
  assert.deepEqual(asked, ['search 40.3', 'look 40.3']);
  assert.ok(!(later!.detail ?? '').includes('Claude is stopped'));

  // The limit reached while Claude searched: the pull says so, and may be searched again.
  const during = setup(t, () => new BlockedError('not_found', 'The section is not on this page.'), {
    claudeStopped: () => stopped,
    visualFallback: () => true,
    findPage: async () => ((stopped = stop), undefined),
    lookAtPage: async (job) => (asked.push('look ' + job.target.section), undefined),
  });
  const [third] = [during.queue('40.4', 'section')];
  const [cut] = await during.settled([third!]);
  assert.ok((cut!.detail ?? '').includes(stop), cut!.detail);
  assert.ok(!asked.includes('look 40.4'), 'no look once the limit is reached');
  assert.notEqual(during.store.jobCheckpoint(cut!.id).searched, true);
});
