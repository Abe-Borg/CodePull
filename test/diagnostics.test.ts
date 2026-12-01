// The diagnostics export: what a run did, from the activity log and the database, and nothing of
// what it pulled. A real store, a real library with a renderer that writes plain files, and the
// real queue with a pull service that reads no page: what is tested is what the log and the
// export say about each pull, and that no code text, typed text or name reaches them.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { sanitizeError } from '../src/agent';
import { Store, now } from '../src/db/store';
import { VerificationError, type SectionTree, type VerifyReport } from '../src/document';
import {
  breakdown,
  diagnosticsFiles,
  duration,
  logLines,
  timelines,
  verifySummary,
  type LogLine,
} from '../src/main/diagnostics';
import { Library, type Capture } from '../src/main/library';
import {
  componentNames,
  createLog,
  errorFacts,
  framesOf,
  loggedAddress,
  quietMessage,
} from '../src/main/log';
import { Scheduler, type SchedulerDeps } from '../src/queue/scheduler';
import type { Plan, Target } from '../src/shared/bridge';

/** Words that stand for code text, typed text and names. None may reach an export. */
const PRIVATE = ['Invented provision', 'Invented Heading', 'Zeta tower', 'Project Zeta', 'Engineering'];

test('a stack keeps the app’s own files and lines, never the folder the app is installed in', () => {
  const stack = [
    "TypeError: Cannot read properties of undefined (reading 'pages')",
    '    at Scheduler.work (C:\\Users\\Jane Doe\\AppData\\Local\\Programs\\CodePull\\resources\\app.asar\\dist\\queue\\scheduler.js:412:19)',
    '    at async Promise.all (index 0)',
    '    at file:///C:/Users/jane/AppData/Local/Programs/CodePull/resources/app.asar/dist/ui/assets/index-3f9a.js:1:23456',
    '    at /home/someone/CodePull/node_modules/jszip/lib/index.js:5:3',
  ].join('\n');
  assert.deepEqual(framesOf(stack), [
    'Scheduler.work dist/queue/scheduler.js:412:19',
    'dist/ui/assets/index-3f9a.js:1:23456',
    'node_modules/jszip/lib/index.js:5:3',
  ]);
  assert.doesNotMatch(JSON.stringify(framesOf(stack)), /Jane|jane|someone|Users/);
  assert.equal(framesOf(undefined), undefined);
  const facts = errorFacts(Object.assign(new TypeError('x'), { stack }));
  assert.equal(facts.kind, 'TypeError');
  assert.equal(facts.at?.[0], 'Scheduler.work dist/queue/scheduler.js:412:19');
});

test('an engine’s message that quotes what it was given is logged without the quote', () => {
  const quoted = 'Unexpected token \'S\', "Section 90"... is not valid JSON';
  assert.equal(quietMessage(quoted), 'Unexpected token, "…" is not valid JSON');
  assert.equal(
    quietMessage("Cannot read properties of undefined (reading 'pages')"),
    "Cannot read properties of undefined (reading 'pages')",
  );
  // Credentials and queries go as they always have.
  assert.doesNotMatch(quietMessage('GET https://up.codes/viewer/x?token=abc failed'), /token=abc/);
  assert.deepEqual(
    componentNames(
      '\n    at LibraryPage (file:///app/index.js:1:2)\n    at div\n    at ScreenGuard (x)',
    ),
    ['LibraryPage', 'div', 'ScreenGuard'],
  );
  assert.equal(
    loggedAddress('https://up.codes/viewer/wyoming/ibc-2021/chapter/9/x?session=1#s903'),
    'up.codes/viewer/wyoming/ibc-2021/chapter/9/x',
  );
});

