import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import {
  addUsage,
  apiTools,
  boundSiteNotes,
  budgetStop,
  buildSystemPrompt,
  clientFor,
  describeLimits,
  emptyUsage,
  estimateCost,
  firstUserMessage,
  limitsFor,
  listModels,
  loadAgentAssets,
  pickModel,
  promptHash,
  publicApiError,
  readModelDefaults,
  readPricing,
  tools,
} from '../src/agent';
import { describeStop, QUEUE_SEARCH_TOKENS } from '../src/agent/budget';
import { budgetLimits } from '../src/shared/validation';
import { settingsWith } from './helpers/fake-services';

function modelsClient(entries: Record<string, unknown>[], seen: unknown[] = []) {
  return () =>
    ({
      models: {
        list(params: unknown) {
          seen.push(params);
          return (async function* () {
            yield* entries;
          })();
        },
      },
    }) as unknown as Anthropic;
}
const info = (id: string, patch: Record<string, unknown> = {}) => ({
  id,
  type: 'model',
  display_name: id.toUpperCase(),
  lifecycle: 'active',
  max_tokens: 128_000,
  max_input_tokens: 1_000_000,
  capabilities: { effort: { supported: true } },
  ...patch,
});

test('the model list comes from the Models API, not from a fixed list', async () => {
  const seen: unknown[] = [];
  const models = await listModels(
    'key',
    modelsClient(
      [
        info('model-new'),
        info('model-old', { lifecycle: 'deprecated' }),
        info('model-gone', { lifecycle: 'retired' }),
        info('model-small', { max_tokens: 64_000, capabilities: { effort: { supported: false } } }),
        info('model-bare', { display_name: '', max_tokens: null, capabilities: null }),
        info('model-strict', {
          capabilities: { effort: { supported: true }, structured_outputs: { supported: true } },
        }),
        info('model-loose', { capabilities: { structured_outputs: { supported: false } } }),
        info('model-new'),
        info('any-future-family-9'),
      ],
      seen,
    ),
  );
  assert.deepEqual(models, [
    { id: 'model-new', name: 'MODEL-NEW', maxOutputTokens: 128_000, effort: true },
    { id: 'model-small', name: 'MODEL-SMALL', maxOutputTokens: 64_000 },
    { id: 'model-bare', name: 'model-bare' },
    {
      id: 'model-strict',
      name: 'MODEL-STRICT',
      maxOutputTokens: 128_000,
      effort: true,
      structuredOutputs: true,
    },
    { id: 'model-loose', name: 'MODEL-LOOSE', maxOutputTokens: 128_000, structuredOutputs: false },
    { id: 'any-future-family-9', name: 'ANY-FUTURE-FAMILY-9', maxOutputTokens: 128_000, effort: true },
  ]);
  assert.deepEqual(seen, [{ limit: 100, lifecycle: ['active'] }]);
  assert.deepEqual(await listModels('key', modelsClient([])), []);
  // The real client talks only to Anthropic and leaves retries to the SDK.
  const client = clientFor('test-key-not-real');
  assert.equal(client.baseURL, 'https://api.anthropic.com');
  assert.equal(client.maxRetries, 4);
});

test('a role’s model is the first preference the key offers, else the first available', () => {
  const defaults = readModelDefaults({
    roles: {
      agent: { prefer: ['model-b', 'model-a'], effort: 'medium' },
      planner: { prefer: ['model-a', 7, 'model-b'], effort: 'extreme' },
    },
    models: { 'model-a': { fallbacks: true }, 'model-b': {}, junk: 'x' },
  });
  const available = [
    { id: 'model-z', name: 'Z' },
    { id: 'model-a', name: 'A' },
    { id: 'model-b', name: 'B' },
  ];
  assert.equal(pickModel('agent', available, defaults), 'model-b');
  assert.equal(pickModel('planner', available, defaults), 'model-a');
  assert.equal(pickModel('agent', [available[0]!], defaults), 'model-z');
  assert.equal(pickModel('agent', [], defaults), '');
  assert.deepEqual(defaults.roles.planner, { prefer: ['model-a', 'model-b'], effort: 'high' });
  assert.deepEqual(defaults.models, { 'model-a': { fallbacks: true }, 'model-b': { fallbacks: false } });
  assert.deepEqual(readModelDefaults({}).roles.agent, { prefer: [], effort: 'medium' });
});

