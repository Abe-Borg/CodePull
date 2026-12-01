import test from 'node:test';
import assert from 'node:assert/strict';
import {
  allowedTools,
  apiTools,
  boundResult,
  type CallCtx,
  checkCall,
  executeTool,
  ServiceError,
  type ToolCtx,
  tools,
  toolsFor,
} from '../src/agent';
import type { Settings } from '../src/shared/bridge';
import { FakeServices, section, settingsWith } from './helpers/fake-services';

const planNames = [
  'list_accounts',
  'search_library',
  'list_site_codes',
  'resolve_code',
  'open_page',
  'site_search',
  'get_section',
  'verify',
  'render_document',
  'save_pull',
  'ask_user',
  'record_project_facts',
  'plan_pulls',
  'enqueue',
  'list_xrefs',
  'read_excerpt',
];

function context(patch: { settings?: Partial<Settings>; accountId?: string } = {}) {
  const services = new FakeServices();
  const controller = new AbortController();
  const progress: string[] = [];
  let pinned: string | undefined;
  const call: CallCtx = {
    runId: 'run-1',
    kind: 'request',
    signal: controller.signal,
    options: { accountId: patch.accountId, includeDocx: false, forceRefresh: false },
    progress: (text) => progress.push(text),
  };
  const ctx: ToolCtx = {
    services,
    call,
    settings: settingsWith(patch.settings),
    account: {
      current: () => pinned,
      set: (id) => {
        pinned = id;
      },
    },
  };
  return { services, controller, progress, ctx, pinned: () => pinned };
}

/** Every property name in a JSON Schema, at any depth. */
function propertyNames(schema: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(schema)) schema.forEach((item) => propertyNames(item, found));
  else if (schema && typeof schema === 'object') {
    for (const [key, value] of Object.entries(schema)) {
      if (key === 'properties' && value && typeof value === 'object')
        for (const name of Object.keys(value)) found.add(name);
      propertyNames(value, found);
    }
  }
  return found;
}

test('the registry holds the sixteen planned tools, in a fixed order, with hygienic schemas', () => {
  assert.deepEqual(
    tools.map((tool) => tool.name),
    planNames,
  );
  for (const tool of tools) {
    const schema = tool.inputSchema as Record<string, unknown>;
    assert.equal(schema.type, 'object', tool.name);
    for (const banned of ['$ref', 'oneOf', 'anyOf', 'allOf', '$schema'])
      assert.ok(!(banned in schema), `${tool.name} has ${banned} at its root`);
    assert.ok(tool.description.length > 40, tool.name);
    // Large enough that a code list or a long outline arrives whole, and still bounded.
    assert.ok(tool.maxResultBytes >= 8000 && tool.maxResultBytes <= 64_000, tool.name);
  }
  // The definitions are deterministic, so the cached request prefix is byte-identical between calls.
  assert.equal(JSON.stringify(apiTools('request')), JSON.stringify(apiTools('request')));
  for (const definition of apiTools('request')) {
    assert.equal(definition.eager_input_streaming, true);
    assert.ok(!('strict' in definition));
  }
});

test('rule_R1_no_text_param_on_render_tools', () => {
  const banned = ['text', 'body', 'content', 'html', 'url', 'markdown', 'document'];
  for (const name of ['render_document', 'save_pull', 'enqueue', 'plan_pulls', 'verify']) {
    const tool = tools.find((t) => t.name === name)!;
    const names = propertyNames(tool.inputSchema);
    for (const word of banned) assert.ok(!names.has(word), `${name} accepts ${word}`);
  }
  // No tool at all takes a URL or page markup: pages are named by opaque refs.
  for (const tool of tools) {
    const names = propertyNames(tool.inputSchema);
    for (const word of ['url', 'href', 'html', 'source_url'])
      assert.ok(!names.has(word), `${tool.name} accepts ${word}`);
  }
  // Unknown properties are refused rather than ignored, so text cannot ride along.
  const smuggled = checkCall('request', 'render_document', { pull_id: 'p1', text: 'Section 1…' });
  assert.equal(smuggled.result.ok, false);
  const saved = checkCall('request', 'save_pull', {
    candidate_id: 'c1',
    identity_confirmed: true,
    body: 'x',
  });
  assert.equal(saved.result.ok, false);
});

