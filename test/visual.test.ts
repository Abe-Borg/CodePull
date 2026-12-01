// The screenshot navigator on its own, with a fake page and a recorded Claude: which errors Claude
// may adjust, and which end the look at once.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cannotLook,
  lookForSection,
  targetName,
  VISUAL_LIMITS,
  VisualGiveUp,
  type VisualDeps,
  type VisualPage,
} from '../src/agent/visual';
import { fallbackTokensPerCall, spendState } from '../src/agent/budget';
import { BlockedError, Halted, type SourceCapture } from '../src/sites/adapter';
import type { PageMark } from '../src/extract/marks';

type Block = { type: string };

const marks: PageMark[] = [
  { n: 1, kind: 'block' },
  { n: 2, kind: 'block' },
  { n: 3, kind: 'link', href: 'https://up.codes/pricing' },
];
const captured = { tree: { meta: { heuristicsUsed: [] } } } as unknown as SourceCapture;

type Step =
  { name: string; input: object; thinking?: boolean } | { content: object[]; stop_reason: string };
interface Body {
  max_tokens: number;
  system: string;
  tool_choice: unknown;
  output_config?: unknown;
  tools: { name: string; strict?: boolean; input_schema: Record<string, unknown> }[];
  messages: { role: string; content: { type: string; content?: string; text?: string }[] }[];
}

function setup(
  steps: Step[],
  capture: () => Promise<SourceCapture>,
  modelInfo?: VisualDeps['modelInfo'],
  usage = { input_tokens: 10, output_tokens: 2 },
  target: Partial<VisualDeps['target']> = {},
  extra: Partial<VisualDeps> = {},
) {
  const calls: Body[] = [];
  const replies: object[][] = [];
  const opened: string[] = [];
  // How often the page was marked or pictured.
  const looked = { marks: 0, screenshots: 0 };
  const page: VisualPage = {
    marks: async () => (looked.marks++, marks),
    screenshot: async () => (looked.screenshots++, Buffer.from('png')),
    clearMarks: async () => {},
    open: async (href) => (opened.push(href), true),
    scroll: async () => true,
    pinStart: async () => true,
    selectTo: async () => true,
    capture,
  };
  const client = {
    beta: {
      messages: {
        stream(body: Body) {
          calls.push(JSON.parse(JSON.stringify(body)));
          const step = steps.shift();
          const n = calls.length;
          return {
            finalMessage: async () => {
              if (!step) throw new Error('No step left.');
              const content =
                'content' in step
                  ? step.content
                  : [
                      // Sealed reasoning, as the API returns it with the thinking text omitted.
                      ...(step.thinking
                        ? [{ type: 'thinking', thinking: '', signature: 'sig_' + n }]
                        : []),
                      { type: 'tool_use', id: 'tu_' + n, name: step.name, input: step.input },
                    ];
              replies.push(JSON.parse(JSON.stringify(content)));
              return {
                content,
                stop_reason: 'content' in step ? step.stop_reason : 'tool_use',
                usage,
              };
            },
          };
        },
      },
    },
  };
  const run = () =>
    lookForSection({
      client: client as never,
      model: 'a-model',
      modelInfo,
      secrets: ['sk-ant-test-key-000000000000000000000'],
      target: { jurisdiction: 'j', codeId: 'c', edition: '2022', section: '1.1', ...target } as never,
      codeName: 'c 2022 (j)',
      page,
      permitted: (href) => !href.includes('pricing'),
      progress: () => {},
      usage: () => {},
      ...extra,
    });
  const lastResult = () =>
    calls
      .at(-1)!
      .messages.at(-1)!
      .content.find((b) => b.type === 'tool_result')?.content ?? '';
  return { run, calls, replies, opened, lastResult, page, looked };
}
/** The words sent with the first screenshot. */
const firstWords = (calls: Body[]) =>
  calls[0]!.messages[0]!.content.find((b) => b.type === 'text')?.text ?? '';
const start = { name: 'mark_start', input: { mark: 1 } };
const end = { name: 'mark_end', input: { mark: 2, include: false } };

