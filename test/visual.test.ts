// The screenshot navigator on its own, with a fake page and a recorded Claude: which errors Claude
// may adjust, and which end the look at once.
import test from 'node:test';
import assert from 'node:assert/strict';
import { lookForSection, VISUAL_LIMITS, VisualGiveUp, type VisualPage } from '../src/agent/visual';
import { BlockedError, Halted, type SourceCapture } from '../src/sites/adapter';
import type { PageMark } from '../src/extract/marks';

const marks: PageMark[] = [
  { n: 1, kind: 'block' },
  { n: 2, kind: 'block' },
  { n: 3, kind: 'link', href: 'https://up.codes/pricing' },
];
const captured = { tree: { meta: { heuristicsUsed: [] } } } as unknown as SourceCapture;

function setup(
  steps: { name: string; input: object }[],
  capture: () => Promise<SourceCapture>,
  usage = { input_tokens: 10, output_tokens: 2 },
) {
  const calls: { messages: { content: { type: string; content?: string }[] }[] }[] = [];
  const opened: string[] = [];
  const page: VisualPage = {
    marks: async () => marks,
    screenshot: async () => Buffer.from('png'),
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
        stream(body: (typeof calls)[number]) {
          calls.push(JSON.parse(JSON.stringify(body)));
          const step = steps.shift();
          return {
            finalMessage: async () => {
              if (!step) throw new Error('No step left.');
              return {
                content: [{ type: 'tool_use', id: 'tu_' + calls.length, ...step }],
                stop_reason: 'tool_use',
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
      secrets: ['sk-ant-test-key-000000000000000000000'],
      target: { jurisdiction: 'j', codeId: 'c', edition: '2022', section: '1.1' } as never,
      codeName: 'c 2022 (j)',
      page,
      permitted: (href) => !href.includes('pricing'),
      progress: () => {},
      usage: () => {},
    });
  const lastResult = () =>
    calls
      .at(-1)!
      .messages.at(-1)!
      .content.find((b) => b.type === 'tool_result')?.content ?? '';
  return { run, calls, opened, lastResult };
}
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

test('a look stops at its input limit, so what it can cost has a ceiling', async () => {
  const scroll = { name: 'scroll', input: { direction: 'down' } };
  const each = Math.ceil(VISUAL_LIMITS.inputTokens / 2);
  const { run, calls } = setup([scroll, scroll, scroll, scroll], async () => captured, {
    input_tokens: each,
    output_tokens: 2,
  });
  await assert.rejects(
    run(),
    (error) => error instanceof VisualGiveUp && /token limit/.test(error.message),
  );
  assert.equal(calls.length, 2, 'Claude was asked again after the limit was reached');
});