test('each kind of run sees only its own tools and the registry refuses the rest', async () => {
  assert.ok(!allowedTools('project_plan').includes('save_pull'));
  assert.ok(!allowedTools('project_plan').includes('get_section'));
  assert.ok(!allowedTools('project_plan').includes('render_document'));
  assert.ok(allowedTools('project_plan').includes('plan_pulls'));
  assert.ok(!allowedTools('request').includes('plan_pulls'));
  assert.ok(!allowedTools('xref_expand').includes('ask_user'));
  assert.ok(!allowedTools('fallback_nav').includes('ask_user'));
  assert.ok(!allowedTools('fallback_nav').includes('enqueue'));
  assert.deepEqual(
    apiTools('xref_expand').map((t) => t.name),
    toolsFor('xref_expand').map((t) => t.name),
  );
  const { ctx, services } = context();
  const refused = await executeTool(
    'project_plan',
    'save_pull',
    { candidate_id: 'c1', identity_confirmed: true },
    ctx,
  );
  assert.equal(refused.result.ok, false);
  assert.equal(!refused.result.ok && refused.result.error.code, 'invalid_args');
  const unknown = await executeTool('request', 'run_shell', { command: 'ls' }, ctx);
  assert.equal(!unknown.result.ok && unknown.result.error.code, 'invalid_args');
  assert.deepEqual(services.calls, []);
});

test('arguments are validated before any service runs', async () => {
  const { ctx, services } = context();
  const cases: [string, unknown, RegExp][] = [
    ['save_pull', { candidate_id: 'c1', identity_confirmed: false }, /identity_confirmed/],
    ['save_pull', { candidate_id: 'c1' }, /identity_confirmed/],
    ['verify', {}, /exactly one/],
    ['verify', { candidate_id: 'c1', pull_id: 'p1' }, /exactly one/],
    ['render_document', { pull_id: 'p1', formats: [] }, /formats/],
    ['render_document', { pull_id: 'p1', formats: ['txt'] }, /formats/],
    ['enqueue', {}, /exactly one/],
    ['enqueue', { plan_id: 'x', single: { ref: 'r', account_id: 'a1' } }, /exactly one/],
    ['get_section', { account_id: 'a1', ref: 'r_1', scope: { kind: 'custom' } }, /custom/],
    ['get_section', { account_id: 'a1' }, /ref/],
    ['search_library', { limit: 500 }, /limit/],
    ['open_page', { account_id: 'a1', ref: 'r_1', url: 'https://up.codes/x' }, /url|Unrecognized/i],
    ['ask_user', { question: '' }, /question/],
    ['get_section', 'not an object', /Invalid arguments/],
  ];
  for (const [name, input, pattern] of cases) {
    const outcome = await executeTool('request', name, input, ctx);
    assert.equal(outcome.result.ok, false, name + ' ' + JSON.stringify(input));
    if (outcome.result.ok) continue;
    assert.equal(outcome.result.error.code, 'invalid_args');
    assert.match(outcome.result.error.message, pattern);
    assert.equal(outcome.result.error.retryable, false);
  }
  assert.deepEqual(services.calls, []);
  // Defaults are applied to what the service receives.
  await executeTool('request', 'search_library', { query: 'fire pump' }, ctx);
  assert.deepEqual(services.argsOf('searchLibrary'), [{ query: 'fire pump', limit: 10 }]);
  await executeTool('request', 'render_document', { pull_id: 'p1' }, ctx);
  // The adopting-agency table has no default: left out, a saved pull's documents stay as they
  // are. A default of false rendered every such pull again without the table the user's setting
  // had printed.
  assert.deepEqual(services.argsOf('renderDocument'), [{ pull_id: 'p1', formats: ['pdf'] }]);
});

test('service errors map to the tool error taxonomy and unexpected errors are scrubbed', async () => {
  const { ctx, services } = context();
  services.on('getSection', async () => {
    throw new ServiceError('blocked', 'Sign back in to this UpCodes account.', false, {
      blocked_reason: 'session_expired',
    });
  });
  const blocked = await executeTool('request', 'get_section', { account_id: 'a1', ref: 'r_1' }, ctx);
  assert.deepEqual(blocked.result, {
    ok: false,
    error: {
      code: 'blocked',
      message: 'Sign back in to this UpCodes account.',
      retryable: false,
      detail: { blocked_reason: 'session_expired' },
    },
  });
  services.on('openPage', async () => {
    throw new Error('socket hang up at https://up.codes/viewer/x?token=abc Cookie: sid=secretvalue123');
  });
  const internal = await executeTool('request', 'open_page', { account_id: 'a1', ref: 'r_1' }, ctx);
  assert.equal(internal.result.ok, false);
  if (!internal.result.ok) {
    assert.equal(internal.result.error.code, 'internal');
    assert.doesNotMatch(internal.result.error.message, /secretvalue123|token=abc/);
  }
  services.on('enqueue', () => {
    throw new ServiceError('not_approved', 'The user has not approved this plan.');
  });
  const pending = await executeTool('request', 'enqueue', { plan_id: 'plan-1' }, ctx);
  assert.equal(!pending.result.ok && pending.result.error.code, 'not_approved');
});