test('a saved pull’s checks are summarized as codes, counts and block IDs, never a warning’s words', () => {
  const report: VerifyReport = {
    status: 'verified_with_warnings',
    checks: {
      V1: { ok: true },
      V2: { ok: true },
      V9: { ok: true, skipped: true },
    } as VerifyReport['checks'],
    warnings: [
      { code: 'boundary_unconfirmed', message: 'Invented provision ends here', blockId: 'b12' },
      { code: 'boundary_unconfirmed', message: 'Invented provision again', blockId: 'b13' },
      { code: 'heuristic', message: 'visual_section_boundary' },
      { code: 'heuristic', message: 'Invented provision with spaces' },
    ],
    stats: { rawLines: 40, blocks: 38, gaps: 1, pdfPages: 3, images: 2 },
    layout: { tables: { b3: { scale: 0.8, landscape: false }, b4: { scale: 1, landscape: true } } },
    at: '2026-12-01T00:00:00.000Z',
    verifierVersion: 'verify@9',
  };
  const summary = verifySummary(report);
  assert.deepEqual(summary, {
    status: 'verified_with_warnings',
    skipped: ['V9'],
    warnings: { boundary_unconfirmed: 2, heuristic: 2 },
    blocks: { boundary_unconfirmed: ['b12', 'b13'] },
    heuristics: ['visual_section_boundary'],
    stats: { rawLines: 40, blocks: 38, gaps: 1, pdfPages: 3, images: 2 },
    layout: { tables: 2, scaled: 1, landscape: 1, whole: 0, smallest: 0.8 },
    verifier: 'verify@9',
  });
  assert.doesNotMatch(JSON.stringify(summary), /Invented/);
});

test('a job’s time is split into pacing, loading, scrolling, pictures, checking, Claude and the rest, which add up', () => {
  const line = (
    id: number,
    event: string,
    data: Record<string, unknown>,
    component = 'queue',
  ): LogLine => ({
    id,
    ts: '2026-12-01T10:00:0' + id + '.000Z',
    level: 'info',
    component,
    event,
    jobId: 'j1',
    data,
  });
  const lines = [
    line(1, 'job.started', { attempt: 1 }),
    line(2, 'page.load', { outcome: 'loaded', pacedMs: 1000, loadMs: 500 }, 'site'),
    line(3, 'page.scrolled', { complete: false, seconds: 2 }, 'site'),
    // Claude's own load is inside Claude's time.
    line(
      4,
      'page.load',
      { outcome: 'loaded', pacedMs: 9999, loadMs: 9999, during: 'claude_search' },
      'site',
    ),
    line(5, 'section_not_on_page', { confidence: 'guess' }, 'pull'),
    line(7, 'page.figures', { pictures: 3, tried: 3, kept: 3, ms: 700 }, 'site'),
    line(6, 'job.blocked', {
      reason: 'not_found',
      ms: 10_000,
      stages: { searching: 4000, extracting: 3000, claude_search: 2000, checking: 1000 },
    }),
  ];
  const t = timelines(lines).get('j1')!;
  assert.equal(t.runs, 1);
  assert.equal(t.pageLoads, 2);
  assert.equal(t.misses, 1);
  assert.equal(t.scrollsIncomplete, 1);
  const parts = breakdown(t);
  assert.deepEqual(parts, {
    total: 10_000,
    pacing: 1000,
    loading: 500,
    scrolling: 2000,
    pictures: 700,
    checking: 1000,
    claude: 2000,
    other: 2800,
  });
  assert.equal(duration(400), '0.4s');
  assert.equal(duration(12_400), '12s');
  assert.equal(duration(185_000), '3m 05s');
  assert.equal(duration(3_720_000), '1h 02m');
  assert.equal(duration(undefined), '–');
});

/** A capture of invented lines: a heading and paragraphs. */
function capture(t: Target, count = 12): Capture {
  const marker = 'Chapter ' + t.section;
  const rawLines = [
    marker + ' Invented Heading',
    ...Array.from({ length: count - 1 }, (_, i) => 'Invented provision number ' + (i + 1) + '.'),
  ];
  const tree: SectionTree = {
    schemaVersion: 1,
    meta: {
      codeTitle: 'Example Code ' + t.edition,
      headerLine: 'Example Code ' + t.edition,
      jurisdiction: t.jurisdiction,
      codeId: t.codeId,
      edition: t.edition,
      targetCanonical: t.section,
      scope: { kind: 'chapter' },
      pulledAt: now(),
      extractorVersion: 'reader@1',
      sourceUrl: 'https://up.codes/viewer/nevada/example-code/chapter/' + t.section + '/invented',
      heuristicsUsed: [],
    },
    blocks: rawLines.map((text, i) =>
      i
        ? { id: 'b' + i, type: 'paragraph', variant: 'body', text, spans: [], depth: 1 }
        : { id: 'b0', type: 'heading', marker, text: 'Invented Heading', spans: [], depth: 0 },
    ),
  };
  return { tree, rawLines, boundaryConfirmed: true };
}

