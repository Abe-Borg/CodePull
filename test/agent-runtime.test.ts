import test from 'node:test';
import assert from 'node:assert/strict';
import Anthropic from '@anthropic-ai/sdk';
import { allowedTools, compactTranscript, createRuntime, readTurn, type RunSpec } from '../src/agent';
import { QUEUE_SEARCH_STEPS, spendState } from '../src/agent/budget';
import {
  harness,
  type ModelCall,
  page,
  scriptedClient,
  section,
  toolResults,
  type Turn,
} from './helpers/fake-services';

const options = { includeDocx: false, forceRefresh: false };
const request = (userText: string, patch: Partial<RunSpec> = {}): RunSpec => ({
  kind: 'request',
  userText,
  options,
  ...patch,
});
const lookup = (query: string) => ({ name: 'search_library', input: { query } });
const messagesOf = (call: ModelCall) => call.body.messages as { role: string; content: unknown }[];
const apiError = (status: number, type: string) =>
  Anthropic.APIError.generate(
    status,
    { type: 'error', error: { type, message: 'provider text' } },
    'provider text',
    new Headers(),
  );

test('a run started for a queued pull records the pull, so its cost shows on it', async () => {
  const h = harness();
  const client = scriptedClient(['The section is not on the site.']);
  const { runId, done } = createRuntime(h.deps(client)).start(
    request('Find § 695.3', { kind: 'fallback_nav', jobId: 'job-1' }),
  );
  const run = await done;
  assert.equal(run.jobId, 'job-1');
  assert.equal(h.runs.get(runId)!.jobId, 'job-1');
  const { runId: other, done: plain } = createRuntime(h.deps(scriptedClient(['Done.']))).start(
    request('CEC 2022 695.3'),
  );
  await plain;
  assert.ok(!('jobId' in h.runs.get(other)!), 'a request is not tied to a pull');
});

test('no run has a token budget: the queue’s search stops at its own steps, whatever it has sent', async () => {
  const heavy = () =>
    scriptedClient([
      { calls: [lookup('a')], usage: { input_tokens: 600_000, output_tokens: 90_000 } },
      { calls: [lookup('b')], usage: { input_tokens: 700_000, output_tokens: 90_000 } },
      { text: 'Done.', usage: { input_tokens: 800_000 } },
    ]);
  for (const spec of [
    request('Find § 1.1', { kind: 'fallback_nav', jobId: 'job-1' }),
    request('x 1.1'),
  ]) {
    const client = heavy();
    const run = await createRuntime(harness().deps(client)).start(spec).done;
    assert.equal(client.calls.length, 3, spec.kind + ' is not stopped by tokens');
    assert.equal(run.status, 'complete');
    assert.equal(run.usage.input, 2_100_000);
  }

  // The search has its own step limit, which the user's step setting does not change: nobody
  // watches it, and each step may spend a paced page load.
  const rounds: Turn[] = Array.from({ length: QUEUE_SEARCH_STEPS + 5 }, (_, i) => [lookup('q' + i)]);
  const h = harness({ budgets: { requestIterations: 2 } as never });
  const client = scriptedClient(rounds);
  const search = await createRuntime(h.deps(client)).start(
    request('Find § 1.1', { kind: 'fallback_nav', jobId: 'job-1' }),
  ).done;
  assert.equal(client.calls.length, QUEUE_SEARCH_STEPS);
  assert.equal(search.status, 'awaiting_user');
  assert.match(search.question?.text ?? '', /limit of 24 steps/);
});

test('the month’s spending limit is a kill switch: nothing is sent while it is reached', async () => {
  // Reached before the run starts: it fails at once, with what to do, and Claude is not called.
  let spent = 250;
  const spend = () => spendState(spent, 200);
  const h = harness();
  const refused = scriptedClient(['unreachable']);
  const never = await createRuntime(h.deps(refused, { spend })).start(request('CEC 695.3')).done;
  assert.equal(never.status, 'failed');
  assert.match(
    never.summary ?? '',
    /Claude is stopped: this month's estimated cost reached your limit of \$200/,
  );
  assert.equal(refused.calls.length, 0);

  // Reached while a run works: the next call is not made, whatever kind of run it is.
  for (const kind of ['request', 'project_plan', 'fallback_nav'] as const) {
    spent = 10;
    const live = harness();
    const client = scriptedClient([
      { calls: [lookup('a')], before: () => (spent = 200) },
      [lookup('b')],
      'Done.',
    ]);
    const runtime = createRuntime(live.deps(client, { spend }));
    const held = await runtime.start(request('CEC 2022 695.3', { kind })).done;
    assert.equal(client.calls.length, 1, kind);
    assert.equal(held.status, 'awaiting_user', kind);
    assert.equal(held.question?.kind, 'budget');
    assert.deepEqual(held.question?.options, ['Continue', 'Stop']);
    assert.match(held.question?.text ?? '', /reached your limit of \$200\. Raise the limit in Settings/);
    // Continue while the limit still stands sends nothing and asks again.
    const still = await runtime.answer(held.id, 'Continue').done;
    assert.equal(still.status, 'awaiting_user', kind);
    assert.equal(client.calls.length, 1, kind);
    // Once the user has raised the limit, Continue goes on, and no step allowance was used up.
    spent = 10;
    const done = await runtime.answer(held.id, 'Continue').done;
    assert.equal(done.status, 'complete', kind);
    assert.equal(client.calls.length, 3, kind);
    assert.ok(!done.log.some((line) => /another allowance/.test(line.text)), kind);
  }

  // A request that failed part-way is not sent again past the limit. What the interrupted reply
  // already cost is recorded at once, so the month's spending counts it before anything is sent.
  const dropped = () => [
    { error: Error('The connection dropped.'), partial: { input_tokens: 0, output_tokens: 1_000 } },
    'Done on the second attempt.',
  ];
  const tight = harness();
  const recorded = () => tight.runs.list(50).reduce((sum, run) => sum + run.usage.estCostUsd, 0);
  const once = scriptedClient(dropped());
  // 1,000 output tokens of the test model cost $0.01: past a limit of half a cent.
  const cut = await createRuntime(
    tight.deps(once, { spend: () => spendState(recorded(), 0.005) }),
  ).start(request('CEC 2022 695.3')).done;
  assert.equal(once.calls.length, 1, 'the failed request was sent again past the limit');
  assert.equal(cut.status, 'awaiting_user');
  assert.match(cut.question?.text ?? '', /Claude is stopped/);
  assert.equal(cut.usage.output, 1_000);
  assert.equal(tight.runs.get(cut.id)!.usage.output, 1_000, 'the partial usage was recorded');
  // Below the limit, the same failure is sent again as before.
  const twice = scriptedClient(dropped());
  const retried = await createRuntime(
    harness().deps(twice, { spend: () => spendState(0.01, 200) }),
  ).start(request('CEC 2022 695.3')).done;
  assert.equal(twice.calls.length, 2);
  assert.equal(retried.status, 'complete');

  // No limit set: nothing stops, however much was spent.
  const free = scriptedClient([[lookup('a')], 'Done.']);
  const open = await createRuntime(
    harness().deps(free, { spend: () => spendState(1_000_000, 0) }),
  ).start(request('x 1.1')).done;
  assert.equal(open.status, 'complete');
});

