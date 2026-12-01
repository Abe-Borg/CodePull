import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Store, now } from '../src/db/store';
import { expandReferences, knownReferences } from '../src/db/xrefs';
import { findCrossReferences, loadReference, type SectionTree } from '../src/document';
import type { Plan, PlanItem } from '../src/shared/bridge';

const source = loadReference(path.resolve('reference'));
test('findCrossReferences separates same-code citations, externally attributed clauses, standards and extract locators', async () => {
  const { tree } = await source;
  const refs = findCrossReferences(tree);
  assert.ok(refs.some((r) => r.kind === 'extract' && !r.sameCode && r.raw === '[12:4.2(1)]'));
  assert.ok(refs.some((r) => r.kind === 'external' && r.raw === 'ISO 8601'));
  assert.ok(refs.some((r) => r.canonical === '1.2.3' && !r.sameCode));
  for (const expected of ['200.2(2)', '211.1(B)(2)(a)', '220.3', '215.8(C)(1)', '301.4(A)(3)(a)(2)']) {
    assert.ok(
      refs.some((r) => r.sameCode && r.canonical === expected),
      expected,
    );
  }
});

function projectDraft(store: Store, accountId: string, mode: Plan['mode'] = 'project') {
  const item: PlanItem = {
    id: randomUUID(),
    section: '100.1',
    scope: 'section',
    jurisdiction: 'california',
    codeId: 'demo-2025',
    edition: '2025',
    textBasis: 'jurisdiction_adopted',
    reason: 'Project equipment',
    included: true,
    forceRefresh: false,
  };
  const plan: Plan = {
    id: randomUUID(),
    mode,
    title: 'Demo',
    accountId,
    createdAt: now(),
    includeDocx: true,
    status: 'draft',
    items: [item],
    request: 'Request',
    facts: [],
    questions: [],
    // These drafts start with cross-reference following switched off.
    maxXrefDepth: 0,
  };
  store.writeDraft(plan, true);
  return { item, plan };
}
function project(store: Store, accountId: string, mode: Plan['mode'] = 'project') {
  const { item, plan } = projectDraft(store, accountId, mode);
  plan.maxXrefDepth = 1;
  store.approve(plan);
  const job = store.jobs().find((job) => job.itemId === item.id)!;
  store.finish(job.id, 'complete', 'Verified.');
  return { item, plan };
}
test('project review previews cached article scope, queues selected targets and preserves exclusions on refresh', async () => {
  const db = new Store(':memory:', path.resolve('src/db/migrations'));
  try {
    const account = db.addAccount('A');
    const { item, plan } = projectDraft(db, account);
    const makeTree = async (text: string) => {
      const tree = await evidence();
      return {
        ...tree,
        blocks: [
          {
            id: 'h',
            type: 'heading' as const,
            depth: 0,
            marker: item.section,
            text: 'Example section',
            spans: [],
          },
          { id: 'p', type: 'paragraph' as const, depth: 0, variant: 'body' as const, text, spans: [] },
        ],
      };
    };
    const before = await makeTree('See Article 430, Article 430 and 100.1(A).');
    db.saveResult({
      tree: before,
      rawLines: ['See Article 430.'],
      isSample: false,
      accountId: account,
      accountLabel: 'A',
      artifacts: [],
      report: { status: 'verified', warnings: [] },
      id: randomUUID(),
      appVersion: 'test',
      target: item,
    });
    const [article, ...other] = knownReferences(db, plan.items);
    assert.equal(other.length, 0);
    assert.equal(article!.fromSection, item.section);
    assert.equal(article!.target.scope, 'article');
    assert.equal(article!.target.section, '430');
    assert.equal(db.plan(plan.id).maxXrefDepth, 0);
    db.approve(plan);
    assert.deepEqual(
      db.plan(plan.id).items.map((i) => i.section),
      ['100.1'],
    );
    assert.equal(db.jobs()[0]!.fromCache, true);
    const { plan: include } = projectDraft(db, account);
    include.items.push({
      ...article!.target,
      id: randomUUID(),
      included: true,
      forceRefresh: false,
      reason: 'Include the cited article.',
    });
    db.approve(include);
    assert.deepEqual(
      db.plan(include.id).items.map((i) => i.section),
      ['100.1', '430'],
    );

    const { plan: refresh, item: refreshing } = projectDraft(db, account);
    refreshing.forceRefresh = true;
    refresh.maxXrefDepth = 1;
    refresh.maxXrefTotal = 2;
    db.approve(refresh);
    assert.deepEqual(db.plan(refresh.id).reviewedReferenceKeys, [article!.key]);
    const capture = await makeTree('See Article 430 and 300.2.');
    const job = db.jobs().find((row) => row.itemId === refreshing.id)!;
    db.tx(() => {
      db.finish(job.id, 'complete', 'Captured.');
      expandReferences(db, refreshing.id, capture);
    });
    assert.deepEqual(
      db.plan(refresh.id).items.map((i) => i.section),
      ['100.1', '300.2'],
    );
    const ordinary = projectDraft(db, account);
    ordinary.item.forceRefresh = true;
    db.approve(ordinary.plan);
    db.finish(db.jobs().find((row) => row.itemId === ordinary.item.id)!.id, 'complete', 'Captured.');
    db.tx(() => expandReferences(db, ordinary.item.id, capture));
    assert.deepEqual(
      db.plan(ordinary.plan.id).items.map((i) => i.section),
      ['100.1'],
    );
  } finally {
    db.db.close();
  }
});
async function evidence(): Promise<SectionTree> {
  const { tree } = await source;
  return {
    ...tree,
    meta: { ...tree.meta, targetCanonical: '100.1' },
    blocks: [
      {
        id: 'b1',
        type: 'paragraph',
        variant: 'body',
        depth: 0,
        text: 'Refer to 201.1, 202.1, 203.1, 204.1, 205.1, 206.1, 207.1, 202.1 and [20:999.44].',
        spans: [],
      },
    ],
  };
}
test('project expansion pins the account, caps and deduplicates children across retries and projects', async () => {
  const db = new Store(':memory:', path.resolve('src/db/migrations'));
  try {
    const account = db.addAccount('A');
    db.addAccount('B');
    const data = await evidence(),
      first = project(db, account);
    const expand = (id: string) => db.tx(() => expandReferences(db, id, data));
    expand(first.item.id);
    expand(first.item.id);
    const children = db.all('SELECT * FROM pull_items WHERE parent_item_id=?', first.item.id);
    assert.equal(children.length, 5);
    assert.ok(children.every((c) => c.account_id === account && c.xref_depth === 1));
    assert.equal(db.plan(first.plan.id).status, 'approved');
    const second = project(db, account);
    expand(second.item.id);
    assert.equal(db.one("SELECT COUNT(*) n FROM queue_jobs WHERE status='queued'")!.n, 5);
    const childJob = db.jobs().find((j) => j.itemId === children[0]!.id)!;
    assert.equal(childJob.maxAttempts, 3, 'a cross-reference gets as many tries as an approved pull');
    db.finish(childJob.id, 'complete', 'Verified.');
    expand(String(children[0]!.id));
    assert.equal(
      db.one('SELECT COUNT(*) n FROM pull_items WHERE parent_item_id=?', String(children[0]!.id))!.n,
      0,
    );
    const quick = project(db, account, 'quick');
    expand(quick.item.id);
    assert.equal(db.plan(quick.plan.id).items.length, 1);
  } finally {
    db.db.close();
  }
});
test('disabled and capped project expansion respects configuration and reuses verified targets', async () => {
  const db = new Store(':memory:', path.resolve('src/db/migrations'));
  try {
    const account = db.addAccount('A'),
      first = project(db, account),
      data = await evidence();
    const configure = (p: Record<string, number>) =>
      db.run(
        'UPDATE plans SET settings_json=? WHERE id=?',
        JSON.stringify({ accountId: account, includeDocx: true, ...p }),
        first.plan.id,
      );
    const expand = () => db.tx(() => expandReferences(db, first.item.id, data));
    configure({ maxXrefDepth: 0 });
    expand();
    assert.equal(db.plan(first.plan.id).items.length, 1);
    configure({ maxXrefTotal: 2 });
    db.set('preferences', { maxItems: 2 });
    const id = randomUUID(),
      target = { ...first.item, section: '201.1' };
    db.tx(() =>
      db.saveResult({
        tree: data,
        rawLines: ['201.1'],
        isSample: false,
        accountId: account,
        accountLabel: 'A',
        artifacts: [],
        report: { status: 'verified', warnings: [] },
        id,
        appVersion: 'test',
        target,
      }),
    );
    expand();
    const children = db.all('SELECT * FROM pull_items WHERE parent_item_id=?', first.item.id);
    assert.equal(children.length, 2);
    assert.equal(children[0]!.resolved_pull_id, id);
    assert.equal(children[0]!.satisfied_from_cache, 1);
  } finally {
    db.db.close();
  }
});