test('results are size-bounded by shortening lists, never by cutting a value', async () => {
  const { ctx, services } = context();
  const headings = (count: number) =>
    Array.from({ length: count }, (_, i) => ({
      marker: '903.' + i,
      untrusted_title: 'Heading '.repeat(30) + i,
      depth: 1,
    }));
  // A long section's outline arrives whole: Claude checks its subsections against it.
  services.on('getSection', async () => section({ outline: headings(60) }));
  const whole = await executeTool('request', 'get_section', { account_id: 'a1', ref: 'r_1' }, ctx);
  assert.equal((whole.result as Record<string, any>).outline.length, 60);
  assert.ok(!('truncated' in whole.result));
  // One far past the cap is shortened.
  services.on('getSection', async () => section({ outline: headings(600) }));
  const outcome = await executeTool('request', 'get_section', { account_id: 'a1', ref: 'r_1' }, ctx);
  assert.equal(outcome.result.ok, true);
  const text = JSON.stringify(outcome.result);
  assert.ok(Buffer.byteLength(text) <= 48_000, String(Buffer.byteLength(text)));
  const result = outcome.result as Record<string, any>;
  assert.equal(result.truncated, true);
  assert.ok(result.outline.length > 60 && result.outline.length < 600);
  // Titles were capped whole (with an ellipsis), then entries were dropped from the end.
  for (const entry of result.outline) assert.ok(Array.from(entry.untrusted_title).length <= 100);
  assert.equal(result.outline[0].marker, '903.0');
  assert.equal(result.candidate_id, 'c1');

  const small = { ok: true as const, items: [1, 2, 3] };
  assert.equal(boundResult(small, 1000), small);
  const nothingToShorten = boundResult({ ok: true as const, blob: 'x'.repeat(5000) }, 200);
  assert.deepEqual(nothingToShorten, {
    ok: true,
    truncated: true,
    note: 'The result was larger than this tool may return.',
  });
  const nested = boundResult(
    { ok: true as const, a: { rows: Array.from({ length: 200 }, (_, i) => 'row ' + i) }, keep: 'k' },
    600,
  ) as Record<string, any>;
  assert.equal(nested.keep, 'k');
  assert.ok(nested.a.rows.length < 200 && nested.a.rows[0] === 'row 0');
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(nested)));
});

test('website strings are sanitized wherever a field is named untrusted_', async () => {
  const { ctx, services } = context();
  services.on('siteSearch', async () => [
    {
      ref: 'r_s1',
      kind: 'section' as const,
      jurisdiction: 'california',
      code_id: 'ca-electric-code-2022',
      section: '695.4',
      untrusted_title: 'Continuity\u0000 of\u202E Power\n\n   and more ' + 'x'.repeat(300),
    },
  ]);
  const outcome = await executeTool(
    'request',
    'site_search',
    { account_id: 'a1', query: 'fire pump' },
    ctx,
  );
  const title = (outcome.result as Record<string, any>).hits[0].untrusted_title as string;
  assert.ok(title.startsWith('Continuity of Power and more x'));
  assert.doesNotMatch(title, /[\u0000-\u001F\u202E]/);
  assert.equal(Array.from(title).length, 100);
  assert.ok(title.endsWith('…'));
});

test('rule_R10_a_run_browses_with_one_account', async () => {
  const chosen = context({ accountId: 'a1' });
  const other = await executeTool(
    'request',
    'get_section',
    { account_id: 'a2', ref: 'r_1' },
    chosen.ctx,
  );
  assert.equal(!other.result.ok && other.result.error.code, 'account_unavailable');
  assert.deepEqual(chosen.services.calls, []);
  const same = await executeTool('request', 'open_page', { account_id: 'a1', ref: 'r_1' }, chosen.ctx);
  assert.equal(same.result.ok, true);

  // With no account chosen on the form, the first account used is the only one for the run.
  const free = context();
  assert.equal(
    (await executeTool('request', 'open_page', { account_id: 'a2', ref: 'r_1' }, free.ctx)).result.ok,
    true,
  );
  assert.equal(free.pinned(), 'a2');
  for (const [name, input] of [
    ['get_section', { account_id: 'a1', ref: 'r_1' }],
    ['site_search', { account_id: 'a1', query: 'fire pump' }],
    ['list_site_codes', { site_id: 'upcodes', jurisdiction: 'california', account_id: 'a1' }],
    ['enqueue', { single: { ref: 'r_1', account_id: 'a1' } }],
  ] as const) {
    const outcome = await executeTool('request', name, input, free.ctx);
    assert.equal(!outcome.result.ok && outcome.result.error.code, 'account_unavailable', name);
  }
  assert.deepEqual(free.services.names(), ['openPage']);
});