for (const reason of ['session_expired', 'challenge', 'rate_limited', 'paywall'] as const)
  test(`a ${reason} stop met while reading the selection ends the look, for the queue to handle`, async () => {
    const stop = new BlockedError(reason, 'The site stopped this account.');
    const { run, calls } = setup([start, end, end], async () => {
      throw stop;
    });
    await assert.rejects(run(), (error) => error === stop);
    assert.equal(calls.length, 2, 'Claude was asked again after a stop');
  });

test('a pause or the user taking the window ends the look too', async () => {
  const halted = new Halted('Pulling is paused.');
  const { run, calls } = setup([start, end, end], async () => {
    throw halted;
  });
  await assert.rejects(run(), (error) => error === halted);
  assert.equal(calls.length, 2);
});

test("the reader's refusal of a selection goes back to Claude, who may move the boundary", async () => {
  let tries = 0;
  const { run, calls, lastResult } = setup([start, end, end], async () => {
    if (tries++ === 0)
      throw new BlockedError('layout_changed', 'The selection extends into another numbered section.');
    return captured;
  });
  assert.equal(await run(), captured);
  assert.equal(calls.length, 3);
  assert.match(lastResult(), /could not read that selection: The selection extends into another/);
});

test('a link the app may not open is refused without opening anything', async () => {
  const { run, opened, lastResult } = setup(
    [
      { name: 'open_link', input: { mark: 3 } },
      { name: 'give_up', input: { reason: 'Not here.' } },
    ],
    async () => captured,
  );
  await assert.rejects(run(), /Claude could not find it: Not here\./);
  assert.deepEqual(opened, []);
  assert.match(lastResult(), /not an openable link/);
});

test('Claude chooses each step with strict pointing tools, one call at most, and room to think', async () => {
  const { run, calls } = setup([start, end], async () => captured);
  assert.equal(await run(), captured);
  for (const body of calls) {
    // Forced tool choice is refused by current models: Claude is asked for exactly one call.
    assert.deepEqual(body.tool_choice, { type: 'auto', disable_parallel_tool_use: true });
    assert.match(body.system, /exactly one tool call/);
    assert.deepEqual(
      body.tools.map((t) => t.name),
      ['mark_start', 'mark_end', 'scroll', 'open_link', 'give_up'],
    );
    for (const tool of body.tools) {
      assert.equal(tool.strict, true, tool.name);
      assert.equal(tool.input_schema.additionalProperties, false, tool.name);
      assert.ok((tool.input_schema.required as string[]).length > 0, tool.name);
      // Strict schemas take no numeric or length bounds; app code checks those.
      assert.doesNotMatch(JSON.stringify(tool.input_schema), /minimum|maxLength/, tool.name);
    }
    // Thinking cannot be turned off on current models, so a step has room for it: no output cap
    // of the app's own, and 64,000 only because this model's own limit is not known.
    assert.equal(body.max_tokens, fallbackTokensPerCall);
    assert.equal(body.max_tokens, 64_000);
    assert.equal(body.output_config, undefined, 'no effort unless one was fitted to the model');
  }
  assert.deepEqual(calls[0]!.tools, calls[1]!.tools, 'the tools stay the same for the whole look');
});

test("the model's own limits and controls shape each step", async () => {
  const small = setup(
    [start, end],
    async () => captured,
    { maxOutputTokens: 8_192 },
    undefined,
    {},
    { effort: 'medium' },
  );
  await small.run();
  for (const body of small.calls) {
    assert.equal(body.max_tokens, 8_192, 'never more than the model can write');
    assert.deepEqual(body.output_config, { effort: 'medium' });
  }
  const large = setup([start, end], async () => captured, { maxOutputTokens: 128_000 });
  await large.run();
  assert.equal(
    large.calls[0]!.max_tokens,
    128_000,
    'the model’s whole output, with no cap of the app’s',
  );
  const loose = setup([start, end], async () => captured, { structuredOutputs: false });
  await loose.run();
  assert.ok(
    loose.calls[0]!.tools.every((t) => !('strict' in t)),
    'strict only where it is supported',
  );
});