test('a request loop sends a frozen, cached prefix and an append-only transcript', async () => {
  const h = harness();
  const client = scriptedClient([
    [lookup('695.3')],
    [{ name: 'resolve_code', input: { code_name: 'CEC', edition: '2022', section: '695.3' } }],
    'Pulled nothing yet. This is the summary.',
  ]);
  const { runId, done } = createRuntime(h.deps(client)).start(
    request('CEC 2022 695.3', { options: { ...options, accountId: 'a1' } }),
  );
  const run = await done;
  assert.equal(run.id, runId);
  assert.equal(run.status, 'complete');
  assert.equal(run.summary, 'Pulled nothing yet. This is the summary.');
  assert.equal(run.model, 'model-agent');
  assert.equal(client.calls.length, 3);

  const first = client.calls[0]!.body;
  assert.equal(first.model, 'model-agent');
  // No output cap of the app's own: the model's whole output, as the Models API reports it.
  assert.equal(first.max_tokens, 64000);
  assert.deepEqual(first.tool_choice, { type: 'auto' });
  assert.deepEqual(first.output_config, { effort: 'medium' });
  assert.deepEqual(first.cache_control, { type: 'ephemeral' });
  for (const absent of ['thinking', 'temperature', 'top_p', 'top_k', 'fallbacks', 'betas'])
    assert.ok(!(absent in first), absent);
  const system = first.system as { type: string; text: string; cache_control?: unknown }[];
  assert.equal(system.length, 1);
  assert.deepEqual(system[0]!.cache_control, { type: 'ephemeral' });
  assert.match(system[0]!.text, /planning and navigation brain of CodePull/);
  assert.doesNotMatch(system[0]!.text, /\{\{|2026-11-19|CEC 2022 695\.3/);
  assert.deepEqual(
    (first.tools as { name: string }[]).map((tool) => tool.name),
    [...allowedTools('request')],
  );
  assert.ok(client.calls.every((call) => call.hasSignal));

  // What varies per run sits after the cached prefix, in the first user message.
  const opening = messagesOf(client.calls[0]!)[0]!;
  assert.equal(opening.role, 'user');
  assert.match(String(opening.content), /<request>\nCEC 2022 695\.3\n<\/request>/);
  assert.match(String(opening.content), /date: 2026-11-19/);
  assert.match(String(opening.content), /account_id: a1 \(the account the user chose/);

  // The prefix is byte-identical and each request extends the one before it.
  for (let i = 1; i < client.calls.length; i++) {
    const before = client.calls[i - 1]!.body;
    const after = client.calls[i]!.body;
    assert.equal(JSON.stringify(after.system), JSON.stringify(before.system));
    assert.equal(JSON.stringify(after.tools), JSON.stringify(before.tools));
    const earlier = messagesOf(client.calls[i - 1]!);
    assert.deepEqual(messagesOf(client.calls[i]!).slice(0, earlier.length), earlier);
    assert.equal(messagesOf(client.calls[i]!).length, earlier.length + 2);
  }
  const results = toolResults(client.calls[1]!);
  assert.deepEqual(results, [{ id: 'toolu_0_0', isError: false, value: { ok: true, hits: [] } }]);

  const { estCostUsd, ...counts } = run.usage;
  assert.deepEqual(counts, { iterations: 3, input: 300, output: 60, cacheRead: 0, cacheWrite: 0 });
  assert.ok(Math.abs(estCostUsd - (300 * 2 + 60 * 10) / 1_000_000) < 1e-12, String(estCostUsd));
  assert.deepEqual(
    run.log.map((line) => line.text),
    ['Checking the library…', 'Resolving CEC 2022 § 695.3…', 'Finished.'],
  );
  // What the store holds is what the caller was handed.
  assert.deepEqual(h.runs.get(runId), JSON.parse(JSON.stringify(run)));
  assert.ok(h.changes >= 4);
  assert.equal(run.promptHash.length, 64);
});

test("a project plan uses the planner model, its own tools and that model's whole output", async () => {
  const h = harness();
  const client = scriptedClient(['No plan was needed.']);
  const run = await createRuntime(h.deps(client)).start({
    kind: 'project_plan',
    userText: 'A three-story office in California with an electric fire pump.',
    options,
    context: { previous_facts: [{ id: 'f1', label: 'Location', value: 'California' }] },
  }).done;
  const body = client.calls[0]!.body;
  assert.equal(run.model, 'model-planner');
  assert.equal(body.max_tokens, 128000);
  assert.deepEqual(body.output_config, { effort: 'high' });
  assert.deepEqual(
    (body.tools as { name: string }[]).map((tool) => tool.name),
    [...allowedTools('project_plan')],
  );
  assert.match(String(messagesOf(client.calls[0]!)[0]!.content), /<context>[\s\S]*"previous_facts"/);
  assert.match(String(messagesOf(client.calls[0]!)[0]!.content), /kind: project_plan/);

  // A model whose capabilities are unknown gets no effort setting and a streamed 64,000 ceiling.
  const plain = harness({ model: 'model-plain' });
  const plainClient = scriptedClient(['ok']);
  await createRuntime(plain.deps(plainClient)).start(request('CEC 2022 695.3')).done;
  assert.ok(!('output_config' in plainClient.calls[0]!.body));
  assert.equal(plainClient.calls[0]!.body.max_tokens, 64000);
  // The explicit model on a spec wins over the settings.
  const chosen = scriptedClient(['ok']);
  const explicit = await createRuntime(plain.deps(chosen)).start(request('x', { model: 'model-agent' }))
    .done;
  assert.equal(explicit.model, 'model-agent');
});

test('with nothing picked, each kind of work runs on the model chosen for it', async () => {
  // An empty setting is automatic: the shipped preference for the role, among what the key offers.
  const h = harness({ model: '', plannerModel: '' });
  const asked = scriptedClient(['Done.']);
  const quick = await createRuntime(h.deps(asked)).start(request('CEC 695.3')).done;
  assert.equal(quick.status, 'complete');
  assert.equal(quick.model, 'model-agent');
  assert.equal(asked.calls[0]!.body.model, 'model-agent');
  const planned = scriptedClient(['Drafted.']);
  const plan = await createRuntime(h.deps(planned)).start(
    request('A lab building in Sacramento', { kind: 'project_plan' }),
  ).done;
  assert.equal(plan.model, 'model-planner');
  // A plan thinks harder than a request, at the level set for planning.
  assert.deepEqual(planned.calls[0]!.body.output_config, { effort: 'high' });
  assert.deepEqual(asked.calls[0]!.body.output_config, { effort: 'medium' });
  // A pick by hand the key no longer offers is not used either.
  const gone = harness({ model: 'model-retired' });
  const again = scriptedClient(['Done.']);
  assert.equal(
    (await createRuntime(gone.deps(again)).start(request('x 1.1')).done).model,
    'model-agent',
  );
});

test('a run that cannot start fails at once without calling Claude', async () => {
  const cases: [
    Parameters<typeof harness>[0],
    Partial<ReturnType<ReturnType<typeof harness>['deps']>>,
    string,
    RegExp,
  ][] = [
    [{}, { apiKey: async () => undefined }, 'CEC 695.3', /Add your Anthropic API key/],
    [{}, { models: () => [] }, 'CEC 695.3', /No Claude model is available to your API key/],
    [{}, {}, '   ', /Enter a request/],
  ];
  for (const [settings, deps, text, message] of cases) {
    const h = harness(settings);
    const client = scriptedClient(['unreachable']);
    const run = await createRuntime(h.deps(client, deps)).start(request(text)).done;
    assert.equal(run.status, 'failed');
    assert.match(run.summary ?? '', message);
    assert.equal(client.calls.length, 0);
    assert.equal(h.runs.get(run.id)?.status, 'failed');
  }
});

test('read-only tools run first and together; browsing and writes run one at a time in order', async () => {
  const h = harness();
  const events: string[] = [];
  let browsing = 0;
  const slow = (name: string) => async () => {
    assert.equal(browsing, 0, name + ' overlapped another browse tool');
    browsing++;
    events.push('start ' + name);
    await new Promise((resolve) => setTimeout(resolve, 15));
    events.push('end ' + name);
    browsing--;
  };
  h.services
    .on('searchLibrary', (args) => {
      events.push('lookup ' + args.query);
      return [];
    })
    .on('openPage', async (args) => {
      await slow('open')();
      return page({ ref: args.ref });
    })
    .on('getSection', async () => {
      await slow('extract')();
      return section();
    })
    .on('savePull', async () => {
      await slow('save')();
      return { pull_id: 'p7', pulled_at: '2026-11-18T21:45:00.000Z', text_changed: false };
    });
  const client = scriptedClient([
    [
      lookup('one'),
      lookup('two'),
      { name: 'open_page', input: { account_id: 'a1', ref: 'r_1' } },
      { name: 'get_section', input: { account_id: 'a1', ref: 'r_1' } },
      lookup('three'),
      { name: 'save_pull', input: { candidate_id: 'c1', identity_confirmed: true } },
    ],
    'done',
  ]);
  const run = await createRuntime(h.deps(client)).start(request('CEC 2022 695.3')).done;
  assert.equal(run.status, 'complete');
  assert.deepEqual(events, [
    'lookup one',
    'lookup two',
    'start open',
    'end open',
    'start extract',
    'end extract',
    'lookup three',
    'start save',
    'end save',
  ]);
  // Every result returns in one user message, in the order Claude called.
  const results = toolResults(client.calls[1]!);
  assert.deepEqual(
    results.map((result) => result.id),
    ['toolu_0_0', 'toolu_0_1', 'toolu_0_2', 'toolu_0_3', 'toolu_0_4', 'toolu_0_5'],
  );
  assert.ok(results.every((result) => !result.isError));
  assert.equal(messagesOf(client.calls[1]!).length, 3);
  assert.deepEqual(run.result, { pullIds: ['p7'], jobIds: [] });
});

test('ask_user suspends the run and a new process resumes it with the same transcript', async () => {
  const h = harness();
  const asking: Turn[] = [
    [{ name: 'resolve_code', input: { code_name: 'IBC', section: '903.4' } }],
    {
      content: [
        { type: 'thinking', thinking: '', signature: 'sealed-reasoning-1' },
        {
          type: 'tool_use',
          id: 'toolu_q',
          name: 'ask_user',
          input: {
            question: 'Which state?',
            options: ['California', 'Wyoming'],
            allow_free_text: false,
          },
        },
      ],
    },
  ];
  const first = scriptedClient(asking);
  const before = createRuntime(h.deps(first));
  const suspended = await before.start(request('IBC 903.4')).done;
  assert.equal(suspended.status, 'awaiting_user');
  assert.deepEqual(suspended.question, {
    text: 'Which state?',
    options: ['California', 'Wyoming'],
    allowFreeText: false,
    kind: 'question',
  });
  assert.equal(first.calls.length, 2);
  assert.deepEqual(before.active(), []);
  assert.equal(suspended.log.at(-1)?.text, 'Waiting for your answer.');
  assert.equal(h.runs.get(suspended.id)?.status, 'awaiting_user');

  // A new runtime over the same store stands in for the app after a restart.
  const second = scriptedClient(['Wyoming it is.']);
  const after = createRuntime(h.deps(second));
  after.recover();
  assert.equal(h.runs.get(suspended.id)?.status, 'awaiting_user');
  assert.throws(() => after.answer(suspended.id, 'Texas'), /Choose one of the offered answers/);
  assert.throws(() => after.answer('missing', 'x'), /Run not found/);
  assert.equal(h.runs.get(suspended.id)?.status, 'awaiting_user');
  const finished = await after.answer(suspended.id, 'wyoming').done;
  assert.equal(finished.status, 'complete');
  assert.equal(finished.summary, 'Wyoming it is.');
  assert.equal(finished.question, undefined);
  assert.throws(() => after.answer(suspended.id, 'Wyoming'), /not waiting for an answer/);

  // The resumed request is the earlier transcript, unchanged, plus the answer as the tool result.
  const resumed = messagesOf(second.calls[0]!);
  const earlier = messagesOf(first.calls[1]!);
  assert.deepEqual(resumed.slice(0, earlier.length), earlier);
  assert.deepEqual(resumed[earlier.length], {
    role: 'assistant',
    content: [
      { type: 'thinking', thinking: '', signature: 'sealed-reasoning-1' },
      {
        type: 'tool_use',
        id: 'toolu_q',
        name: 'ask_user',
        input: { question: 'Which state?', options: ['California', 'Wyoming'], allow_free_text: false },
      },
    ],
  });
  assert.deepEqual(toolResults(second.calls[0]!), [
    { id: 'toolu_q', isError: false, value: { ok: true, user_answer: 'Wyoming' } },
  ]);
  assert.equal(
    JSON.stringify(second.calls[0]!.body.system),
    JSON.stringify(first.calls[0]!.body.system),
  );
  assert.equal(JSON.stringify(second.calls[0]!.body.tools), JSON.stringify(first.calls[0]!.body.tools));
  assert.equal(finished.usage.iterations, 3);
  assert.ok(finished.log.some((line) => line.text === 'You answered: Wyoming'));
});

test('a question asked beside other calls runs what came before it and nothing after', async () => {
  const h = harness();
  const client = scriptedClient([
    [
      lookup('before'),
      { name: 'ask_user', input: { question: 'Which edition?' } },
      { name: 'get_section', input: { account_id: 'a1', ref: 'r_1' } },
      { name: 'ask_user', input: { question: 'And which state?' } },
    ],
    'Thanks.',
  ]);
  const runtime = createRuntime(h.deps(client));
  const suspended = await runtime.start(request('IBC 903.4')).done;
  assert.equal(suspended.status, 'awaiting_user');
  assert.equal(suspended.question?.text, 'Which edition?');
  // A question without options is always answerable in the user's own words.
  assert.equal(suspended.question?.allowFreeText, true);
  assert.deepEqual(h.services.names(), ['searchLibrary']);
  const finished = await runtime.answer(suspended.id, '  2024\u0007 edition ').done;
  assert.equal(finished.status, 'complete');
  const results = toolResults(client.calls[1]!);
  assert.deepEqual(
    results.map((result) => [result.id, result.isError, result.value.error?.code ?? result.value.ok]),
    [
      ['toolu_0_0', false, true],
      ['toolu_0_1', false, true],
      ['toolu_0_2', true, 'needs_user'],
      ['toolu_0_3', true, 'needs_user'],
    ],
  );
  assert.equal(results[1]!.value.user_answer, '2024 edition');
  assert.deepEqual(h.services.names(), ['searchLibrary']);
});

test('a run that reaches a limit asks before spending more', async () => {
  const rounds = (n: number): Turn[] => Array.from({ length: n }, (_, i) => [lookup('q' + i)]);
  const h = harness({ budgets: { requestIterations: 2 } as never });
  const client = scriptedClient([...rounds(5), 'unreachable']);
  const runtime = createRuntime(h.deps(client));
  const held = await runtime.start(request('CEC 2022 695.3')).done;
  assert.equal(held.status, 'awaiting_user');
  assert.equal(client.calls.length, 2);
  assert.deepEqual(held.question, {
    text: 'This run reached its limit of 2 steps. Continue with another allowance of the same size?',
    options: ['Continue', 'Stop'],
    allowFreeText: false,
    kind: 'budget',
  });
  assert.throws(() => runtime.answer(held.id, ''), /Enter an answer/);
  // One more allowance of the same size: two more rounds, then the question again.
  const again = await runtime.answer(held.id, 'continue').done;
  assert.equal(again.status, 'awaiting_user');
  assert.equal(again.question?.kind, 'budget');
  assert.equal(client.calls.length, 4);
  const stopped = await runtime.answer(held.id, 'Stop').done;
  assert.equal(stopped.status, 'cancelled');
  assert.equal(stopped.summary, 'Stopped at the limit.');
  assert.equal(client.calls.length, 4);
  assert.equal(h.runs.get(held.id)?.status, 'cancelled');

  // A run that finishes inside its extra allowance completes normally.
  const enough = harness({ budgets: { requestIterations: 2 } as never });
  const short = scriptedClient([...rounds(2), 'All done.']);
  const shortRuntime = createRuntime(enough.deps(short));
  const paused = await shortRuntime.start(request('CEC 2022 695.3')).done;
  const completed = await shortRuntime.answer(paused.id, 'Continue').done;
  assert.equal(completed.status, 'complete');
  assert.equal(completed.summary, 'All done.');
  assert.equal(completed.usage.iterations, 3);

  // Tokens never stop a run: a heavy turn goes on to the next one.
  const tokens = harness();
  const heavy = scriptedClient([
    {
      calls: [lookup('a')],
      usage: { input_tokens: 900_000, cache_read_input_tokens: 1_200_000, output_tokens: 250_000 },
    },
    'Done after a heavy turn.',
  ]);
  const heavyRun = await createRuntime(tokens.deps(heavy)).start(request('x 1.1')).done;
  assert.equal(heavyRun.status, 'complete');
  assert.equal(heavy.calls.length, 2);

  // Time stops a run the way steps do.

  const slow = harness();
  const dawdle = scriptedClient([
    { calls: [lookup('a')], before: () => (slow.clock.now += 61 * 60_000) },
    'unreachable',
  ]);
  const overTime = await createRuntime(slow.deps(dawdle)).start(request('x 1.1')).done;
  assert.match(overTime.question?.text ?? '', /time limit of 60 minutes/);
  // Time spent waiting for the answer is not charged to the next allowance.
  slow.clock.now += 3 * 60 * 60_000;
  const resumedClient = scriptedClient(['Finished after the wait.']);
  const resumed = await createRuntime(slow.deps(resumedClient)).answer(overTime.id, 'Continue').done;
  assert.equal(resumed.status, 'complete');
});

test('stopping a run cancels the model call or the tool in flight', async () => {
  const h = harness();
  const client = scriptedClient([{ hang: true }]);
  const runtime = createRuntime(h.deps(client));
  const started = runtime.start(request('CEC 2022 695.3'));
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(runtime.active(), [started.runId]);
  runtime.stop(started.runId);
  const cancelled = await started.done;
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.summary, 'Stopped.');
  assert.deepEqual(runtime.active(), []);
  assert.equal(h.runs.get(started.runId)?.status, 'cancelled');

  // Mid-tool: the service sees the abort signal, and no further model call is made.
  const working = harness();
  working.services.on('getSection', (_args, ctx) => {
    return new Promise((_resolve, reject) => {
      ctx.signal.addEventListener('abort', () => reject(new Error('aborted by signal')), { once: true });
    });
  });
  const toolClient = scriptedClient([
    [{ name: 'get_section', input: { account_id: 'a1', ref: 'r_1' } }],
    'unreachable',
  ]);
  const toolRuntime = createRuntime(working.deps(toolClient));
  const busy = toolRuntime.start(request('CEC 2022 695.3'));
  await new Promise((resolve) => setTimeout(resolve, 5));
  await toolRuntime.stopAll();
  assert.equal((await busy.done).status, 'cancelled');
  assert.equal(toolClient.calls.length, 1);

  // A suspended run can be dismissed without resuming it.
  const waiting = harness();
  const asker = scriptedClient([[{ name: 'ask_user', input: { question: 'Which edition?' } }]]);
  const waitingRuntime = createRuntime(waiting.deps(asker));
  const asked = await waitingRuntime.start(request('IBC 903.4')).done;
  waitingRuntime.stop(asked.id);
  assert.equal(waiting.runs.get(asked.id)?.status, 'cancelled');
  assert.throws(() => waitingRuntime.answer(asked.id, '2024'), /not waiting for an answer/);
});

test('refusals, truncation and provider errors end the run without running that turn’s tools', async () => {
  const save = { name: 'save_pull', input: { candidate_id: 'c1', identity_confirmed: true } };
  const cases: [Turn, RegExp][] = [
    [{ stop_reason: 'refusal', content: [] }, /Claude declined this request/],
    [{ stop_reason: 'refusal', calls: [save] }, /Claude declined this request/],
    [{ stop_reason: 'max_tokens', calls: [save] }, /output or context limit/],
    [{ stop_reason: 'model_context_window_exceeded', text: 'partial' }, /output or context limit/],
    [{ error: apiError(401, 'authentication_error') }, /rejected the API key/],
    [{ error: apiError(403, 'permission_error') }, /rejected the API key or model access/],
    [{ error: apiError(404, 'not_found_error') }, /model is not available to this API key/],
    [{ error: apiError(402, 'billing_error') }, /rejected billing/],
    [{ error: apiError(429, 'rate_limit_error') }, /rate or usage limit/],
    [{ error: apiError(400, 'invalid_request_error') }, /rejected the request \(HTTP 400\)/],
    [{ error: apiError(529, 'overloaded_error') }, /could not complete the request/],
    [{ error: new Anthropic.APIConnectionError({ message: 'socket closed' }) }, /could not be reached/],
  ];
  for (const [turn, message] of cases) {
    const h = harness();
    const client = scriptedClient([turn, 'unreachable']);
    const run = await createRuntime(h.deps(client)).start(request('CEC 2022 695.3')).done;
    assert.equal(run.status, 'failed', String(message));
    assert.match(run.summary ?? '', message);
    assert.doesNotMatch(run.summary ?? '', /provider text/);
    // One call only: an invalid key or a refusal is never retried by the loop.
    assert.equal(client.calls.length, 1);
    assert.deepEqual(h.services.calls, []);
  }
});

test('a turn whose streamed tool input could not be read is asked for again, twice at most', async () => {
  const garbled = { error: new SyntaxError('Unexpected end of JSON input') };
  const h = harness();
  const client = scriptedClient([garbled, garbled, [lookup('x')], 'Recovered.']);
  const run = await createRuntime(h.deps(client)).start(request('CEC 2022 695.3')).done;
  assert.equal(run.status, 'complete');
  assert.equal(client.calls.length, 4);
  // The failed attempts were the same request, not new turns.
  assert.deepEqual(client.calls[0]!.body, client.calls[1]!.body);
  assert.deepEqual(client.calls[1]!.body, client.calls[2]!.body);
  assert.equal(run.usage.iterations, 2);

  const stuck = harness();
  const never = scriptedClient([garbled, garbled, garbled, 'unreachable']);
  const failed = await createRuntime(stuck.deps(never)).start(request('CEC 2022 695.3')).done;
  assert.equal(failed.status, 'failed');
  assert.equal(never.calls.length, 3);
});

test('three failed tool calls in a row stop the run, and a success resets the count', async () => {
  const bad = { name: 'verify', input: {} };
  const h = harness();
  const client = scriptedClient([[bad], [lookup('ok')], [bad], [bad], [bad], 'unreachable']);
  const run = await createRuntime(h.deps(client)).start(request('CEC 2022 695.3')).done;
  assert.equal(run.status, 'failed');
  assert.match(run.summary ?? '', /repeated tool errors/);
  assert.equal(client.calls.length, 5);
  assert.equal(toolResults(client.calls[1]!)[0]!.isError, true);
  assert.equal(toolResults(client.calls[1]!)[0]!.value.error.code, 'invalid_args');
});

test('the fallback opt-in is sent only to models flagged for it and is dropped if the API rejects it', async () => {
  const h = harness({ model: 'model-safe' });
  const client = scriptedClient([
    { error: apiError(400, 'invalid_request_error') },
    [lookup('x')],
    'Done without fallbacks.',
  ]);
  const run = await createRuntime(h.deps(client)).start(request('CEC 2022 695.3')).done;
  assert.equal(run.status, 'complete');
  assert.equal(client.calls.length, 3);
  assert.equal(client.calls[0]!.body.fallbacks, 'default');
  assert.deepEqual(client.calls[0]!.body.betas, ['server-side-fallback-2026-07-01']);
  for (const later of client.calls.slice(1)) {
    assert.ok(!('fallbacks' in later.body));
    assert.ok(!('betas' in later.body));
  }
  // Without the opt-in a second rejection is final.
  const rejected = harness({ model: 'model-safe' });
  const twice = scriptedClient([
    { error: apiError(400, 'invalid_request_error') },
    { error: apiError(400, 'invalid_request_error') },
    'unreachable',
  ]);
  const failed = await createRuntime(rejected.deps(twice)).start(request('CEC 2022 695.3')).done;
  assert.equal(failed.status, 'failed');
  assert.equal(twice.calls.length, 2);
});

test('after a fallback only the serving model’s tool calls run, and its turn is echoed as the API requires', async () => {
  const hop = {
    type: 'fallback',
    from: { model: 'model-safe' },
    to: { model: 'model-fallback' },
    trigger: { type: 'refusal', category: 'cyber' },
  };
  const content = [
    { type: 'thinking', thinking: '', signature: 'declined-model' },
    { type: 'text', text: 'Partial words from the model that declined.' },
    {
      type: 'tool_use',
      id: 'toolu_declined',
      name: 'save_pull',
      input: { candidate_id: 'c9', identity_confirmed: true },
    },
    hop,
    { type: 'thinking', thinking: '', signature: 'serving-model' },
    { type: 'tool_use', id: 'toolu_served', name: 'search_library', input: { query: 'x' } },
  ];
  const turn = readTurn(content as never);
  assert.deepEqual(turn.echo, [content[1], content[3], content[4], content[5]]);
  assert.deepEqual(
    turn.calls.map((call) => call.id),
    ['toolu_served'],
  );
  assert.equal(turn.text, '');

  const h = harness({ model: 'model-safe' });
  const client = scriptedClient([
    {
      content,
      usage: {
        input_tokens: 70,
        output_tokens: 9,
        iterations: [
          {
            type: 'message',
            model: 'model-safe',
            input_tokens: 50,
            output_tokens: 5,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
          },
          {
            type: 'fallback_message',
            model: 'model-fallback',
            input_tokens: 70,
            output_tokens: 9,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
          },
        ],
      },
    },
    'Finished on the fallback model.',
  ]);
  const run = await createRuntime(h.deps(client)).start(request('CEC 2022 695.3')).done;
  assert.equal(run.status, 'complete');
  assert.deepEqual(h.services.names(), ['searchLibrary']);
  const sent = messagesOf(client.calls[1]!);
  assert.deepEqual(sent[1], { role: 'assistant', content: turn.echo });
  assert.deepEqual(
    toolResults(client.calls[1]!).map((result) => result.id),
    ['toolu_served'],
  );
  // Every attempt is counted, each at its own model's price. The harness prices only the fallback model.
  assert.equal(run.usage.input, 50 + 70 + 100);
  assert.equal(run.usage.output, 5 + 9 + 20);
  assert.equal(run.usage.estCostUsd, (70 * 5 + 9 * 25) / 1_000_000);
});

test('a finished run is stored compactly and a suspended one is stored whole', async () => {
  const h = harness();
  const rounds: Turn[] = Array.from({ length: 6 }, (_, i) => ({
    content: [
      { type: 'thinking', thinking: '', signature: 'sig-' + i },
      {
        type: 'tool_use',
        id: 'toolu_r' + i,
        name: i === 2 ? 'verify' : 'search_library',
        input: i === 2 ? {} : { query: 'q' + i },
      },
    ],
  }));
  const client = scriptedClient([
    ...rounds,
    [{ name: 'ask_user', input: { question: 'Continue?' } }],
    'Done.',
  ]);
  const runtime = createRuntime(h.deps(client));
  const suspended = await runtime.start(request('CEC 2022 695.3')).done;
  const whole = h.runs.get(suspended.id)!.messages as any[];
  assert.equal(whole[0].role, 'codepull.meta');
  assert.ok(!whole[0].compacted);
  assert.equal(JSON.stringify(whole).match(/"type":"thinking"/g)?.length, 6);
  assert.ok(!JSON.stringify(whole).includes('[digest]'));
  assert.deepEqual(whole.slice(1), [...messagesOf(client.calls.at(-1)!), whole.at(-1)]);

  const finished = await runtime.answer(suspended.id, 'yes').done;
  const stored = finished.messages as any[];
  assert.equal(stored[0].compacted, true);
  assert.equal(stored[0].pending, undefined);
  const text = JSON.stringify(stored);
  assert.ok(!text.includes('"type":"thinking"'));
  // 1 opening + 7 rounds of (assistant, results) + the final answer = 16 messages. The last six are kept as they were.
  assert.equal(stored.length - 1, 16);
  const resultsOf = (message: any) =>
    message.content.filter((block: any) => block.type === 'tool_result');
  assert.equal(resultsOf(stored[3])[0].content, '[digest] search_library: ok');
  assert.equal(resultsOf(stored[7])[0].content, '[digest] verify: error invalid_args');
  assert.equal(resultsOf(stored[7])[0].is_error, true);
  assert.match(resultsOf(stored[13])[0].content, /"ok":true/);
  assert.match(resultsOf(stored[15])[0].content, /"user_answer":"yes"/);
  assert.equal(stored.at(-1).content[0].text, 'Done.');
  // Tool calls stay readable, so a finished run can still be followed step by step.
  assert.equal(stored[2].content[0].name, 'search_library');

  // The function leaves a short transcript alone apart from the reasoning.
  const short = [
    { role: 'user', content: 'hi' },
    {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: '', signature: 's' },
        { type: 'text', text: 'hello' },
      ],
    },
  ];
  assert.deepEqual(compactTranscript(short as never), [
    { role: 'user', content: 'hi' },
    { role: 'assistant', content: [{ type: 'text', text: 'hello' }] },
  ]);
});

