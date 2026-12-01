// The screenshot fallback against the synthetic site, with a recorded Claude that points at marks.
// Claude only points: the test checks that every choice is checked by app code, that the text is
// read from the page, and that the pull is saved for review. Run after compiling, through
// test/run-electron.cjs.
const { app, session } = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { Store } = require('../dist/db/store');
const { Workspace } = require('../dist/main/workspace');
const fixture = require('./fixtures/site.cjs');

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codepull-visual-'));
app.setPath('userData', path.join(workDir, 'browser-profile'));
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});
delete process.env.ANTHROPIC_API_KEY;

const KEY = 'sk-ant-fixture-key-visual-000000000000000000000';
const MODEL = 'claude-sonnet-5-5';
const clock = {
  t: Date.parse('2026-11-19T15:00:00Z'),
  now() {
    return this.t;
  },
  random: () => 0.5,
  async sleep(ms, signal) {
    if (signal?.aborted) throw new Error('Cancelled.');
    this.t += ms;
  },
};
const E = { jurisdiction: 'california', codeId: 'example-electrical-code-2022', edition: '2022' };
const target = (section) => ({ ...E, section, scope: 'section', textBasis: 'jurisdiction_adopted' });

async function exercise() {
  await app.whenReady();
  const project = path.resolve(__dirname, '..');
  const store = new Store(path.join(workDir, 'app.db'), path.join(project, 'src', 'db', 'migrations'));
  let ws;
  // The recorded Claude. `plan` decides each visual step from what the page shows now, by asking
  // the page which mark sits on which element: the test stands in for Claude reading the image.
  const calls = [];
  const visualReplies = [];
  let plan = [];
  const markOn = (selector) =>
    ws.driver.evaluate(
      A.id,
      (_kit, css) => {
        const el = document.querySelector(css);
        return el ? Number(el.getAttribute('data-codepull-mark')) : 0;
      },
      [selector],
    );
  const reply = (content, stop = 'tool_use') => ({
    id: 'msg_' + calls.length,
    type: 'message',
    role: 'assistant',
    model: MODEL,
    content,
    stop_reason: stop,
    usage: { input_tokens: 1500, output_tokens: 40 },
  });
  const factory = (key) => {
    assert.equal(key, KEY);
    return {
      models: {
        list() {
          return {
            async *[Symbol.asyncIterator]() {
              yield {
                id: MODEL,
                display_name: MODEL,
                max_tokens: 64000,
                lifecycle: 'active',
                capabilities: { effort: { supported: true }, structured_outputs: { supported: true } },
              };
            },
          };
        },
      },
      beta: {
        messages: {
          stream(body) {
            calls.push(JSON.parse(JSON.stringify(body)));
            const visual = body.tools.some((t) => t.name === 'mark_start');
            return {
              currentMessage: undefined,
              async finalMessage() {
                // The text search for the page finds nothing here, so the screenshot fallback runs.
                if (!visual)
                  return reply([{ type: 'text', text: 'The section is not listed.' }], 'end_turn');
                const step = plan.shift();
                if (!step) throw new Error('The recorded Claude has no step left.');
                const input = await step();
                // Thinking cannot be turned off on current models. Its text comes back empty and
                // its sealed signature must go back unchanged.
                const content = [
                  { type: 'thinking', thinking: '', signature: 'c2lnbmVk' + calls.length },
                  { type: 'tool_use', id: 'tu_' + calls.length, ...input },
                ];
                visualReplies.push(JSON.parse(JSON.stringify(content)));
                return reply(content);
              },
            };
          },
        },
      },
    };
  };
  ws = new Workspace(store, workDir, path.join(project, 'reference'), () => {}, {
    clock,
    notify: () => {},
    assetsDir: path.join(project, 'assets'),
    clientFactory: factory,
  });
  let A;
  const until = async (label, check, timeoutMs = 60_000) => {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const value = await check(await ws.state());
      if (value) return value;
      if (Date.now() > end) {
        const state = await ws.state();
        throw new Error(
          'Timed out waiting for ' +
            label +
            '. Jobs: ' +
            JSON.stringify(state.jobs.map((j) => [j.target.section, j.status, j.detail])) +
            ' Log: ' +
            JSON.stringify(store.logs(10).map((row) => [row.component, row.event, row.data_json])),
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  };
  const jobFor = (state, planId) => state.jobs.find((j) => j.planId === planId);
  const finished = (planId, status = 'complete') =>
    until('job ' + status, (s) => {
      const job = jobFor(s, planId);
      return job && job.status === status ? job : undefined;
    });
  const quick = async (t) => {
    const runId = await ws.startRun({
      mode: 'quick',
      request: '',
      accountId: A.id,
      includeDocx: false,
      forceRefresh: true,
      target: t,
    });
    return (await ws.state()).runs.find((r) => r.id === runId).planId;
  };
  const visualCalls = () => calls.filter((c) => c.tools.some((t) => t.name === 'mark_start'));
  try {
    ws.start();
    await ws.key('set', KEY);
    await ws.settings({ model: MODEL });
    // On unless the user turns it off (the owner's decision, 1 December 2026).
    assert.equal((await ws.state()).settings.visualFallback, true, 'the fallback starts on');
    await ws.settings({ visualFallback: false });
    await ws.account('add', '', 'Work subscription');
    [A] = (await ws.state()).accounts;
    const site = fixture.createSite();
    session
      .fromPartition('persist:acct-' + A.id)
      .protocol.handle('https', (request) => site.handle(request));
    await ws.account('open', A.id);
    await ws.account('done', A.id);

    // 1. Turned off by the user, a section the reader cannot place stops, and says it could help.
    const off = await quick(target('810.4'));
    const stopped = await finished(off, 'blocked');
    assert.ok(['not_found', 'layout_changed'].includes(stopped.blockedReason), stopped.blockedReason);
    assert.match(stopped.detail, /Let Claude look at the page/);
    assert.equal(visualCalls().length, 0, 'no screenshot was sent while the fallback is off');

    // 2. Turned on, and the stopped pull retried: Claude looks at chapter 8, opens the link to its
    // second part, points to the wrong heading first, is told so, then points to the right start
    // and end.
    await ws.settings({ visualFallback: true });
    assert.equal((await ws.state()).settings.visualFallback, true);
    const loadsBefore = site.state.requests.length;
    let pricingMark = 0;
    plan = [
      // A text block is not a link: refused, and nothing is opened.
      async () => ({ name: 'open_link', input: { mark: await markOn('main h1') } }),
      // The purchase link is marked, but not offered as openable, and is refused.
      async () => {
        pricingMark = await markOn('a[href="/pricing"]');
        return { name: 'open_link', input: { mark: pricingMark } };
      },
      async () => ({
        name: 'open_link',
        input: { mark: await markOn(`a[href="${fixture.chapter8b}"]`) },
      }),
      async () => ({ name: 'mark_start', input: { mark: await markOn('[id="810.5"]') } }),
      async () => ({ name: 'mark_end', input: { mark: await markOn('[id="810.6"]'), include: false } }),
      async () => ({ name: 'mark_start', input: { mark: await markOn('[id="810.4"]') } }),
      async () => ({ name: 'mark_end', input: { mark: await markOn('[id="810.5"]'), include: false } }),
    ];
    await ws.job('retry', stopped.id);
    const done = await finished(off);
    assert.equal(plan.length, 0, 'every recorded step was used');
    const pull = store.pullRow(done.pullId);
    const tree = JSON.parse(String(pull.tree_json));
    assert.deepEqual(
      tree.blocks.filter((b) => b.type === 'heading').map((b) => b.marker),
      ['810.4'],
    );
    assert.deepEqual(tree.meta.heuristicsUsed, ['visual_section_boundary']);
    assert.equal(Number(pull.needs_review), 1, 'a section Claude pointed to is saved for review');
    assert.match(String(pull.raw_text), /Protection shall be listed for the placeholder use\./);
    assert.ok(!/Sample Grounding/.test(String(pull.raw_text)), 'the next section was not taken');
    assert.match(
      String(store.one('SELECT note FROM queue_jobs WHERE id=?', done.id).note),
      /found this section on a screenshot/,
    );
    const sent = visualCalls();
    assert.equal(sent.length, 7);
    for (const body of sent) {
      const images = body.messages.flatMap((m) => m.content).filter((b) => b.type === 'image');
      assert.equal(images.length, 1, 'only the latest screenshot is sent');
      assert.equal(images[0].source.media_type, 'image/png');
      assert.ok(!JSON.stringify(body).includes(KEY));
      // A forced tool choice is refused by current models; the prompt asks for exactly one call.
      assert.deepEqual(body.tool_choice, { type: 'auto', disable_parallel_tool_use: true });
      assert.ok(
        body.tools.every((t) => t.strict === true && t.input_schema.additionalProperties === false),
      );
      assert.equal(body.max_tokens, 64000, 'the model’s whole output: no cap of the app’s own');
      assert.deepEqual(body.output_config, { effort: 'medium' });
    }
    // Reasoning goes back exactly as returned while nothing before it changes. A new screenshot
    // replaces the one before it, and the reasoning from before that edit is left out.
    const thinking = (body) =>
      body.messages
        .filter((m) => m.role === 'assistant')
        .flatMap((m) => m.content)
        .filter((b) => b.type === 'thinking').length;
    assert.deepEqual(sent.map(thinking), [0, 1, 2, 0, 0, 1, 0]);
    assert.deepEqual(sent[2].messages[1].content, visualReplies[0]);
    assert.deepEqual(sent[2].messages[3].content, visualReplies[1]);
    for (let k = 1; k < sent.length; k++) {
      const before = sent[k - 1].messages;
      const after = sent[k].messages;
      const latest = after.findLastIndex((m) => m.content.some((b) => b.type === 'image'));
      if (latest < before.length)
        assert.deepEqual(after.slice(0, before.length), before, 'appended to, not edited');
      after.forEach((m, i) => {
        if (m.role === 'assistant' && i < latest)
          assert.ok(!m.content.some((b) => b.type === 'thinking'), 'no reasoning before an edit');
      });
    }
    // For a person to look at: what Claude saw on the second part of chapter 8.
    if (process.env.CODEPULL_UI_SHOTS) {
      const image = sent[3].messages.flatMap((m) => m.content).find((b) => b.type === 'image')
        .source.data;
      fs.mkdirSync(process.env.CODEPULL_UI_SHOTS, { recursive: true });
      fs.writeFileSync(
        path.join(process.env.CODEPULL_UI_SHOTS, 'visual-marks.png'),
        Buffer.from(image, 'base64'),
      );
    }
    const said = (n) =>
      JSON.stringify(sent[n].messages.at(-1).content.filter((b) => b.type !== 'image'));
    assert.match(said(1), /not an openable link/);
    assert.match(said(2), /not an openable link/);
    assert.match(
      said(5),
      /could not read that selection: The selected heading does not identify the requested section/,
    );
    // Openable links never include the purchase link that sits on the same page.
    const first = sent[0].messages[0].content.find((b) => b.type === 'text').text;
    const openable = /Openable links: ([^.]*)\./
      .exec(first)[1]
      .split(', ')
      .flatMap((part) => {
        const [from, to = from] = part.split('-').map(Number);
        return Array.from({ length: to - from + 1 }, (_, i) => from + i);
      });
    assert.ok(pricingMark > 0 && !openable.includes(pricingMark), 'the purchase link was offered');
    assert.ok(openable.length > 0);
    const loads = site.state.requests.slice(loadsBefore);
    assert.ok(!loads.includes('/pricing'), 'the purchase page was never loaded');
    assert.ok(loads.includes(fixture.chapter8b), 'the linked chapter was loaded');
    // The window shown to take screenshots is hidden again, and no marks are left on the page.
    assert.equal(ws.driver.isWindowVisible(A.id), false);
    assert.equal(
      await ws.driver.evaluate(A.id, () => !!document.getElementById('codepull-marks')),
      false,
    );
    const run = (await ws.state()).runs.find((r) =>
      r.request.startsWith('Look at the page for § 810.4'),
    );
    assert.equal(run.status, 'complete');
    assert.equal(run.usage.iterations, 7);
    assert.ok(run.usage.input > 0, 'the cost of looking is counted');
    // What Claude cost shows on the pull itself: every search for its page and the look.
    const linked = store.all(
      'SELECT prompt_hash,est_cost_usd,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens FROM agent_runs WHERE job_id=?',
      done.id,
    );
    assert.ok(
      linked.some((r) => r.prompt_hash === 'visual'),
      'the look is recorded on the pull',
    );
    // A search for the page runs only for a section the reader could not find, not for a page it
    // did not recognise; each one that ran is on the pull too.
    const searches = store.all(
      "SELECT run_id FROM logs WHERE event='fallback_nav.started' AND job_id=?",
      done.id,
    );
    assert.equal(
      linked.filter((r) => r.prompt_hash !== 'visual').length,
      searches.length,
      'every search for the page is recorded on the pull',
    );
    const state = await ws.state();
    const costed = state.jobs.find((j) => j.id === done.id).claude;
    assert.equal(costed.running, false);
    assert.equal(
      costed.tokens,
      linked.reduce(
        (sum, r) => sum + r.input_tokens + r.output_tokens + r.cache_read_tokens + r.cache_write_tokens,
        0,
      ),
    );
    assert.ok(costed.estCostUsd > 0, 'priced from the price list in the app');
    assert.ok(Math.abs(costed.estCostUsd - linked.reduce((sum, r) => sum + r.est_cost_usd, 0)) < 1e-9);
    // The queue can tell what one more pull like it could cost, at most.
    assert.equal(state.claude.available, true);
    assert.ok(state.claude.prices[MODEL], 'the model in use has a price');
    assert.equal(state.claude.history.helped >= 1, true);

    // 3. Claude gives up: the pull stops with Claude's reason, and is not looked at again by itself.
    plan = [async () => ({ name: 'give_up', input: { reason: 'The chapter does not print it.' } })];
    const lost = await quick(target('820.1'));
    const gaveUp = await finished(lost, 'blocked');
    assert.match(gaveUp.detail, /Claude could not find it: The chapter does not print it\./);
    const looked = visualCalls().length;
    await new Promise((resolve) => setTimeout(resolve, 600));
    assert.equal(visualCalls().length, looked, 'a stopped pull is not looked at again by itself');

    // 4. An article, not a section: the reader checks the printed "Article 810" heading itself.
    plan = [
      async () => ({
        name: 'open_link',
        input: { mark: await markOn(`a[href="${fixture.chapter8b}"]`) },
      }),
      async () => ({ name: 'mark_start', input: { mark: await markOn('main h2.article') } }),
      async () => ({
        name: 'mark_end',
        input: { mark: await markOn('main p:last-of-type'), include: true },
      }),
    ];
    const article = await quick({
      ...E,
      section: '810',
      scope: 'article',
      textBasis: 'jurisdiction_adopted',
    });
    const articleJob = await finished(article);
    const articleTree = JSON.parse(String(store.pullRow(articleJob.pullId).tree_json));
    assert.deepEqual(
      articleTree.blocks.filter((b) => b.type === 'heading').map((b) => b.marker),
      ['Article 810', '810.4', '810.5', '810.6'],
    );
    assert.deepEqual(articleTree.meta.heuristicsUsed, ['visual_section_boundary']);

    console.log(
      'Passed the screenshot fallback: off by default and named on a stop it could help, numbered marks, ' +
        'strict pointing tools chosen freely, reasoning sent back until the next screenshot, a refused ' +
        'non-link and purchase link, a paced load of a linked chapter, a wrong start corrected ' +
        'by the reader, the text read from the page and saved for review, one screenshot per request, ' +
        'the window hidden again, the cost counted, giving up once, and an article found the same way.',
    );
  } finally {
    await ws.stop().catch(() => {});
    store.db.close();
    try {
      fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 1 });
    } catch {}
  }
}
exercise().then(
  () => app.exit(0),
  (error) => {
    console.error(error && error.stack ? error.stack : error);
    app.exit(1);
  },
);