type Render = NonNullable<ConstructorParameters<typeof Library>[3]>;
/** Writes plain files. Chapter 2's check warns, chapter 3's fails, as the real check might. */
const renderer: Render = async (input) => {
  await fs.mkdir(input.outputDir, { recursive: true });
  const section = input.identity.section;
  const report: VerifyReport = {
    status: section === '2' ? 'verified_with_warnings' : 'verified',
    checks: Object.fromEntries(
      ['V1', 'V2', 'V3', 'V4', 'V5', 'V6', 'V7', 'V8', 'V9'].map((id) => [id, { ok: true }]),
    ) as VerifyReport['checks'],
    warnings:
      section === '2'
        ? [{ code: 'boundary_unconfirmed', message: 'Invented provision ends nowhere', blockId: 'b11' }]
        : [],
    stats: { rawLines: input.rawLines.length, blocks: input.tree.blocks.length, gaps: 0, pdfPages: 2 },
    at: '2026-12-01T00:00:00.000Z',
    verifierVersion: 'test',
  };
  if (section === '3') {
    report.status = 'failed';
    report.checks.V2 = {
      ok: false,
      details: { page: 7, blockId: 'b0412', blockType: 'table', expected: 'letter', printed: 'U+002D' },
    };
    throw new VerificationError(report);
  }
  const files = {
    pdfPath: ['section.pdf', '%PDF ' + input.rawLines.join('\n')],
    docxPath: ['section.docx', input.rawLines.join('\n')],
    treePath: ['section.tree.json', JSON.stringify(input.tree)],
    rawPath: ['source-lines.json', JSON.stringify(input.rawLines)],
    reportPath: ['verification.json', JSON.stringify(report)],
  } as const;
  for (const [name, data] of Object.values(files))
    await fs.writeFile(path.join(input.outputDir, name), data);
  return {
    ...(Object.fromEntries(
      Object.entries(files).map(([key, [name]]) => [key, path.join(input.outputDir, name)]),
    ) as Record<keyof typeof files, string>),
    report,
  };
};

const target: Target = {
  jurisdiction: 'nevada',
  codeId: 'example-code',
  edition: '2024',
  section: '1',
  scope: 'chapter',
  textBasis: 'jurisdiction_adopted',
};