test('reasoning goes back unchanged until the next screenshot, and only user turns lose screenshots', async () => {
  const { run, calls, replies } = setup(
    [
      // Refused without a new screenshot: the reasoning before it stays valid and goes back.
      { name: 'open_link', input: { mark: 3 }, thinking: true },
      { name: 'mark_start', input: { mark: 1 }, thinking: true },
      { ...end, thinking: true },
    ],
    async () => captured,
  );
  assert.equal(await run(), captured);
  assert.equal(calls.length, 3);
  const [first, second, third] = calls as [Body, Body, Body];
  // Without a new screenshot the request is the one before it with turns appended.
  assert.deepEqual(second.messages.slice(0, first.messages.length), first.messages);
  assert.deepEqual(second.messages[1], { role: 'assistant', content: replies[0] });
  // A new screenshot replaces the one before it, which edits that user turn, so the reasoning
  // produced before it is left out. The tool calls stay exactly as Claude sent them.
  const blocks = (body: Body, role: string) =>
    body.messages.filter((m) => m.role === role).flatMap((m) => m.content);
  assert.equal(blocks(third, 'assistant').filter((b) => b.type === 'thinking').length, 0);
  assert.deepEqual(
    third.messages.filter((m) => m.role === 'assistant').map((m) => m.content),
    replies.slice(0, 2).map((content) => content.filter((b) => (b as Block).type !== 'thinking')),
  );
  assert.equal(blocks(third, 'user').filter((b) => b.type === 'image').length, 1);
  assert.ok(
    third.messages.at(-1)!.content.some((b) => b.type === 'image'),
    'the newest is sent',
  );
  assert.equal(third.messages[0]!.content[0]!.text, '[An earlier screenshot.]');
  for (const body of calls)
    assert.equal(blocks(body, 'assistant').filter((b) => b.type === 'image').length, 0);
});

test('a step cut off at its output limit is a give-up, and nothing in it is carried out', async () => {
  const { run, calls, opened } = setup(
    [
      {
        content: [
          { type: 'thinking', thinking: '', signature: 'sig' },
          { type: 'tool_use', id: 'tu_1', name: 'open_link', input: {} },
        ],
        stop_reason: 'max_tokens',
      },
    ],
    async () => captured,
  );
  await assert.rejects(run(), /reached the most this model can write in one step/);
  assert.equal(calls.length, 1);
  assert.deepEqual(opened, []);
});

test('a whole chapter is not looked for: no screenshot is taken and Claude is not asked', async () => {
  const { run, calls, looked, opened } = setup(
    [start, end],
    async () => captured,
    undefined,
    undefined,
    { section: '12', scope: { kind: 'chapter' } },
  );
  await assert.rejects(run(), (error) => {
    assert.ok(error instanceof VisualGiveUp);
    assert.match(error.message, /A whole chapter cannot be found by looking at the page/);
    assert.match(error.message, new RegExp(VISUAL_LIMITS.actions + ' steps'));
    assert.match(error.message, /Claude was not asked/);
    return true;
  });
  assert.equal(calls.length, 0, 'no request to Claude');
  assert.deepEqual(looked, { marks: 0, screenshots: 0 });
  assert.deepEqual(opened, []);
  // The same answer, for a caller that asks before it opens a page or records a run.
  assert.match(cannotLook({ scope: { kind: 'chapter' } }) ?? '', /whole chapter/);
  for (const scope of [undefined, { kind: 'section' }, { kind: 'article' }] as const)
    assert.equal(cannotLook({ scope }), undefined);
  assert.equal(cannotLook({ scope: { kind: 'subsection', marker: '(B)' } }), undefined);
});

