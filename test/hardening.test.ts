// Rules that an independent review of the stop and navigation code found holes in. Each test
// names the hole it closes.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { Pacing, type Clock } from '../src/browser/pacing';
import { Store, now } from '../src/db/store';
import type { Plan } from '../src/shared/bridge';
import { flattenFacts, type ProjectFacts } from '../src/shared/project-facts';
import { quotedIn } from '../src/shared/quotes';
import { defaultSettings } from '../src/shared/validation';
import { upcodes } from '../src/sites/upcodes/adapter';
import {
  chapterUrl,
  codeRootUrl,
  codesIndexUrl,
  permittedAutomated,
  permittedNavigation,
  refusedDestination,
} from '../src/sites/upcodes/urls';

const site = 'https://up.codes';

test('rule_R9: a malformed escape cannot hide a purchase or sign-up address', () => {
  for (const url of [
    site + '/%73ignup?x=%',
    site + '/%73ignup#%',
    site + '/%73ignup?x=%FF',
    site + '/%2573ign%2575p',
    site + '/account?next=%2F%63heckout&bad=%zz',
  ])
    assert.equal(permittedNavigation(url), false, url);
});

test('rule_R9: plural and verb forms of purchase routes are refused too', () => {
  for (const route of [
    '/payments',
    '/purchases',
    '/upgrades',
    '/upgrading',
    '/trials',
    '/free-trials',
    '/checkouts',
    '/subscriptions',
    '/subscribing',
    '/signups',
    '/plans',
    '/cart',
    '/buy',
    '/orders/new',
    // Routes the site itself lists in its robots.txt.
    '/billing',
    '/payment',
    '/sign-up',
    '/account-creation-confirmation',
    '/get-copilot',
  ])
    assert.equal(permittedNavigation(site + route), false, route);
});

test('a code page is not refused for the words in its own title', () => {
  for (const page of [
    site + '/viewer/texas/tx-contractor-registration-code-2023/chapter/4/plans-and-payment-of-fees',
    site + '/viewer/california/ca-building-code-2022/chapter/1/scope-and-administration#104.1',
  ]) {
    assert.equal(permittedNavigation(page), true, page);
    assert.equal(permittedAutomated(page.split('#')[0]!), true, page);
  }
});

test('rule_R9: app code may load codes, chapters and code lists, and nothing else', () => {
  for (const page of [
    site + '/viewer/california/ca-electric-code-2022',
    site + '/viewer/california/ca-electric-code-2022/chapter/6/special-equipment',
    site + '/viewer/california/ca-electric-code-2022/chapter/6/special-equipment#695.3',
    site + '/codes/california',
  ])
    assert.equal(permittedAutomated(page), true, page);
  for (const elsewhere of [
    site + '/',
    site + '/home',
    site + '/account',
    site + '/logout',
    site + '/viewer/california',
    site + '/viewer/california/../../logout',
    site + '/viewer/california/ca-electric-code-2022?next=/logout',
    site + '/codes/california/extra',
    'https://accounts.google.com/viewer/a/b',
    'http://up.codes/codes/california',
    'https://up.codes:8443/codes/california',
  ])
    assert.equal(permittedAutomated(elsewhere), false, elsewhere);
  assert.equal(upcodes.permittedAutomated(site + '/pricing'), false);
});

test('a tool argument cannot become a path, a query or a pattern in an address', () => {
  for (const bad of [
    '../../logout',
    'x?a=b',
    'ca-building-code-2022?(',
    'a/b',
    'a b',
    '',
    'x#y',
    '%2e%2e',
  ])
    assert.throws(() => codeRootUrl('california', bad), /not a code/, JSON.stringify(bad));
  assert.throws(() => codeRootUrl('../..', 'ca-electric-code-2022'), /not a jurisdiction/);
  assert.throws(() => codesIndexUrl('california/../../logout'), /not a jurisdiction/);
  assert.throws(
    () => chapterUrl('california', 'ca-electric-code-2022', { n: '6', slug: '../x', title: '' }),
    /not a chapter name/,
  );
  assert.equal(
    chapterUrl('california', 'ca-electric-code-2022', { n: '6', slug: 'special-equipment', title: '' }),
    site + '/viewer/california/ca-electric-code-2022/chapter/6/special-equipment',
  );
});

test("a sign-in with the saved password starts only on the site's own home or sign-in page", () => {
  for (const ok of [site + '/', site + '/login', site + '/sign-in/', site + '/user/login'])
    assert.ok(upcodes.permittedSignIn(ok), ok);
  for (const no of [
    site + '/login?next=/pricing',
    site + '/sign-up',
    site + '/pricing',
    site + '/viewer/california/example-code-2022',
    'https://accounts.google.com/',
    'https://evil.example/login',
    'http://up.codes/login',
    'https://user:pw@up.codes/login',
  ])
    assert.ok(!upcodes.permittedSignIn(no), no);
});

test('where the site sends an automated load says why it stopped', () => {
  assert.equal(refusedDestination(site + '/pricing'), 'paywall');
  assert.equal(refusedDestination(site + '/subscribe?plan=pro'), 'paywall');
  assert.equal(refusedDestination('https://accounts.google.com/o/oauth2/auth'), 'session_expired');
  assert.equal(refusedDestination('https://elsewhere.example/'), 'user_action_required');
  assert.equal(refusedDestination('not an address'), 'user_action_required');
});

