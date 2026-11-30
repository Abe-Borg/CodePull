import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  apiTools,
  buildSystemPrompt,
  containsSecret,
  createRuntime,
  loadAgentAssets,
  sanitizeError,
  sanitizeUntrusted,
  sanitizeUntrustedFields,
  scanOutbound,
  scrub,
  SecretScanError,
} from '../src/agent';
import { harness, scriptedClient, settingsWith } from './helpers/fake-services';

// Fixtures are assembled at run time so no credential-shaped literal sits in the repository.
const key = ['sk', 'ant', 'api03', 'Zk4m9Qx7Lp2Vn8Rt5Yw1Hs6Bd3Gf0Jc'].join('-');
const jwt = [
  'eyJhbGciOiJIUzI1NiJ9',
  'eyJzdWIiOiIxMjM0NTY3ODkwIn0',
  'dBjftJeZ4CVPmB92K27uhbUJU1p1r',
].join('.');
const pemHeader = ['-----BEGIN RSA', 'PRIVATE KEY-----'].join(' ');
// Invented values, joined here for the same reason.
const token = ['9f8e7d6c', '5b4a3928', '1706f5e4', 'd3c2b1a0'].join('');
const shortToken = ['0f1e2d3c', '4b5a6978', '8796a5b4'].join('');
const shortLeak = token.slice(0, 24);
const bearer = (value: string, scheme = 'Bearer') => ['Authorization:', scheme, value].join(' ');

test('rule_R8_secret_scanner_blocks', async () => {
  const blocked: unknown[] = [
    'my key is ' + key,
    { messages: [{ role: 'user', content: 'Cookie: sessionid=8f2a9c; theme=dark' }] },
    { note: 'Set-Cookie: sid=abc123def456; Path=/' },
    bearer(token),
    bearer(Buffer.from('user:pass').toString('base64'), 'Basic').toLowerCase(),
    ['bearer', token].join(' '),
    { deep: [{ token: jwt }] },
    pemHeader + '\nMIIEow…',
    ['password:', 'hunter2' + 'secret'].join(' '),
    ['api_key', '=', '01234567' + '89abcdef'].join(' '),
    ['session_token', '4c1d9e' + '8f7a6b'].join('='),
  ];
  for (const value of blocked)
    assert.throws(() => scanOutbound(value), SecretScanError, JSON.stringify(value));

  // A value the app registered is refused wherever it appears, even JSON-escaped.
  assert.throws(() => scanOutbound({ text: 'write to person@example.test' }, ['person@example.test']));
  assert.throws(() => scanOutbound({ text: 'say "p\\w" please' }, ['"p\\w"']), SecretScanError);
  assert.doesNotThrow(() => scanOutbound({ text: 'write to someone else' }, ['person@example.test']));
  // Registered values too short to be meaningful do not block every request.
  assert.doesNotThrow(() => scanOutbound({ text: 'a cat' }, ['', 'a', 'cat']));

  // Ordinary request content passes: code language, hyphenated words, section text and the app's own prompt.
  const assets = loadAgentAssets();
  const body = {
    system: buildSystemPrompt(assets.systemPrompt, assets.siteNotes, settingsWith()),
    tools: [...apiTools('request'), ...apiTools('project_plan')],
    messages: [
      {
        role: 'user',
        content:
          'A risk-assessment-based-approach2 for the task-oriented-lighting-system9 in a three-story Group B building. ' +
          'The bearer acknowledges responsibility. Authorization: required by the fire code official. ' +
          'Keys and passwords are managed by the owner. Session expired pages are a stop. Cookie policy applies.',
      },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: '', signature: 'sk-ant-' + 'A1'.repeat(40) },
          { type: 'redacted_thinking', data: 'bearer ' + '9a'.repeat(20) },
        ],
      },
    ],
  };
  assert.doesNotThrow(() => scanOutbound(body, [key, 'person@example.test']));
  // The provider's sealed reasoning is skipped, but the same text anywhere else is caught.
  assert.throws(() => scanOutbound({ type: 'text', text: 'sk-ant-' + 'A1'.repeat(40) }));

  // In the loop: the request never leaves, the run fails with a clear message and the log names the block.
  for (const text of ['Pull 695.3. My key is ' + key, 'Pull 695.3 for person@example.test']) {
    const h = harness();
    const client = scriptedClient(['unreachable']);
    const run = await createRuntime(h.deps(client)).start({
      kind: 'request',
      userText: text,
      options: { includeDocx: false, forceRefresh: false },
    }).done;
    assert.equal(client.calls.length, 0);
    assert.equal(run.status, 'failed');
    assert.match(run.summary ?? '', /Remove the credential/);
    assert.ok(run.log.some((line) => line.text === 'secret_scan_blocked'));
    assert.ok(!JSON.stringify(run.log).includes(key));
    assert.deepEqual(h.services.calls, []);
  }
});