test('runs left working when the app closed are marked interrupted, and waiting runs are kept', async () => {
  const h = harness();
  const hanging = scriptedClient([{ hang: true }]);
  const crashed = createRuntime(h.deps(hanging));
  const lost = crashed.start(request('CEC 2022 695.3'));
  const asker = scriptedClient([[{ name: 'ask_user', input: { question: 'Which edition?' } }]]);
  const waiting = await createRuntime(h.deps(asker)).start(request('IBC 903.4')).done;
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(h.runs.get(lost.runId)?.status, 'running');

  // A fresh runtime stands in for the next launch: it knows nothing of the old process's work.
  const next = createRuntime(h.deps(scriptedClient([])));
  next.recover();
  const interrupted = h.runs.get(lost.runId)!;
  assert.equal(interrupted.status, 'failed');
  assert.match(interrupted.summary ?? '', /Interrupted when CodePull closed/);
  assert.equal(h.runs.get(waiting.id)?.status, 'awaiting_user');
  // A runtime does not mark its own working runs as interrupted.
  const own = createRuntime(h.deps(scriptedClient([{ hang: true }])));
  const mine = own.start(request('CEC 2022 695.3'));
  own.recover();
  assert.equal(h.runs.get(mine.runId)?.status, 'running');
  await own.stopAll();
  await crashed.stopAll();
});