test('the target is named as its heading names it, by its scope', async () => {
  assert.equal(targetName({ section: '695.3' }), '§ 695.3');
  assert.equal(targetName({ section: '695.3', scope: { kind: 'section' } }), '§ 695.3');
  assert.equal(targetName({ section: '695', scope: { kind: 'article' } }), 'Article 695');
  assert.equal(targetName({ section: '12', scope: { kind: 'chapter' } }), 'Chapter 12');

  const plain = setup([start, end], async () => captured);
  await plain.run();
  assert.match(firstWords(plain.calls), /\nFind § 1\.1 of c 2022 \(j\)\.\nNothing is marked yet\./);

  const article = setup([start, end], async () => captured, undefined, undefined, {
    section: '695',
    scope: { kind: 'article' },
  });
  await article.run();
  assert.match(firstWords(article.calls), /Find Article 695 of c 2022 \(j\)\./);
  assert.doesNotMatch(firstWords(article.calls), /§ 695/);
  assert.match(
    firstWords(article.calls),
    /whole article: it starts at the heading that reads "Article 695"/,
  );

  const part = setup([start, end], async () => captured, undefined, undefined, {
    section: '695.4(B)',
    scope: { kind: 'subsection', marker: '(B)' },
  });
  await part.run();
  assert.match(firstWords(part.calls), /Find § 695\.4\(B\) of c 2022 \(j\)\./);
  assert.match(
    firstWords(part.calls),
    /one part of a section: it starts at the block that carries its own marker, \(B\)/,
  );
  // The system prompt is the same for every scope: what varies is said with each screenshot.
  assert.equal(part.calls[0]!.system, plain.calls[0]!.system);
  assert.match(plain.calls[0]!.system, /a whole article \(Article 695\)/);
});

test('a reply without a tool call is a give-up', async () => {
  const { run, calls } = setup(
    [{ content: [{ type: 'text', text: 'I can see the chapter.' }], stop_reason: 'end_turn' }],
    async () => captured,
  );
  await assert.rejects(run(), /Claude did not point at anything\./);
  assert.equal(calls.length, 1);
});

test('a choice whose arguments do not fit its tool is refused, and Claude is told', async () => {
  const { run, calls, lastResult } = setup(
    [
      { name: 'scroll', input: { direction: 'sideways' } },
      { name: 'mark_start', input: { mark: '1' } },
      { name: 'give_up', input: { reason: 'Not here.' } },
    ],
    async () => captured,
  );
  await assert.rejects(run(), /Claude could not find it: Not here\./);
  assert.equal(calls.length, 3);
  assert.match(lastResult(), /could not be read/);
  assert.match(
    JSON.stringify(calls[1]!.messages.at(-1)!.content),
    /could not be read.*The page has not changed/,
  );
});

test('a look has no token limit: it stops at its steps, however much it has sent', async () => {
  const scroll = { name: 'scroll', input: { direction: 'down' } };
  const steps = Array.from({ length: VISUAL_LIMITS.actions + 5 }, () => scroll);
  const { run, calls } = setup(steps, async () => captured, undefined, {
    input_tokens: 400_000,
    output_tokens: 60_000,
  });
  await assert.rejects(
    run(),
    (error) => error instanceof VisualGiveUp && /within 40 steps/.test(error.message),
  );
  assert.equal(calls.length, VISUAL_LIMITS.actions);
  assert.equal(VISUAL_LIMITS.actions, 40);
  assert.deepEqual(Object.keys(VISUAL_LIMITS).sort(), ['actions', 'marks', 'pageLoads']);
});

test('the month’s spending limit stops a look before its next request', async () => {
  const scroll = { name: 'scroll', input: { direction: 'down' } };
  let spent = 10;
  const spend = () => spendState(spent, 200);
  // Reached before the first request: nothing is sent.
  spent = 200;
  const never = setup([start, end], async () => captured, undefined, undefined, {}, { spend });
  await assert.rejects(
    never.run(),
    (error) =>
      error instanceof VisualGiveUp &&
      /Claude is stopped: this month's estimated cost/.test(error.message),
  );
  assert.equal(never.calls.length, 0);
  // Reached while it looks: the step in flight finishes, and the next is not sent.
  spent = 10;
  const live = setup(
    [scroll, scroll, start, end],
    async () => captured,
    undefined,
    undefined,
    {},
    {
      spend,
      usage: (total) => {
        if (total.iterations === 2) spent = 200;
      },
    },
  );
  await assert.rejects(live.run(), /reached your limit of \$200/);
  assert.equal(live.calls.length, 2);
  // No limit set, or not reached: the look runs its course.
  spent = 1_000_000;
  const free = setup(
    [start, end],
    async () => captured,
    undefined,
    undefined,
    {},
    {
      spend: () => spendState(spent, 0),
    },
  );
  assert.equal(await free.run(), captured);
});