test('rule_R5: a credential typed into a request is neither stored nor shown, and the user is told', async () => {
  const password = ['hunter2', 'secret'].join('');
  const cases: [typed: string, credential: string][] = [
    ['Pull 695.3. My key is ' + key, key],
    ['Pull 695.3 for person@example.test', 'person@example.test'],
    ['Pull 695.3, ' + ['password:', password].join(' '), password],
  ];
  for (const [typed, credential] of cases) {
    const h = harness();
    const client = scriptedClient(['unreachable']);
    const run = await createRuntime(h.deps(client)).start({
      kind: 'request',
      userText: typed,
      options: { includeDocx: false, forceRefresh: false },
    }).done;
    // Nothing was sent, and the run says why in plain words.
    assert.equal(client.calls.length, 0);
    assert.equal(run.status, 'failed');
    assert.match(run.summary ?? '', /held a credential/);
    assert.match(run.summary ?? '', /left it out of what it keeps and shows/);
    // What the screens show and what the database holds carry [redacted] in its place.
    assert.equal(run.request.includes(credential), false, 'the request shown');
    assert.match(run.request, /^Pull 695\.3.*\[redacted\]/);
    const stored = JSON.stringify(h.runs.get(run.id));
    assert.equal(stored.includes(credential), false, 'the stored run');
    assert.ok(stored.includes('[redacted]'));
  }

  // What the app adds to a re-plan (the facts the user corrected) is checked the same way.
  const h = harness();
  const client = scriptedClient(['unreachable']);
  const run = await createRuntime(h.deps(client)).start({
    kind: 'project_plan',
    userText: 'A three-story office in Sacramento.',
    context: { corrected_facts: [{ id: 'f1', label: 'Other', value: 'api_key = ' + key }] },
    options: { includeDocx: false, forceRefresh: false },
  }).done;
  assert.equal(client.calls.length, 0);
  assert.equal(run.status, 'failed');
  const stored = JSON.stringify(h.runs.get(run.id));
  assert.equal(stored.includes(key), false);
  assert.ok(stored.includes('Sacramento') && stored.includes('Other'), 'the rest is kept');
});

test('rule_R5: an answer that holds a credential is refused before anything of it is kept', async () => {
  const h = harness();
  const client = scriptedClient([
    [{ name: 'ask_user', input: { question: 'Which edition?' } }],
    'Pulled the 2022 edition.',
  ]);
  const runtime = createRuntime(h.deps(client));
  const waiting = await runtime.start({
    kind: 'request',
    userText: 'CEC 695.3',
    options: { includeDocx: false, forceRefresh: false },
  }).done;
  assert.equal(waiting.status, 'awaiting_user');
  const before = JSON.stringify(h.runs.get(waiting.id));

  assert.throws(() => runtime.answer(waiting.id, '2022, and my key is ' + key), /held a credential/);
  assert.throws(() => runtime.answer(waiting.id, 'ask person@example.test'), /Answer again without it/);
  // The question is still open, and nothing of the refused answers was written.
  assert.equal(JSON.stringify(h.runs.get(waiting.id)), before);
  assert.equal(client.calls.length, 1);

  const done = await runtime.answer(waiting.id, '2022').done;
  assert.equal(done.status, 'complete');
  assert.equal(client.calls.length, 2);
});