function run(t: TestContext) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codepull-diagnostics-'));
  const store = new Store(path.join(dir, 'app.db'), path.resolve('src/db/migrations'));
  t.after(() => {
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const library = new Library(store, path.join(dir, 'artifacts'), 'test', renderer);
  const saved: { replaced: boolean; textChanged: boolean; ms?: number }[] = [];
  library.onSaved = (staged, facts) => saved.push({ ...facts, ms: staged.ms });
  const accountId = store.addAccount('Engineering');
  store.setAccountStatus(accountId, 'ok');
  const log = createLog(store);
  const deps: SchedulerDeps = {
    store,
    library,
    pulls: {
      pull: async (request: {
        target: Target;
        jobId: string;
        onStage?: (stage: string, detail: string) => void;
      }) => {
        const t = request.target;
        // What the paced driver and the site module log for a pull's page.
        log(
          'site',
          'page.load',
          { outcome: 'loaded', status: 200, address: 'up.codes/viewer/x', pacedMs: 30, loadMs: 20 },
          { accountId, jobId: request.jobId },
        );
        await new Promise((resolve) => setTimeout(resolve, 60));
        request.onStage?.('extracting', 'Reading.');
        if (t.section === '4')
          throw new TypeError("Cannot read properties of undefined (reading 'pages')");
        request.onStage?.('checking', 'Checking.');
        const c = capture(t);
        const staged = await library.stage(c, t, accountId, 'Engineering', false, {});
        return { staged, capture: c, target: t, pageLoads: 1 };
      },
    } as unknown as SchedulerDeps['pulls'],
    pacing: { config: () => ({ activeWorkers: 1 }) } as unknown as SchedulerDeps['pacing'],
    catalog: { view: () => ({ chapters: [], outlines: [] }) } as unknown as SchedulerDeps['catalog'],
    adapter: () =>
      ({ parseViewerURL: () => null, resolveUrl: () => [] }) as unknown as ReturnType<
        SchedulerDeps['adapter']
      >,
    settings: () => store.settings(),
    loadedPage: () => '',
    userBrowsing: () => false,
    notify: () => {},
    changed: () => {},
    log,
    facts: errorFacts,
    sanitize: sanitizeError,
  };
  const scheduler = new Scheduler(deps);
  t.after(() => scheduler.stop());
  const plan: Plan = {
    id: randomUUID(),
    mode: 'quick',
    title: 'Project Zeta',
    request: 'Pull the chapters for the Zeta tower',
    status: 'draft',
    createdAt: now(),
    accountId,
    includeDocx: true,
    facts: [],
    questions: [],
    items: ['1', '2', '3', '4'].map((section) => ({
      ...target,
      section,
      id: randomUUID(),
      reason: 'Invented provision request',
      included: true,
      forceRefresh: true,
    })),
  };
  store.writeDraft(plan, true);
  store.approve(plan);
  return { store, scheduler, plan, saved, log };
}

test('a run’s export says how each pull ended, why, and where its time went, with no code text', async (t) => {
  const { store, scheduler, plan, saved, log } = run(t);
  scheduler.wake();
  const done = () =>
    store
      .jobs()
      .filter((j) => j.planId === plan.id && ['complete', 'blocked', 'failed'].includes(j.status));
  for (let i = 0; i < 500 && done().length < 4; i++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(done().length, 4, 'every pull ended');
  // Every saved pull is reported, wherever it came from, with how long its documents took.
  assert.equal(saved.length, 2);
  assert.ok(saved.every((s) => !s.replaced && !s.textChanged && typeof s.ms === 'number'));
  // A line from the screens' own error report, as the workspace writes it.
  log('screens', 'error', { where: 'screen', screen: 'Library', message: 'boom' }, {}, 'error');

  const files = diagnosticsFiles(store, {
    app: 'test',
    adapter: 'upcodes@test',
    platform: 'linux x64',
    settings: store.settings(),
    automation: { sitePaused: false, activeWorkers: 0 },
    keyStorage: 'test',
    startedAt: new Date(Date.now() - 65_000).toISOString(),
    upgradedFrom: '0.9.0',
  });
  assert.deepEqual(Object.keys(files).sort(), [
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
  for (const [name, content] of Object.entries(files))
    for (const words of PRIVATE) assert.ok(!content.includes(words), name + ' holds “' + words + '”');

  // Each line of the log is one JSON object, oldest first, its data read back.
  const lines = files['logs.jsonl']!.split('\n').map((l) => JSON.parse(l) as LogLine);
  assert.deepEqual(
    lines.map((l) => l.id),
    [...lines.map((l) => l.id)].sort((a, b) => a - b),
  );
  const jobs = store.jobs().filter((j) => j.planId === plan.id);
  for (const job of jobs) {
    const own = lines.filter((l) => l.jobId === job.id).map((l) => l.event);
    assert.ok(own.includes('job.started'), 'a start for ' + job.target.section);
    assert.ok(own.includes('job.stage'), 'a stage for ' + job.target.section);
  }

  const [record] = JSON.parse(files['runs.json']!) as {
    name: string;
    outcomes: Record<string, number>;
    reviewReasons: Record<string, number>;
    pageLoads: number;
    jobs: {
      unit: string;
      outcome: string;
      notes: string;
      time: ReturnType<typeof breakdown>;
    }[];
  }[];
  assert.equal(record!.name, 'Request · example-code 2024 (nevada)');
  assert.deepEqual(
    record!.jobs.map((j) => [j.unit, j.outcome]),
    [
      ['Chapter 1', 'Saved · verified'],
      ['Chapter 2', 'Saved · needs review'],
      ['Chapter 3', 'Stopped · verification_failed'],
      ['Chapter 4', 'Failed · TypeError'],
    ],
  );
  assert.deepEqual(record!.reviewReasons, { boundary_unconfirmed: 1 });
  assert.equal(record!.pageLoads, 4);
  assert.match(record!.jobs[1]!.notes, /boundary_unconfirmed/);
  assert.match(record!.jobs[2]!.notes, /V2 p7 b0412/);
  // An unexpected fault says where it was thrown: this file, not a user's folder.
  assert.match(record!.jobs[3]!.notes, /TypeError at .*test\/diagnostics\.test\.ts:\d+:\d+/);
  for (const job of record!.jobs) {
    const { total, ...parts } = job.time;
    assert.ok(total >= 60, job.unit + ' took its time');
    assert.equal(parts.pacing, 30);
    assert.equal(parts.loading, 20);
    assert.equal(
      Object.values(parts).reduce((a, b) => a + b, 0),
      total,
      job.unit + ': the parts add up to the whole',
    );
  }
  assert.ok(record!.jobs[0]!.time.checking > 0, 'making the documents is timed');

  const summary = files['SUMMARY.md']!;
  assert.match(summary, /^# CodePull diagnostics/);
  assert.match(summary, /Updated from 0\.9\.0/);
  assert.match(summary, /### Request · example-code 2024 \(nevada\)/);
  assert.match(summary, /\| 1 \| Chapter 1 \| Saved · verified \|/);
  assert.match(summary, /\| 3 \| Chapter 3 \| Stopped · verification_failed \|/);
  assert.match(summary, /Why pulls need review: boundary_unconfirmed/);
  assert.match(summary, /\| error \| screens\/error \| 1 \|/);
  assert.match(summary, /\| warn \| queue\/job.blocked · verification_failed \| 1 \|/);

  const pulls = JSON.parse(files['pulls.json']!) as { verify?: { status: string; warnings: object } }[];
  assert.equal(pulls.length, 2);
  assert.ok(pulls.some((p) => p.verify?.status === 'verified_with_warnings'));
  const queue = JSON.parse(files['queue.json']!) as { startedAt?: string; finishedAt?: string }[];
  assert.ok(queue.every((j) => j.startedAt && j.finishedAt));
  const environment = JSON.parse(files['environment.json']!) as Record<string, unknown>;
  assert.equal(environment.uptimeSeconds, 65);
  assert.ok(!JSON.stringify(environment.accounts).includes('label'));
});

test('a pull put back in the queue by a pause says so, with the time it had run', async (t) => {
  const { store, plan } = run(t);
  const log = createLog(store);
  // The scheduler's own line for a halted pull, as `job.requeued` writes it.
  const [job] = store.jobs().filter((j) => j.planId === plan.id);
  log('queue', 'job.started', { attempt: 1 }, { jobId: job!.id });
  log(
    'queue',
    'job.requeued',
    { why: 'halted', ms: 1500, stage: 'searching', stages: { searching: 1500 } },
    {
      jobId: job!.id,
    },
  );
  const t1 = timelines(logLines(store.logs())).get(job!.id)!;
  assert.deepEqual(t1.requeues, { halted: 1 });
  assert.equal(t1.ms, 1500);
});

test('a run with no end line is timed to the export, or to the restart that cut it off, and its parts still add up', () => {
  const at = (s: number) => new Date(Date.UTC(2026, 11, 1, 10, 0, s)).toISOString();
  let id = 0;
  const line = (s: number, event: string, data: Record<string, unknown>, jobId?: string): LogLine => ({
    id: ++id,
    ts: at(s),
    level: 'info',
    component: event === 'started' ? 'app' : event.startsWith('page.') ? 'site' : 'queue',
    event,
    ...(jobId && { jobId }),
    data,
  });
  const lines = [
    // Cut off by a crash: the app started again 20 seconds after it began, and it never ended.
    line(1, 'job.started', { attempt: 1 }, 'crashed'),
    line(9, 'page.load', { outcome: 'loaded', pacedMs: 6000, loadMs: 2000 }, 'crashed'),
    line(21, 'started', { version: 'test' }),
    // Still working when the export is made, 30 seconds after it started in this session.
    line(22, 'job.started', { attempt: 1 }, 'running'),
    line(32, 'page.load', { outcome: 'loaded', pacedMs: 8000, loadMs: 2000 }, 'running'),
    line(34, 'job.stage', { from: 'searching', to: 'extracting', ms: 12_000 }, 'running'),
  ];
  const times = timelines(lines, new Date(at(52)));
  const running = times.get('running')!;
  assert.equal(running.unfinished, 'running');
  assert.equal(running.ms, 30_000);
  assert.deepEqual(running.stages, { searching: 12_000, extracting: 18_000 });
  const crashed = times.get('crashed')!;
  assert.equal(crashed.unfinished, 'interrupted');
  assert.equal(crashed.ms, 20_000);
  for (const t of [running, crashed]) {
    const { total, ...parts } = breakdown(t);
    assert.equal(
      Object.values(parts).reduce((a, b) => a + b, 0),
      total,
      'the parts add up to the whole',
    );
    assert.ok(parts.pacing + parts.loading <= total, 'no part is larger than the whole');
  }
});