test('the text-sharing setting limits what any tool may return', async () => {
  const outline = context({ settings: { textSharing: 'outline' } });
  const refs = await executeTool('request', 'list_xrefs', { pull_id: 'p7' }, outline.ctx);
  assert.ok(!JSON.stringify(refs.result).includes('untrusted_context'));
  assert.deepEqual((refs.result as Record<string, any>).extract_locators, ['[20:9.2.2(3)]']);
  const refused = await executeTool(
    'request',
    'read_excerpt',
    { pull_id: 'p7', from_block: 'b0001', to_block: 'b0003' },
    outline.ctx,
  );
  assert.equal(!refused.result.ok && refused.result.error.code, 'invalid_args');
  assert.deepEqual(outline.services.names(), ['listXrefs']);
  const titled = await executeTool(
    'request',
    'get_section',
    { account_id: 'a1', ref: 'r_1' },
    outline.ctx,
  );
  assert.equal((titled.result as Record<string, any>).outline[1].untrusted_title, 'Individual Sources');

  const none = context({ settings: { textSharing: 'none' } });
  const bare = await executeTool('request', 'get_section', { account_id: 'a1', ref: 'r_1' }, none.ctx);
  assert.deepEqual((bare.result as Record<string, any>).outline[1], { marker: '(A)', depth: 1 });

  const excerpts = context({ settings: { textSharing: 'excerpts' } });
  const withContext = await executeTool('request', 'list_xrefs', { pull_id: 'p7' }, excerpts.ctx);
  assert.match(
    (withContext.result as Record<string, any>).section_refs[0].untrusted_context,
    /695\.4\(B\)/,
  );
  const excerpt = await executeTool(
    'request',
    'read_excerpt',
    { pull_id: 'p7', from_block: 'b0001', to_block: 'b0003' },
    excerpts.ctx,
  );
  assert.equal(excerpt.result.ok, true);
});

test('tools hand services exactly what Claude named and never more', async () => {
  const { ctx, services } = context();
  await executeTool(
    'request',
    'save_pull',
    { candidate_id: 'c1', identity_confirmed: true, note: 'Checked against the request.' },
    ctx,
  );
  assert.deepEqual(services.argsOf('savePull'), [
    { candidate_id: 'c1', note: 'Checked against the request.' },
  ]);
  await executeTool(
    'request',
    'resolve_code',
    { code_name: 'IFC', edition: '2024', section: '903.4.1', text_basis: 'model_via_unamended_page' },
    ctx,
  );
  assert.deepEqual(services.argsOf('resolveCode'), [
    {
      site_id: 'upcodes',
      code_name: 'IFC',
      edition: '2024',
      section: '903.4.1',
      text_basis: 'model_via_unamended_page',
    },
  ]);
  const facts = await executeTool(
    'project_plan',
    'record_project_facts',
    {
      location: { state: { id: 'f-state', value: 'California', confidence: 'stated' } },
      adopted_codes: [],
      occupancy: {},
      building: {},
      fire_protection: {
        fire_pump: { id: 'f-pump', value: { present: true, driver: 'electric' }, confidence: 'stated' },
      },
      electrical: {},
      hazardous: {},
      other: [],
      open_questions: [],
    },
    ctx,
  );
  // The model gets the ids back, not the user's quoted words.
  assert.deepEqual(facts.result, { ok: true, fact_ids: ['f-state', 'f-pump'], recorded: 2 });
});

test('rule_R8_accounts_are_shown_by_label_and_status_only', async () => {
  const { ctx, services } = context();
  services.accounts = [
    {
      account_id: 'a1',
      label: 'Work UpCodes',
      site_id: 'upcodes',
      status: 'ok',
      is_default: true,
      // A service that returned more than the contract allows must still not leak it.
      ...({ login_hint: 'person@example.test', partition_name: 'persist:acct-a1' } as object),
    },
  ];
  const listed = await executeTool('request', 'list_accounts', { site_id: 'upcodes' }, ctx);
  assert.deepEqual(listed.result, {
    ok: true,
    accounts: [
      { account_id: 'a1', label: 'Work UpCodes', site_id: 'upcodes', status: 'ok', is_default: true },
    ],
  });
  assert.deepEqual(services.argsOf('listAccounts'), ['upcodes']);
});