test('a resumed run whose prompt changed drops its sealed reasoning once and continues', async () => {
  const h = harness();
  const first = scriptedClient([
    {
      content: [
        { type: 'thinking', thinking: '', signature: 'sealed-under-old-prompt' },
        { type: 'tool_use', id: 'toolu_q', name: 'ask_user', input: { question: 'Which edition?' } },
      ],
    },
  ]);
  const suspended = await createRuntime(h.deps(first)).start(request('IBC 903.4')).done;
  const oldHash = suspended.promptHash;
  // The user changes a limit that the system prompt states, so the prefix is no longer the same.
  h.settings = { ...h.settings, budgets: { ...h.settings.budgets, maxPlanItems: 12 } };
  const second = scriptedClient(['Using 2024.']);
  const finished = await createRuntime(h.deps(second)).answer(suspended.id, '2024').done;
  assert.equal(finished.status, 'complete');
  assert.notEqual(finished.promptHash, oldHash);
  const sent = JSON.stringify(second.calls[0]!.body.messages);
  assert.ok(!sent.includes('sealed-under-old-prompt'));
  assert.ok(sent.includes('toolu_q'));
  assert.match((second.calls[0]!.body.system as { text: string }[])[0]!.text, /at most 12 items/);
  assert.notEqual(
    JSON.stringify(second.calls[0]!.body.system),
    JSON.stringify(first.calls[0]!.body.system),
  );

  // With nothing changed, the reasoning goes back exactly as it came.
  const same = harness();
  const a = scriptedClient([
    {
      content: [
        { type: 'thinking', thinking: '', signature: 'kept' },
        { type: 'tool_use', id: 'toolu_q', name: 'ask_user', input: { question: 'Which edition?' } },
      ],
    },
  ]);
  const held = await createRuntime(same.deps(a)).start(request('IBC 903.4')).done;
  const b = scriptedClient(['ok']);
  await createRuntime(same.deps(b)).answer(held.id, '2024').done;
  assert.ok(JSON.stringify(b.calls[0]!.body.messages).includes('"signature":"kept"'));
});