test('opt-in depth two expands a cached child and observes the total cap across generations', async () => {
  const db = new Store(':memory:', path.resolve('src/db/migrations'));
  try {
    const account = db.addAccount('A'),
      first = project(db, account);
    db.run(
      'UPDATE plans SET settings_json=? WHERE id=?',
      JSON.stringify({ accountId: account, includeDocx: true, maxXrefDepth: 2, maxXrefTotal: 2 }),
      first.plan.id,
    );
    const { tree } = await source;
    const cachedTree: SectionTree = {
      ...tree,
      meta: { ...tree.meta, targetCanonical: '201.1' },
      blocks: [
        { id: 'h', type: 'heading', depth: 0, marker: '201.1', text: 'Cached', spans: [] },
        {
          id: 'p',
          type: 'paragraph',
          depth: 0,
          variant: 'body',
          text: 'See 301.1 and 302.1.',
          spans: [],
        },
      ],
    };
    const rootTree: SectionTree = {
      ...tree,
      meta: { ...tree.meta, targetCanonical: '100.1' },
      blocks: [{ id: 'p', type: 'paragraph', depth: 0, variant: 'body', text: 'See 201.1.', spans: [] }],
    };
    db.tx(() =>
      db.saveResult({
        tree: cachedTree,
        rawLines: ['201.1 Cached', 'See 301.1 and 302.1.'],
        isSample: false,
        accountId: account,
        accountLabel: 'A',
        artifacts: [],
        report: { status: 'verified', warnings: [] },
        id: randomUUID(),
        appVersion: 'test',
        target: { ...first.item, section: '201.1' },
      }),
    );
    db.tx(() => expandReferences(db, first.item.id, rootTree));
    const children = db.all(
      "SELECT target_canonical,xref_depth,satisfied_from_cache FROM pull_items WHERE origin='xref' ORDER BY xref_depth",
    );
    assert.deepEqual(
      children.map((x) => [x.target_canonical, x.xref_depth, x.satisfied_from_cache]),
      [
        ['201.1', 1, 1],
        ['301.1', 2, 0],
      ],
    );
    assert.equal(db.plan(first.plan.id).status, 'approved');
  } finally {
    db.db.close();
  }
});