test('rule_R15: setting the clock back does not erase page loads from the limits', async () => {
  const kv = new Map<string, unknown>();
  const store = {
    get: <T>(k: string, f: T) => (kv.has(k) ? (kv.get(k) as T) : f),
    set: (k: string, v: unknown) => void kv.set(k, v),
  };
  const clock: Clock & { t: number; slept: number[] } = {
    t: Date.parse('2026-11-19T15:00:00Z'),
    slept: [],
    now() {
      return this.t;
    },
    random: () => 0,
    async sleep(ms) {
      this.slept.push(ms);
      this.t += ms;
    },
  };
  const settings = { ...defaultSettings.pacing, jitterSec: 0, maxPerHour: 3 };
  const pacing = new Pacing(store, () => settings, clock);
  for (let i = 0; i < 3; i++) await pacing.beforeLoad('a');
  // The system clock steps back ten minutes: every recorded load is now "in the future".
  clock.t -= 10 * 60_000;
  clock.slept.length = 0;
  assert.equal(pacing.snapshot('a').loadsLastHour, 3, 'the loads still count');
  const before = clock.t;
  await pacing.beforeLoad('a');
  assert.ok(clock.t - before >= 12_000, 'the minimum delay still applies after the step back');
  assert.ok(clock.t - before > 3_000_000, 'and so does the hourly limit');
});

function workspace(t: TestContext) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codepull-hardening-'));
  const db = new Store(path.join(dir, 'workspace.sqlite'), path.resolve('src/db/migrations'));
  t.after(() => {
    db.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return db;
}
function approved(db: Store, accountId: string, section: string): Plan {
  const plan: Plan = {
    id: randomUUID(),
    mode: 'quick',
    title: 'Section ' + section,
    request: 'Pull ' + section,
    status: 'draft',
    createdAt: now(),
    accountId,
    includeDocx: false,
    facts: [],
    questions: [],
    items: [
      {
        id: randomUUID(),
        jurisdiction: 'california',
        codeId: 'ca-electric-code-2022',
        edition: '2022',
        section,
        scope: 'section',
        textBasis: 'jurisdiction_adopted',
        reason: 'Requested section',
        included: true,
        forceRefresh: false,
      },
    ],
  };
  db.tx(() => db.writeDraft(plan, true));
  db.approve(plan);
  return plan;
}
const jobOf = (db: Store, plan: Plan) => db.jobs().find((j) => j.planId === plan.id)!;

test('rule_R10: a re-assignment either happens whole or not at all', (t) => {
  const db = workspace(t);
  const a = db.addAccount('A');
  const b = db.addAccount('B');
  const mine = jobOf(db, approved(db, a, '695.3'));
  db.tx(() => db.finish(mine.id, 'failed', 'Network problem.', 'network'));
  // The other account already has the same pull waiting.
  const theirs = jobOf(db, approved(db, b, '695.3'));
  assert.equal(theirs.accountId, b);
  assert.throws(() => db.reassignJob(mine.id, b), /already has this pull waiting/);
  const after = db.job(mine.id);
  assert.equal(after.accountId, a, 'the job did not move');
  assert.equal(after.status, 'failed', 'and is still stopped where it was');
  // With nothing in the way, it moves and returns to the queue in one step.
  db.tx(() => db.finish(theirs.id, 'cancelled', 'Cancelled by user.'));
  db.reassignJob(mine.id, b);
  assert.equal(db.job(mine.id).accountId, b);
  assert.equal(db.job(mine.id).status, 'queued');
});

test('rule_R11: an account that needs a sign-in is not presented as usable', (t) => {
  const db = workspace(t);
  const id = db.addAccount('Cleared');
  db.setAccountStatus(id, 'needs_login');
  db.session(id, 'unknown', 'Browser data cleared. Sign in again.');
  assert.equal(db.account(id).status, 'needs_login', 'not "unconfirmed": it is known to be signed out');
  assert.ok(!db.runnableAccounts().includes(id));
});

test('rule_R6: a basis the user never wrote is kept for review but never shown as their words', () => {
  const notes = 'Two-storey lab building in\n  Sacramento, California. One ELECTRIC fire pump.';
  assert.equal(quotedIn(notes, 'lab building in Sacramento'), true, 'line breaks do not matter');
  assert.equal(quotedIn(notes, 'one electric fire pump'), true, 'nor does case');
  assert.equal(quotedIn(notes, 'fully sprinklered'), false);
  assert.equal(quotedIn(notes, '   '), false);
  const fact = (id: string, quote: string) => ({
    id,
    value: { present: true },
    confidence: 'stated' as const,
    source_quote: quote,
  });
  const rows = flattenFacts(
    {
      location: {},
      adopted_codes: [],
      occupancy: {},
      building: {},
      fire_protection: {
        fire_pump: fact('pump', 'One electric fire pump'),
        sprinklers: fact('sprinklers', 'fully sprinklered'),
      },
      electrical: {},
      hazardous: {},
      other: [],
      open_questions: [],
    } as unknown as ProjectFacts,
    notes,
  );
  const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.equal(byId.pump!.confidence, 'stated');
  assert.equal(byId.sprinklers!.confidence, 'inferred', 'not stated: the user never wrote it');
  assert.equal(
    byId.sprinklers!.quote,
    'fully sprinklered',
    'kept, so the reviewer sees what Claude gave',
  );
});