test('progress from services reaches the run log, bounded and free of secrets', async () => {
  const h = harness();
  // What the service was called with. A check inside the service would only become a tool error.
  let seen: { runId: string; kind: string; options: unknown } | undefined;
  h.services.on('getSection', async (_args, ctx) => {
    ctx.progress('Opening California Electrical Code 2022…');
    ctx.progress('Waiting 12 s before the next page load… Cookie: sid=abc123def456');
    for (let i = 0; i < 230; i++) ctx.progress('Step ' + i);
    seen = { runId: ctx.runId, kind: ctx.kind, options: ctx.options };
    return section();
  });
  const client = scriptedClient([
    [{ name: 'get_section', input: { account_id: 'a1', ref: 'r_1' } }],
    'Done.',
  ]);
  const run = await createRuntime(h.deps(client)).start(
    request('CEC 2022 695.3', {
      options: {
        accountId: 'a1',
        includeDocx: true,
        forceRefresh: false,
        sourceUrl: 'https://up.codes/viewer/x',
      },
    }),
  ).done;
  assert.equal(run.status, 'complete');
  assert.equal(seen?.runId.length, 36);
  assert.equal(seen?.kind, 'request');
  // The page the user gave travels with the call, so the services can apply it.
  assert.deepEqual(seen?.options, {
    accountId: 'a1',
    includeDocx: true,
    forceRefresh: false,
    sourceUrl: 'https://up.codes/viewer/x',
  });
  assert.equal(run.log.length, 200);
  assert.equal(run.log.at(-1)?.text, 'Finished.');
  assert.ok(!JSON.stringify(run.log).includes('abc123def456'));
  const opening = String(messagesOf(client.calls[0]!)[0]!.content);
  assert.match(opening, /word_document_requested: yes/);
  // Claude is told there is a page and what the software does with it, never the address.
  assert.match(opening, /source_page: supplied by the user\. The software keeps the address/);
  assert.ok(!JSON.stringify(client.calls[0]!.body).includes('up.codes/viewer/x'));
});

