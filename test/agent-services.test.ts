// The services behind Claude's tools, on a real store with the site module's own address rules.
// Nothing here loads a page: the pull service is a recorder.
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ServiceError, type CallCtx, type RunRecord } from '../src/agent/services';
import { executeTool } from '../src/agent/tools';
import { RUN_FACTS_PREFIX, Store } from '../src/db/store';
import { createAgentServices, type AgentServiceDeps } from '../src/main/agent-services';
import { ShorterCapture } from '../src/main/library';
import type { Plan, PlanItem, Target } from '../src/shared/bridge';
import type { ProjectFacts } from '../src/shared/project-facts';
import { plan as planSchema } from '../src/shared/validation';
import { Catalog } from '../src/sites/catalog';
import { getSiteAdapter } from '../src/sites/registry';

const CODE = 'ca-electric-code-2022';
const notes = 'A three-story office in Sacramento with an electric fire pump.';

interface PullCall {
  target: Target;
  sourceUrl?: string;
}
function world(t: TestContext) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codepull-services-'));
  const store = new Store(path.join(dir, 'workspace.sqlite'), path.resolve('src/db/migrations'));
  t.after(() => {
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const accountId = store.addAccount('Work');
  store.setAccountStatus(accountId, 'ok');
  const pulled: PullCall[] = [];
  const opened: PullCall[] = [];
  const pulls = {
    async pull(request: PullCall) {
      pulled.push({ target: request.target, sourceUrl: request.sourceUrl });
      const staged = {
        id: 'candidate-' + pulled.length,
        target: request.target,
        report: { status: 'verified', warnings: [], checks: {} },
        capture: {
          tree: {
            blocks: [],
            meta: { sourceUrl: 'page', pulledAt: '2026-11-30T10:00:00.000Z', headerLine: 'Header' },
          },
        },
      };
      return { staged, capture: staged.capture, target: request.target, pageLoads: 1 };
    },
    async identify(_account: string, target: Target, options: { sourceUrl?: string }) {
      opened.push({ target, sourceUrl: options.sourceUrl });
      return {
        sourceUrl: 'page',
        jurisdiction: target.jurisdiction,
        codeId: target.codeId,
        edition: target.edition,
        title: 'Sample code',
        adoptionStatus: 'unknown',
        outline: [],
        sectionFound: true,
      };
    },
  };
  // What the library does with a capture Claude asks to save. A test replaces `commit`.
  const library = {
    discard: async () => {},
    commit: (): string => {
      throw Error('No commit was expected.');
    },
  };
  /** A new set of services over the same store, as after a restart. */
  const start = () =>
    createAgentServices({
      store,
      library,
      catalog: new Catalog(store),
      pulls,
      adapter: getSiteAdapter('upcodes'),
      settings: () => store.settings(),
      blockAccount: () => {},
      wake: () => {},
      changed: () => {},
      requestText: (runId: string) => store.runs.get(runId)?.request ?? '',
      halted: () => undefined,
      userBrowsing: () => false,
    } as unknown as AgentServiceDeps);
  /** A run as the runtime records it. */
  const run = (status: RunRecord['status'], kind: RunRecord['kind'] = 'project_plan') => {
    const record: RunRecord = {
      id: randomUUID(),
      kind,
      status,
      request: notes,
      model: 'a-model',
      messages: [],
      log: [],
      result: { pullIds: [], jobIds: [] },
      options: { accountId, includeDocx: false, forceRefresh: false },
      usage: { iterations: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, estCostUsd: 0 },
      promptHash: '',
      createdAt: '2026-11-30T10:00:00.000Z',
      updatedAt: '2026-11-30T10:00:00.000Z',
    };
    store.runs.create(record);
    return record.id;
  };
  const ctx = (
    runId: string,
    kind: CallCtx['kind'] = 'project_plan',
    options: Partial<CallCtx['options']> = {},
  ): CallCtx => ({
    runId,
    kind,
    signal: new AbortController().signal,
    options: { accountId, includeDocx: false, forceRefresh: false, ...options },
    progress: () => {},
  });
  return { store, accountId, start, run, ctx, pulled, opened, library };
}
const claudeItem = (section: string, patch: object = {}) => ({
  code_name: 'CEC',
  edition: '2022',
  jurisdiction: 'california',
  section,
  reason: 'Fire pump power, per the notes.',
  ...patch,
});
const userItem = (section: string, patch: Partial<PlanItem> = {}): PlanItem => ({
  id: randomUUID(),
  jurisdiction: 'california',
  codeId: CODE,
  edition: '2022',
  section,
  scope: 'section',
  textBasis: 'jurisdiction_adopted',
  reason: 'I need this one too.',
  included: true,
  forceRefresh: false,
  origin: 'user',
  ...patch,
});
const sectionsOf = (plan: Plan) => plan.items.map((i) => i.section);

test('a re-plan keeps what the user added to the draft, after Claude’s own items', async (t) => {
  const w = world(t);
  const agent = w.start();
  const first = w.run('running');
  const drafted = agent.services.planPulls(
    { title: 'Office', items: [claudeItem('695.3'), claudeItem('695.4')] },
    w.ctx(first),
  );
  assert.equal(drafted.accepted, 2);
  assert.equal(drafted.carried_over, 0);

  // On the review screen: two sections added by hand, one of them unticked, a cross-reference
  // ticked, and one of Claude's items unticked. Then Save draft.
  const draft = w.store.plan(drafted.plan_id);
  const added = userItem('700.12');
  const unticked = userItem('701.3', { included: false });
  const reference = userItem('695.6', { origin: 'xref', reason: 'Referenced by § 695.4.' });
  const edited: Plan = {
    ...draft,
    items: [
      ...draft.items.map((i) => (i.section === '695.4' ? { ...i, included: false } : i)),
      added,
      unticked,
      reference,
    ],
  };
  w.store.tx(() => w.store.writeDraft(planSchema.parse(edited) as Plan));

  // Re-plan: a new run, seeded with the draft, and Claude lists 695.6 itself this time.
  const second = w.run('running');
  agent.seedPlan(second, drafted.plan_id);
  const again = agent.services.planPulls(
    { title: 'Office, revised', items: [claudeItem('695.3'), claudeItem('695.6'), claudeItem('695.7')] },
    w.ctx(second),
  );
  assert.equal(again.plan_id, drafted.plan_id, 'the draft is replaced, not doubled');
  assert.equal(again.accepted, 3);
  // 695.6 is Claude's now, so two of the user's three are carried.
  assert.equal(again.carried_over, 2);
  assert.equal(again.not_carried_over, undefined);
  assert.deepEqual(
    again.items.map((i) => i.section),
    ['695.3', '695.6', '695.7'],
    'the result lists Claude’s own items',
  );

  const plan = w.store.plan(drafted.plan_id);
  assert.deepEqual(sectionsOf(plan), ['695.3', '695.6', '695.7', '700.12', '701.3']);
  assert.equal(new Set(sectionsOf(plan)).size, plan.items.length, 'no target twice');
  const kept = (section: string) => plan.items.find((i) => i.section === section)!;
  // The user's own items are the same items: their ID, their reason and whether they are ticked.
  assert.equal(kept('700.12').id, added.id);
  assert.equal(kept('700.12').origin, 'user');
  assert.equal(kept('700.12').included, true);
  assert.equal(kept('700.12').reason, 'I need this one too.');
  assert.equal(kept('701.3').id, unticked.id);
  assert.equal(kept('701.3').included, false);
  // What Claude listed is Claude's, and a section it dropped is gone with its tick.
  assert.equal(kept('695.6').origin, 'agent_suggestion');
  assert.equal(
    plan.items.some((i) => i.section === '695.4'),
    false,
  );

  // Called again in the same run, as Claude does to fix rejected items: nothing is lost or doubled.
  const third = agent.services.planPulls(
    { title: 'Office, revised', items: [claudeItem('695.3')] },
    w.ctx(second),
  );
  assert.equal(third.carried_over, 2);
  assert.deepEqual(sectionsOf(w.store.plan(drafted.plan_id)), ['695.3', '700.12', '701.3']);
  await agent.dispose();
});

test('a re-plan keeps a title the user typed, and follows Claude’s when the title was left alone', async (t) => {
  const w = world(t);
  const agent = w.start();
  const replan = (title: string, planId?: string) => {
    const run = w.run('running');
    if (planId) agent.seedPlan(run, planId);
    return agent.services.planPulls({ title, items: [claudeItem('695.3')] }, w.ctx(run));
  };
  const first = replan('Office');
  const id = first.plan_id;
  assert.equal(w.store.plan(id).title, 'Office');
  assert.equal(first.title_kept, undefined);

  // A title nobody touched follows Claude's new one: the corrections may have changed the project.
  const second = replan('Office, revised', id);
  assert.equal(second.plan_id, id);
  assert.equal(w.store.plan(id).title, 'Office, revised');
  assert.equal(second.title_kept, undefined);

  // On the review screen the user types a title of their own, then Save draft.
  const retitle = (title: string) =>
    w.store.tx(() => w.store.writeDraft(planSchema.parse({ ...w.store.plan(id), title }) as Plan));
  retitle('DC-14 fire protection');
  const third = replan('Office, third draft', id);
  assert.equal(w.store.plan(id).title, 'DC-14 fire protection', 'the user’s title is kept');
  assert.equal(third.title_kept, true, 'and Claude is told');
  // It stays theirs through every later re-plan, not only the first.
  const fourth = replan('Office, fourth draft', id);
  assert.equal(w.store.plan(id).title, 'DC-14 fire protection');
  assert.equal(fourth.title_kept, true);

  // Set back to the title Claude last gave, it is nobody's edit any more.
  retitle('Office, fourth draft');
  const fifth = replan('Office, fifth draft', id);
  assert.equal(w.store.plan(id).title, 'Office, fifth draft');
  assert.equal(fifth.title_kept, undefined);

  // A draft from before the app recorded what Claude called it: the title there may be the
  // user's, so it is kept.
  w.store.run('DELETE FROM projects WHERE id=?', id);
  const sixth = replan('Office, sixth draft', id);
  assert.equal(w.store.plan(id).title, 'Office, fifth draft');
  assert.equal(sixth.title_kept, true);
  // From then on what Claude gave is on record again.
  assert.equal(
    String(w.store.one('SELECT name FROM projects WHERE id=?', id)!.name),
    'Office, sixth draft',
  );
});
test('the user’s own items are not counted against what Claude may draft, only against the most a plan may hold', async (t) => {
  const w = world(t);
  w.store.set('preferences', { ...w.store.settings(), budgets: { maxPlanItems: 2 } });
  const agent = w.start();
  const first = w.run('running');
  const drafted = agent.services.planPulls(
    { title: 'Office', items: [claudeItem('695.3'), claudeItem('695.4'), claudeItem('695.5')] },
    w.ctx(first),
  );
  assert.equal(drafted.accepted, 2);
  assert.equal(drafted.rejected[0]?.code, 'over_cap');

  const draft = w.store.plan(drafted.plan_id);
  // Sixty sections added by hand: more than one plan may hold beside Claude's two.
  const own = Array.from({ length: 60 }, (_, i) => userItem('700.' + (i + 1)));
  w.store.tx(() => w.store.writeDraft({ ...draft, items: [...draft.items, ...own] }));

  const second = w.run('running');
  agent.seedPlan(second, drafted.plan_id);
  const again = agent.services.planPulls(
    { title: 'Office', items: [claudeItem('695.3'), claudeItem('695.4')] },
    w.ctx(second),
  );
  assert.equal(again.accepted, 2, 'Claude’s limit is Claude’s');
  assert.equal(again.carried_over, 58);
  assert.equal(again.not_carried_over, 2);
  assert.equal(w.store.plan(drafted.plan_id).items.length, 60);
  await agent.dispose();
});

test('naming a ref’s own chapter or article keeps its scope; a section inside it narrows the pull', async (t) => {
  const w = world(t);
  const agent = w.start();
  const run = w.run('running', 'fallback_nav');
  const ctx = w.ctx(run, 'fallback_nav', { forceRefresh: true });
  const refFor = (section: string, kind: 'chapter' | 'article') =>
    agent.services.resolveCode({
      code_name: 'CEC',
      edition: '2022',
      jurisdiction: 'california',
      section,
      scope: { kind },
    }).candidates[0]!.ref;

  // The queue's search is told "call get_section naming section 6" for a job that is Chapter 6.
  const chapter = refFor('6', 'chapter');
  await agent.services.getSection({ account_id: w.accountId, ref: chapter, section: '6' }, ctx);
  assert.deepEqual(
    w.pulled.map((p) => [p.target.section, p.target.scope]),
    [['6', 'chapter']],
  );
  const article = refFor('695', 'article');
  await agent.services.getSection({ account_id: w.accountId, ref: article, section: '695' }, ctx);
  assert.deepEqual([w.pulled[1]!.target.section, w.pulled[1]!.target.scope], ['695', 'article']);

  // A section inside the article is a narrower pull, as before.
  await agent.services.getSection({ account_id: w.accountId, ref: article, section: '695.3' }, ctx);
  assert.deepEqual([w.pulled[2]!.target.section, w.pulled[2]!.target.scope], ['695.3', 'section']);
  await agent.services.getSection({ account_id: w.accountId, ref: article, section: '695.4(B)' }, ctx);
  assert.deepEqual([w.pulled[3]!.target.section, w.pulled[3]!.target.scope], ['695.4(B)', 'subsection']);
  // A scope given outright still decides.
  await agent.services.getSection(
    { account_id: w.accountId, ref: chapter, section: '6', scope: { kind: 'section' } },
    ctx,
  );
  assert.deepEqual([w.pulled[4]!.target.section, w.pulled[4]!.target.scope], ['6', 'section']);
  await assert.rejects(
    agent.services.getSection({ account_id: w.accountId, ref: chapter, section: 'not a number' }, ctx),
    /Give a section number/,
  );
  await agent.dispose();
});

test('a chapter found by search keeps its own address unless that is no designation', async (t) => {
  const w = world(t);
  const agent = w.start();
  const run = w.run('running', 'fallback_nav');
  const ctx = w.ctx(run, 'fallback_nav', { forceRefresh: true });
  new Catalog(w.store).saveToc('upcodes', 'california', CODE, [
    { n: '8', slug: 'sample-wiring', title: 'Chapter 8 Sample Wiring' },
    { n: '8b', slug: 'sample-wiring-continued', title: 'Chapter 8 Sample Wiring Continued' },
    { n: 'appendix-a', slug: 'sample-appendix', title: 'Appendix A Sample Appendix' },
  ]);
  const hits = await agent.services.siteSearch(
    { site_id: 'upcodes', jurisdiction: 'california', code_id: CODE, query: 'continued appendix' },
    ctx,
  );
  for (const hit of hits.filter((h) => h.kind === 'chapter'))
    await agent.services.getSection({ account_id: w.accountId, ref: hit.ref }, ctx);
  assert.deepEqual(
    w.pulled.map((p) => [p.target.section, p.target.scope, p.sourceUrl?.split('/chapter/')[1]]).sort(),
    [
      ['8b', 'chapter', '8b/sample-wiring-continued'],
      ['A', 'chapter', 'appendix-a/sample-appendix'],
    ],
    'a continuation page is never taken for the page before it; an appendix is pulled by its letter',
  );
  await agent.dispose();
});
test('the page the user gave with a request is tried first for a ref of that code, and only that code', async (t) => {
  const w = world(t);
  const agent = w.start();
  const run = w.run('running', 'request');
  const page = 'https://up.codes/viewer/california/' + CODE + '/chapter/6/special-equipment';
  const ref = agent.services.resolveCode({
    code_name: 'CEC',
    edition: '2022',
    jurisdiction: 'california',
    section: '695.3',
  }).candidates[0]!.ref;

  // Without one, the ref has no page and none is passed on.
  await agent.services.openPage({ account_id: w.accountId, ref }, w.ctx(run, 'request'));
  await agent.services.getSection({ account_id: w.accountId, ref }, w.ctx(run, 'request'));
  assert.equal(w.opened[0]!.sourceUrl, undefined);
  assert.equal(w.pulled[0]!.sourceUrl, undefined);

  // With one: both tools hand it to the pull service, which checks and rebuilds it as it does
  // every address.
  const given = w.ctx(run, 'request', { sourceUrl: page + '#695.3' });
  await agent.services.openPage({ account_id: w.accountId, ref }, given);
  await agent.services.getSection({ account_id: w.accountId, ref, force_refresh: true }, given);
  assert.equal(w.opened[1]!.sourceUrl, page + '#695.3');
  assert.equal(w.pulled[1]!.sourceUrl, page + '#695.3');

  // A page of another code says nothing about this one.
  const other = w.ctx(run, 'request', {
    sourceUrl: 'https://up.codes/viewer/california/ca-building-code-2022/chapter/9/fire-protection',
  });
  await agent.services.getSection({ account_id: w.accountId, ref, force_refresh: true }, other);
  assert.equal(w.pulled[2]!.sourceUrl, undefined);
  // Neither does the code's front page, or an address app code may not load. The bridge refuses
  // these before a run starts; the services do not rely on that.
  for (const sourceUrl of [
    'https://up.codes/viewer/california/' + CODE,
    'https://up.codes/pricing',
    'https://example.test/viewer/california/' + CODE + '/chapter/6/special-equipment',
    'not an address',
  ]) {
    await agent.services.getSection(
      { account_id: w.accountId, ref, force_refresh: true },
      w.ctx(run, 'request', { sourceUrl }),
    );
    assert.equal(w.pulled.at(-1)!.sourceUrl, undefined, sourceUrl);
  }

  // A section queued for the paced worker carries the page too.
  const queued = agent.services.enqueue(
    { single: { ref, account_id: w.accountId, force_refresh: true } },
    given,
  );
  assert.equal(queued.job_ids.length, 1);
  const job = w.store.jobs().find((j) => j.id === queued.job_ids[0])!;
  assert.equal(w.store.plan(job.planId).items[0]!.sourceUrl, page + '#695.3');
  await agent.dispose();
});

const facts: ProjectFacts = {
  location: {
    city: { id: 'f-city', value: 'Sacramento', source_quote: 'Sacramento', confidence: 'stated' },
  },
  adopted_codes: [],
  occupancy: {},
  building: {
    stories: { id: 'f-stories', value: 3, source_quote: 'three-story', confidence: 'stated' },
  },
  fire_protection: {
    fire_pump: {
      id: 'f-pump',
      value: { present: true, driver: 'electric' },
      source_quote: 'electric fire pump',
      confidence: 'stated',
    },
  },
  electrical: {},
  hazardous: {},
  other: [],
  open_questions: [],
};

test('a plan run that waits across a restart keeps its facts and its draft', async (t) => {
  const w = world(t);
  const before = w.start();
  const waiting = w.run('awaiting_user');
  const key = RUN_FACTS_PREFIX + waiting;
  assert.equal(key, 'run_facts:' + waiting);

  const recorded = before.services.recordProjectFacts(facts, w.ctx(waiting));
  assert.deepEqual(recorded.fact_ids, ['f-city', 'f-stories', 'f-pump']);
  assert.equal(w.store.get<unknown>(key, null) !== null, true, 'kept in the store at once');
  const drafted = before.services.planPulls(
    { title: 'Office', items: [claudeItem('695.3', { evidence_fact_ids: ['f-pump'] })] },
    w.ctx(waiting),
  );
  // Claude then asked a question, and the app was closed before it was answered.
  await before.dispose();

  const after = w.start();
  const again = after.services.planPulls(
    {
      title: 'Office',
      items: [
        claudeItem('695.3', { evidence_fact_ids: ['f-pump'] }),
        claudeItem('695.4', { evidence_fact_ids: ['f-pump', 'f-made-up'] }),
      ],
    },
    w.ctx(waiting),
  );
  assert.equal(again.plan_id, drafted.plan_id, 'the same draft, not a second plan');
  assert.equal(w.store.plans().length, 1);
  const plan = w.store.plan(again.plan_id);
  // The review screen still has the facts table, and each item still names its fact.
  assert.deepEqual(
    plan.facts.map((f) => [f.id, f.value, f.confidence]),
    [
      ['f-city', 'Sacramento', 'stated'],
      ['f-stories', '3', 'stated'],
      ['f-pump', 'Present: Yes; Driver: electric', 'stated'],
    ],
  );
  assert.deepEqual(
    plan.items.map((i) => [i.section, i.origin, i.factIds]),
    [
      ['695.3', 'project_fact', ['f-pump']],
      ['695.4', 'project_fact', ['f-pump']],
    ],
  );

  // When the run ends, nothing it gathered is kept.
  after.forgetRun(waiting);
  assert.equal(w.store.get<unknown>(key, null), null);
  await after.dispose();
});

test('what an ended run gathered is not kept, and a stored value that does not fit is ignored', async (t) => {
  const w = world(t);
  const before = w.start();
  const interrupted = w.run('running');
  const finished = w.run('failed');
  const waiting = w.run('awaiting_user');
  for (const id of [interrupted, finished, waiting])
    before.services.recordProjectFacts(facts, w.ctx(id));
  // A key whose run is unknown, and one whose value another version wrote differently.
  w.store.set(RUN_FACTS_PREFIX + 'no-such-run', { facts: null });
  const odd = w.run('awaiting_user');
  w.store.set(RUN_FACTS_PREFIX + odd, { facts: { structured: 'not facts', rows: 7 }, planId: 12 });
  await before.dispose();

  // At the next start only the runs that still wait for an answer keep theirs.
  const after = w.start();
  const kept = (id: string) => w.store.get<unknown>(RUN_FACTS_PREFIX + id, null) !== null;
  assert.deepEqual([interrupted, finished, 'no-such-run', waiting, odd].map(kept), [
    false,
    false,
    false,
    true,
    true,
  ]);
  // The value that does not fit is treated as not there: the plan is drafted without facts.
  const drafted = after.services.planPulls(
    { title: 'Office', items: [claudeItem('695.3', { evidence_fact_ids: ['f-pump'] })] },
    w.ctx(odd),
  );
  assert.deepEqual(w.store.plan(drafted.plan_id).facts, []);
  // Other settings are untouched by any of this.
  assert.equal(w.store.settings().budgets.maxPlanItems, 60);
  await after.dispose();
});

test('a capture the library refuses to save is a block with its reason, not a fault inside the app', async (t) => {
  const w = world(t);
  const agent = w.start();
  const run = w.run('running', 'request');
  const ctx = w.ctx(run, 'request');
  const ref = agent.services.resolveCode({
    code_name: 'CEC',
    edition: '2022',
    jurisdiction: 'california',
    section: '695.3',
  }).candidates[0]!.ref;
  const read = async () =>
    (await agent.services.getSection({ account_id: w.accountId, ref, force_refresh: true }, ctx))
      .candidate_id!;

  // The page gave far less text than the saved pull of the same section holds.
  const refusal = new ShorterCapture(3, 40, { section: '695.3', scope: 'section' });
  w.library.commit = () => {
    throw refusal;
  };
  const first = await read();
  await assert.rejects(agent.services.savePull({ candidate_id: first }, ctx), (error) => {
    assert.ok(error instanceof ServiceError);
    assert.equal(error.code, 'blocked');
    assert.equal(error.message, refusal.message);
    assert.deepEqual(error.detail, { blocked_reason: 'layout_changed' });
    assert.equal(error.retryable, false);
    return true;
  });
  // The library removed the staged files, so the candidate is gone: it cannot be saved or rendered.
  await assert.rejects(
    agent.services.savePull({ candidate_id: first }, ctx),
    /Unknown or expired candidate/,
  );
  assert.throws(() => agent.services.verify({ candidate_id: first }), /Unknown or expired candidate/);

  // What Claude is told: a block it reports with the reason, as the system prompt asks.
  const second = await read();
  const told = await executeTool(
    'request',
    'save_pull',
    { candidate_id: second, identity_confirmed: true },
    {
      services: agent.services,
      call: ctx,
      settings: w.store.settings(),
      account: { current: () => w.accountId, set: () => {} },
    },
  );
  assert.deepEqual(told.result, {
    ok: false,
    error: {
      code: 'blocked',
      message: refusal.message,
      retryable: false,
      detail: { blocked_reason: 'layout_changed' },
    },
  });
  assert.match(refusal.message, /The saved pull was kept/);

  // Any other failure of the commit is still a failure: the candidate stays for another try.
  w.library.commit = () => {
    throw Error('disk full');
  };
  const third = await read();
  await assert.rejects(agent.services.savePull({ candidate_id: third }, ctx), (error) => {
    assert.ok(!(error instanceof ServiceError));
    assert.match(String(error), /disk full/);
    return true;
  });
  assert.equal(agent.services.verify({ candidate_id: third }).id, third);
  await agent.dispose();
});