test('a secret that comes back from a tool also stops the next request', async () => {
  const h = harness();
  h.services.on('searchLibrary', () => {
    throw new Error('lookup failed: Cookie: sid=4f9a8b7c6d');
  });
  h.services.on('resolveCode', () => ({
    candidates: [],
    hint: bearer(shortToken),
  }));
  const client = scriptedClient([
    [{ name: 'search_library', input: { query: 'x' } }],
    [{ name: 'resolve_code', input: { code_name: 'IFC', section: '903.4' } }],
    'unreachable',
  ]);
  const run = await createRuntime(h.deps(client)).start({
    kind: 'request',
    userText: 'IFC 903.4',
    options: { includeDocx: false, forceRefresh: false },
  }).done;
  // The thrown error was scrubbed into the tool result, so the second request was sent.
  assert.equal(client.calls.length, 2);
  assert.ok(!JSON.stringify(client.calls[1]!.body).includes('4f9a8b7c6d'));
  // The service returned a credential-shaped value in a result field: the third request is refused.
  assert.equal(run.status, 'failed');
  assert.match(run.summary ?? '', /Remove the credential/);
});

test('rule_R8_log_redaction', () => {
  const noisy =
    `failed for ${key} with Cookie: sid=abc123def4; bearer ${shortLeak} ` +
    `at https://up.codes/viewer/california/x?session=1&token=2 and ${jwt}`;
  const clean = scrub(noisy, ['person@example.test']);
  for (const leaked of [key, 'abc123def4', shortLeak, 'session=1', jwt])
    assert.ok(!clean.includes(leaked), leaked);
  assert.match(clean, /\[redacted\]/);
  assert.match(clean, /\[site URL\]/);
  assert.equal(
    scrub('login hint person@example.test', ['person@example.test']),
    'login hint [redacted]',
  );
  assert.equal(scrub('Verifying § 695.3…'), 'Verifying § 695.3…');
  assert.equal(
    sanitizeError(new Error('request failed: ' + key)),
    'A credential-bearing message was suppressed.',
  );
  assert.equal(
    sanitizeError(new Error('could not open https://up.codes/viewer/a/b?x=1')),
    'could not open [site URL]',
  );
  assert.equal(sanitizeError('not an error'), 'Operation failed.');
  assert.equal(containsSecret('nothing here'), false);
});

test('website text is flattened, stripped of hidden characters and bounded', () => {
  assert.equal(sanitizeUntrusted('  A\tB\n\nC  ', 20), 'A B C');
  assert.equal(sanitizeUntrusted('safe\u202Eevil\u200B\u0007\uFEFF text', 40), 'safeevil text');
  assert.equal(sanitizeUntrusted('abcdefghij', 5), 'abcd…');
  assert.equal(Array.from(sanitizeUntrusted('😀'.repeat(50), 10)).length, 10);
  assert.equal(sanitizeUntrusted('', 10), '');
  assert.deepEqual(
    sanitizeUntrustedFields({
      ref: 'r\u0000_1',
      untrusted_title: 'Title\u0000 ' + 'x'.repeat(300),
      nested: [{ untrusted_context: 'line one\nline two', untrusted_other: { odd: true }, depth: 2 }],
      untrusted_list: ['a\u200Bb', 7],
    }),
    {
      // Only fields named untrusted_ are website text. Handles pass through untouched.
      ref: 'r\u0000_1',
      untrusted_title: 'Title ' + 'x'.repeat(93) + '…',
      nested: [{ untrusted_context: 'line one line two', depth: 2 }],
      untrusted_list: ['ab'],
    },
  );
});

test('model identifiers live only in the assets file, and the site notes hold no selectors', () => {
  const root = path.resolve(__dirname, '..');
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.ts')) files.push(full);
    }
  };
  walk(path.join(root, 'src', 'agent'));
  assert.ok(files.length >= 12);
  const modelId = /claude-(?:fable|mythos|opus|sonnet|haiku)-\d/;
  for (const file of files)
    assert.doesNotMatch(readFileSync(file, 'utf8'), modelId, path.relative(root, file));
  assert.match(readFileSync(path.join(root, 'assets', 'models.default.json'), 'utf8'), modelId);

  const notes = loadAgentAssets().siteNotes;
  assert.ok(Buffer.byteLength(notes, 'utf8') <= 4096, String(Buffer.byteLength(notes, 'utf8')));
  // Selectors belong in code. Notes are prose a person can edit.
  assert.doesNotMatch(
    notes,
    /querySelector|getElementById|\bdiv\.|\bspan\.|\.[a-z]+-[a-z]+\s*\{|#[a-z][\w-]*\s*[>{]/,
  );
  for (const expected of ['Adopts Without Amendments', 'Wyoming', 'Colorado', 'OSHPD', '/codes/'])
    assert.ok(notes.includes(expected), expected);
  assert.match(notes, /verify the banner each time/i);
});