test('a run without a supplied page carries none to the services', async () => {
  const h = harness();
  let options: unknown;
  h.services.on('getSection', async (_args, ctx) => {
    options = ctx.options;
    return section();
  });
  const client = scriptedClient([
    [{ name: 'get_section', input: { account_id: 'a1', ref: 'r_1' } }],
    'Done.',
  ]);
  await createRuntime(h.deps(client)).start(request('CEC 2022 695.3')).done;
  assert.ok(options && !('sourceUrl' in (options as object)));
  assert.ok(!String(messagesOf(client.calls[0]!)[0]!.content).includes('source_page'));
});

test('unattended runs navigate or triage within their own tools and cannot stop to ask', async () => {
  for (const kind of ['fallback_nav', 'xref_expand'] as const) {
    const h = harness();
    const client = scriptedClient([
      [{ name: 'ask_user', input: { question: 'Which page?' } }],
      [{ name: 'plan_pulls', input: { title: 'x', items: [] } }],
      kind === 'fallback_nav' ? 'Not found after a few steps.' : 'Nothing relevant to queue.',
    ]);
    const run = await createRuntime(h.deps(client)).start({
      kind,
      userText: 'Find the page for § 903.4.1.',
      options: { accountId: 'a1', includeDocx: false, forceRefresh: false },
      context: { target: { jurisdiction: 'colorado', code_id: 'ifc-2024', section: '903.4.1' } },
    }).done;
    // The question was refused as a tool error, so the run kept going instead of waiting.
    assert.equal(run.status, 'complete', kind);
    assert.equal(run.question, undefined);
    assert.equal(run.model, 'model-agent');
    const refused = toolResults(client.calls[1]!)[0]!;
    assert.equal(refused.isError, true);
    assert.equal(refused.value.error.code, 'invalid_args');
    const offered = (client.calls[0]!.body.tools as { name: string }[]).map((tool) => tool.name);
    assert.deepEqual(offered, [...allowedTools(kind)]);
    assert.ok(!offered.includes('ask_user') && !offered.includes('plan_pulls'));
    assert.match(String(messagesOf(client.calls[0]!)[0]!.content), new RegExp('kind: ' + kind));
    assert.equal(client.calls[0]!.body.max_tokens, 64000);
    assert.deepEqual(h.services.calls, []);
  }
});