test('a reference to text the pull already holds, or to a federal regulation, is not followed', async () => {
  const db = new Store(':memory:', path.resolve('src/db/migrations'));
  try {
    const account = db.addAccount('A');
    const { item, plan } = projectDraft(db, account);
    const base = await evidence();
    const heading = (id: string, marker: string) => ({
      id,
      type: 'heading' as const,
      depth: 0,
      marker,
      text: 'Invented heading',
      spans: [],
    });
    const paragraph = (id: string, text: string) => ({
      id,
      type: 'paragraph' as const,
      depth: 0,
      variant: 'body' as const,
      text,
      spans: [],
    });
    const tree: SectionTree = {
      ...base,
      blocks: [
        heading('h1', item.section),
        paragraph(
          'p1',
          'See Section 102.4 and Section 102.4(2), kept below 29 CFR 1910.1000 and 1910.1200, and Section 303.1.',
        ),
        heading('h2', '102.4'),
        paragraph('p2', 'Invented words.'),
      ],
    };
    const refs = findCrossReferences(tree);
    assert.ok(refs.some((r) => r.kind === 'external' && r.raw === '29 CFR 1910.1000 and 1910.1200'));
    assert.ok(
      !refs.some((r) => r.sameCode && r.canonical?.startsWith('1910')),
      'a regulation is never a section of the code',
    );
    db.saveResult({
      tree,
      rawLines: ['Invented words.'],
      isSample: false,
      accountId: account,
      accountLabel: 'A',
      artifacts: [],
      report: { status: 'verified', warnings: [] },
      id: randomUUID(),
      appVersion: 'test',
      target: item,
    });
    assert.deepEqual(
      knownReferences(db, plan.items).map((r) => r.target.section),
      ['303.1'],
      'sections printed in the pull itself are not offered again',
    );
  } finally {
    db.db.close();
  }
});