test('the bundled assets load and agree with each other', () => {
  const assets = loadAgentAssets();
  const { modelDefaults, pricing } = assets;
  assert.ok(modelDefaults.roles.agent.prefer.length >= 1);
  assert.ok(modelDefaults.roles.planner.prefer.length >= 1);
  // The plan asks for a capable mid-tier model for requests and the strongest for planning.
  assert.notEqual(modelDefaults.roles.agent.prefer[0], modelDefaults.roles.planner.prefer[0]);
  assert.equal(modelDefaults.roles.agent.effort, 'medium');
  assert.equal(modelDefaults.roles.planner.effort, 'high');
  for (const id of [...modelDefaults.roles.agent.prefer, ...modelDefaults.roles.planner.prefer]) {
    assert.ok(pricing[id], 'no price for ' + id);
    assert.equal(modelDefaults.models[id]?.fallbacks, true, id);
  }
  assert.ok(!('_note' in pricing));
  for (const [id, price] of Object.entries(pricing)) {
    assert.ok(price.input > 0 && price.output > price.input, id);
    assert.ok(price.cacheRead > 0 && price.cacheRead < price.input, id);
    assert.ok(Math.abs(price.cacheWrite - price.input * 1.25) < 1e-9, id);
  }
  assert.match(assets.systemPrompt, /\{\{limits\}\}/);
  assert.match(assets.systemPrompt, /\{\{site_notes\}\}/);
  // Every tool and argument the prompt names exists, so the instructions cannot drift from the tool set.
  const known = new Set<string>(['site_notes', 'limits', ...tools.map((tool) => tool.name)]);
  const collect = (schema: unknown) => {
    if (Array.isArray(schema)) schema.forEach(collect);
    else if (schema && typeof schema === 'object')
      for (const [key, value] of Object.entries(schema)) {
        if (key === 'properties' && value && typeof value === 'object')
          Object.keys(value).forEach((name) => known.add(name));
        collect(value);
      }
  };
  tools.forEach((tool) => collect(tool.inputSchema));
  const mentioned: string[] = assets.systemPrompt.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? [];
  assert.ok(mentioned.includes('search_library') && mentioned.includes('plan_pulls'));
  for (const name of mentioned)
    if (!name.startsWith('untrusted'))
      assert.ok(known.has(name), 'the prompt names an unknown tool or argument: ' + name);

  const dir = mkdtempSync(path.join(os.tmpdir(), 'codepull-assets-'));
  try {
    mkdirSync(path.join(dir, 'prompts'));
    mkdirSync(path.join(dir, 'site-notes'));
    writeFileSync(path.join(dir, 'prompts', 'system.md'), 'Prompt {{limits}} {{site_notes}}');
    writeFileSync(path.join(dir, 'site-notes', 'upcodes.md'), 'Notes');
    writeFileSync(path.join(dir, 'pricing.json'), '{"_note":"x","m":{"input":1,"output":"bad"}}');
    writeFileSync(path.join(dir, 'models.default.json'), '{"roles":{"agent":{"prefer":["m"]}}}');
    const custom = loadAgentAssets(dir);
    assert.deepEqual(custom.pricing, { m: { input: 1, output: 0, cacheRead: 0, cacheWrite: 0 } });
    assert.equal(custom.siteNotes, 'Notes');
    assert.deepEqual(custom.modelDefaults.roles.agent, { prefer: ['m'], effort: 'medium' });
    writeFileSync(path.join(dir, 'pricing.json'), '[1,2]');
    assert.throws(() => loadAgentAssets(dir), /Invalid asset file: pricing.json/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  assert.deepEqual(readPricing({ _note: 'n', a: null, b: { input: -1, output: 2 } }), {
    b: { input: 0, output: 2, cacheRead: 0, cacheWrite: 0 },
  });
});

test('the system prompt is stable across runs and changes only with settings or site notes', () => {
  const { systemPrompt, siteNotes } = loadAgentAssets();
  const settings = settingsWith();
  const system = buildSystemPrompt(systemPrompt, siteNotes, settings);
  assert.equal(system, buildSystemPrompt(systemPrompt, siteNotes, settingsWith()));
  assert.doesNotMatch(system, /\{\{/);
  assert.match(system, /at most 30 items \(the software never accepts more than 60\)/);
  assert.match(system, /A single request gets 14 tool rounds and a project plan gets 24/);
  assert.match(system, /Text sharing is set to outlines/);
  assert.ok(system.includes(siteNotes.trim()));
  // Nothing per-run is in the cached prefix.
  assert.doesNotMatch(system, /\b20\d\d-\d\d-\d\d\b/);
  assert.match(describeLimits(settingsWith({ textSharing: 'none' })), /Text sharing is off/);
  assert.match(describeLimits(settingsWith({ textSharing: 'excerpts' })), /set to excerpts/);

  const hash = promptHash(system, apiTools('request'), siteNotes);
  assert.equal(hash, promptHash(system, apiTools('request'), siteNotes));
  assert.notEqual(hash, promptHash(system, apiTools('project_plan'), siteNotes));
  assert.notEqual(hash, promptHash(system + ' ', apiTools('request'), siteNotes));
  assert.notEqual(hash, promptHash(system, apiTools('request'), siteNotes + '\nMore.'));
  const other = buildSystemPrompt(
    systemPrompt,
    siteNotes,
    settingsWith({ budgets: { maxPlanItems: 12 } as never }),
  );
  assert.notEqual(other, system);

  // Notes are bounded to 4 KB at a line break, and dollar signs in them stay literal.
  const long = Array.from({ length: 400 }, (_, i) => `Line ${i} costs $& and $1.`).join('\n');
  const bounded = boundSiteNotes(long);
  assert.ok(Buffer.byteLength(bounded) <= 4096);
  assert.ok(bounded.endsWith('and $1.'));
  assert.ok(
    buildSystemPrompt('A {{limits}} B {{site_notes}} C', long, settings).includes('costs $& and $1.'),
  );
  assert.match(
    buildSystemPrompt('No placeholders.', '', settings),
    /## Limits[\s\S]*## Site notes\n\nNo site notes are available\./,
  );
});

test('the opening message carries what varies per run', () => {
  const now = Date.parse('2026-11-19T23:30:00.000Z');
  const text = firstUserMessage(
    {
      kind: 'fallback_nav',
      userText: '  Find § 903.4.1  ',
      options: {
        accountId: 'acct-1',
        includeDocx: true,
        forceRefresh: true,
        sourceUrl: 'https://up.codes/viewer/a/b',
      },
      context: { target: { section: '903.4.1' } },
    },
    now,
  );
  assert.match(text, /^<run>\nkind: fallback_nav\. Fallback navigation\./);
  assert.match(text, /date: 2026-11-19\n/);
  assert.match(text, /account_id: acct-1 \(the account the user chose; use it and no other\)/);
  assert.match(text, /word_document_requested: yes\nforce_refresh_requested: yes/);
  // The line says what the software does with the page, and that is all it says of it.
  assert.match(
    text,
    /source_page: supplied by the user\. The software keeps the address; open_page and get_section try that page first for a ref of the same code/,
  );
  assert.ok(!text.includes('up.codes'));
  assert.match(text, /<request>\nFind § 903\.4\.1\n<\/request>/);
  assert.match(text, /<context>\n\{\n "target": \{\n  "section": "903\.4\.1"\n \}\n\}\n<\/context>$/);
  const bare = firstUserMessage(
    { kind: 'request', userText: 'CEC 695.3', options: { includeDocx: false, forceRefresh: false } },
    now,
  );
  assert.match(bare, /account_id: none chosen on the form/);
  assert.ok(!bare.includes('<context>'));
  assert.ok(!bare.includes('source_page'));
});

test('budgets come from settings and usage is counted per attempt', () => {
  const settings = settingsWith();
  assert.deepEqual(limitsFor('request', settings), {
    maxIterations: budgetLimits.requestIterations.initial,
    wallClockMs: 15 * 60_000,
    maxToolErrorsInARow: 3,
    fallbackTokensPerCall: 64_000,
  });
  const plan = limitsFor('project_plan', settings);
  assert.equal(plan.maxIterations, budgetLimits.planIterations.initial);
  assert.deepEqual(limitsFor('xref_expand', settings), limitsFor('request', settings));
  // The queue's search for a page has the request steps, plus fixed token budgets that no setting
  // changes, so the queue can say what one pull costs at most. Requests and plans have none.
  const { tokens, ...searchSteps } = limitsFor('fallback_nav', settings);
  assert.deepEqual(searchSteps, limitsFor('request', settings));
  assert.deepEqual(tokens, { ...QUEUE_SEARCH_TOKENS });
  assert.equal(limitsFor('request', settings).tokens, undefined);
  assert.equal(limitsFor('project_plan', settings).tokens, undefined);
  // Tokens are not a setting any more: only steps, time and the plan size are.
  assert.deepEqual(Object.keys(budgetLimits).sort(), [
    'maxPlanItems',
    'planIterations',
    'requestIterations',
  ]);

  const limits = limitsFor('request', settings);
  const usage = {
    ...emptyUsage(),
    iterations: 13,
    input: 100_000,
    cacheRead: 40_000,
    cacheWrite: 9_999,
  };
  assert.equal(budgetStop(usage, limits, 1, 0), undefined);
  assert.equal(budgetStop({ ...usage, iterations: 14 }, limits, 1, 0), 'iterations');
  // However many tokens a run uses, tokens alone never stop it.
  assert.equal(
    budgetStop({ ...usage, input: 50_000_000, cacheRead: 9_000_000, output: 3_000_000 }, limits, 1, 0),
    undefined,
  );
  assert.equal(budgetStop(usage, limits, 1, 15 * 60_000), 'wall_clock');
  assert.equal(budgetStop({ ...usage, iterations: 27 }, limits, 2, 29 * 60_000), undefined);
  assert.equal(budgetStop({ ...usage, iterations: 14 }, limits, 0, 0), 'iterations');
  // The queue's search does not send a request that would carry it past its input budget
  // (149,999 sent so far of 150,000), and stops once its output budget is used.
  const search = limitsFor('fallback_nav', settings);
  assert.equal(budgetStop(usage, limits, 1, 0, 20_000), undefined, 'a request has no token budget');
  assert.equal(budgetStop(usage, search, 1, 0, 1), undefined, 'exactly at the budget is allowed');
  assert.equal(budgetStop(usage, search, 1, 0, 2), 'input_tokens');
  assert.equal(budgetStop({ ...usage, cacheWrite: 10_001 }, search, 1, 0), 'input_tokens');
  assert.equal(budgetStop({ ...usage, output: 24_000 }, search, 1, 0), 'output_tokens');
  assert.match(describeStop('input_tokens', search), /budget of 150,000 input tokens/);

  const pricing = { priced: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 } };
  const response = {
    input_tokens: 1_000,
    output_tokens: 200,
    cache_read_input_tokens: 4_000,
    cache_creation_input_tokens: 500,
  };
  const total = addUsage(emptyUsage(), response, 'priced', pricing);
  assert.deepEqual(
    { ...total, estCostUsd: Number(total.estCostUsd.toFixed(8)) },
    { iterations: 0, input: 1_000, output: 200, cacheRead: 4_000, cacheWrite: 500, estCostUsd: 0.00565 },
  );
  // An unknown model, a missing price list and missing fields cost nothing and never throw.
  assert.equal(estimateCost('unknown', response, pricing), 0);
  assert.equal(estimateCost('priced', response, undefined), 0);
  assert.deepEqual(addUsage(emptyUsage(), { input_tokens: null }, 'priced', pricing), emptyUsage());
  // When a response lists its attempts, those are counted instead of the top-level figures.
  const attempts = addUsage(
    emptyUsage(),
    {
      ...response,
      iterations: [
        { type: 'message', model: 'unknown', input_tokens: 10, output_tokens: 1 },
        { type: 'compaction', input_tokens: 999, output_tokens: 999 },
        { type: 'fallback_message', model: 'priced', input_tokens: 20, output_tokens: 2 },
      ],
    },
    'priced',
    pricing,
  );
  assert.equal(attempts.input, 30);
  assert.equal(attempts.output, 3);
  assert.equal(Number(attempts.estCostUsd.toFixed(8)), 0.00006);
});

test('provider failures are described without echoing what the provider said', () => {
  const make = (
    status: number,
    type: string,
    details?: Record<string, unknown>,
    id = 'req_011CSHoEeqs5C35K2UUqR7Fy',
  ) =>
    Anthropic.APIError.generate(
      status,
      { type: 'error', error: { type, message: 'echo of user content: secret project name', details } },
      undefined,
      new Headers({ 'request-id': id }),
    );
  const cases: [unknown, RegExp][] = [
    [make(401, 'authentication_error'), /rejected the API key or model access/],
    [make(403, 'permission_error'), /rejected the API key or model access/],
    [make(402, 'billing_error'), /rejected billing[\s\S]*Request ID req_011CSHoEeqs5C35K2UUqR7Fy\./],
    [make(404, 'not_found_error'), /model is not available to this API key/],
    [make(429, 'rate_limit_error'), /rate or usage limit reached/],
    [
      make(429, 'rate_limit_error', { error_code: 'enforced_spend_limit_reached' }),
      /reached its spend limit/,
    ],
    [make(400, 'invalid_request_error'), /rejected the request \(HTTP 400\)[\s\S]*Request ID req_/],
    [
      make(400, 'invalid_request_error', undefined, 'not a request id'),
      /HTTP 400\)[^R]*reporting the issue\.$/,
    ],
    [make(500, 'api_error'), /could not complete the request/],
    [new Anthropic.APIConnectionError({ message: 'ECONNRESET' }), /could not be reached/],
    [new Anthropic.APIUserAbortError(), /Planning stopped/],
    [new Error('disk full at https://up.codes/a?b=c'), /^disk full at \[site URL\]$/],
    ['odd', /Operation failed/],
  ];
  for (const [error, pattern] of cases) {
    const message = publicApiError(error).message;
    assert.match(message, pattern);
    assert.doesNotMatch(message, /secret project name/);
  }
});