test('a run’s log lines say what it did and why it ended, in codes and counts, never in words', async () => {
  type Line = { event: string; data: Record<string, unknown>; refs: object; level?: string };
  const record = (lines: Line[]) => ({
    logEvent: (event: string, data: Record<string, unknown>, refs: object, level?: string) =>
      lines.push({ event, data, refs, level }),
  });
  const lines: Line[] = [];
  const h = harness();
  h.services.on('searchLibrary', () => []);
  const client = scriptedClient([
    [lookup('Invented phrase'), { name: 'verify', input: {} }],
    'All done with an Invented answer.',
  ]);
  const run = await createRuntime(h.deps(client, record(lines))).start(
    request('Secret Zeta request for 695.3'),
  ).done;
  assert.equal(run.status, 'complete');
  assert.deepEqual(
    lines.map((l) => l.event),
    ['run.started', 'run.working', 'run.call', 'run.tool', 'run.tool', 'run.call', 'run.ended'],
  );
  assert.ok(lines.every((l) => (l.refs as { runId?: string }).runId === run.id));
  const failedTool = lines.find((l) => l.event === 'run.tool' && l.data.ok === false)!;
  assert.deepEqual(
    [failedTool.data.tool, failedTool.data.code, failedTool.level],
    ['verify', 'invalid_args', 'warn'],
  );
  const call = lines.find((l) => l.event === 'run.call')!;
  assert.deepEqual(call.data.calls, ['search_library', 'verify']);
  assert.equal(typeof call.data.ms, 'number');
  const ended = lines.at(-1)!;
  assert.equal(ended.data.reason, 'finished');
  assert.equal(ended.data.status, 'complete');
  assert.equal(ended.data.steps, 2);
  assert.deepEqual(ended.data.tools, { search_library: 1, verify: 1 });
  assert.deepEqual(ended.data.toolErrors, { invalid_args: 1 });
  assert.equal(typeof ended.data.costUsd, 'number');
  // Nothing the user typed, nothing Claude wrote, nothing a tool was given.
  assert.doesNotMatch(JSON.stringify(lines), /Secret Zeta|Invented/);

  // A provider error ends the run with its status, after the failed call says the same.
  const failed: Line[] = [];
  const busy = scriptedClient([{ error: apiError(429, 'rate_limit_error') }, 'unreachable']);
  await createRuntime(harness().deps(busy, record(failed))).start(request('CEC 2022 695.3')).done;
  assert.deepEqual(
    failed.filter((l) => l.event === 'run.call_failed').map((l) => [l.data.httpStatus, l.data.kind]),
    [[429, 'RateLimitError']],
  );
  const end = failed.at(-1)!;
  assert.deepEqual(
    [end.event, end.data.status, end.data.reason, end.data.httpStatus, end.level],
    ['run.ended', 'failed', 'api_error', 429, 'error'],
  );
});
