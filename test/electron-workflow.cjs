// The whole product through the Workspace operations the renderer uses, with a recorded Claude and
// the synthetic site: key and model handling, a plain-language request, a clarifying question,
// a project plan, approval, automated pulls, cross-reference following and the bundle.
const { app, dialog, session } = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { Store } = require('../dist/db/store');
const { Workspace } = require('../dist/main/workspace');
const { verifyPdf } = require('../dist/document');
const { pageTexts } = require('../dist/document/combine');
const fixture = require('./fixtures/site.cjs');

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codepull-workflow-'));
app.setPath('userData', path.join(workDir, 'browser-profile'));
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});
app.on('browser-window-created', (_event, window) => {
  window.show = () => {};
  window.showInactive = () => {};
});
delete process.env.ANTHROPIC_API_KEY;

const clock = {
  t: Date.parse('2026-11-19T15:00:00Z'),
  now() {
    return this.t;
  },
  random: () => 0.25,
  async sleep(ms, signal) {
    if (signal?.aborted) throw new Error('Cancelled.');
    this.t += ms;
  },
};
// An invented key, joined at run time so no key-shaped literal sits in the repository.
const KEY = ['sk', 'ant', 'fixture', 'key', '0'.repeat(24)].join('-');

/** A recorded model. Each turn is a function of the request so far, so it can use refs the tools returned. */
function recordedClaude() {
  const state = { turns: [], calls: [], models: [] };
  const results = (body) => {
    const last = body.messages[body.messages.length - 1];
    if (!last || last.role !== 'user' || typeof last.content === 'string') return [];
    return last.content
      .filter((block) => block.type === 'tool_result')
      .map((block) => {
        const text =
          typeof block.content === 'string'
            ? block.content
            : block.content.map((c) => c.text ?? '').join('');
        try {
          return JSON.parse(text);
        } catch {
          return { raw: text };
        }
      });
  };
  const factory = (key) => {
    assert.equal(key, KEY);
    return {
      models: {
        list() {
          const items = state.models.map((id) => ({
            id,
            display_name: id,
            max_tokens: 64000,
            lifecycle: 'active',
            capabilities: { effort: { supported: true } },
          }));
          return {
            async *[Symbol.asyncIterator]() {
              yield* items;
            },
          };
        },
      },
      beta: {
        messages: {
          stream(body) {
            const index = state.calls.length;
            state.calls.push(JSON.parse(JSON.stringify(body)));
            const turn = state.turns.shift();
            return {
              currentMessage: undefined,
              async finalMessage() {
                if (!turn) throw new Error('The recording has no turn ' + index + '.');
                const spec = turn(results(body), body);
                const calls = Array.isArray(spec) ? spec : [];
                const content =
                  typeof spec === 'string'
                    ? [{ type: 'text', text: spec }]
                    : calls.map((call, i) => ({ type: 'tool_use', id: `toolu_${index}_${i}`, ...call }));
                return {
                  id: 'msg_' + index,
                  type: 'message',
                  role: 'assistant',
                  model: String(body.model),
                  content,
                  stop_reason: calls.length ? 'tool_use' : 'end_turn',
                  stop_sequence: null,
                  usage: {
                    input_tokens: 1200,
                    output_tokens: 150,
                    cache_read_input_tokens: 0,
                    cache_creation_input_tokens: 0,
                  },
                };
              },
            };
          },
        },
      },
    };
  };
  return { state, factory };
}
const call = (name, input) => ({ name, input });
const manifest0 = (bundle) => JSON.parse(fs.readFileSync(path.join(bundle, 'manifest.json'), 'utf8'));

async function exercise() {
  await app.whenReady();
  const project = path.resolve(__dirname, '..');
  const store = new Store(path.join(workDir, 'app.db'), path.join(project, 'src', 'db', 'migrations'));
  const claude = recordedClaude();
  const ws = new Workspace(store, workDir, path.join(project, 'reference'), () => {}, {
    clock,
    notify: () => {},
    assetsDir: path.join(project, 'assets'),
    clientFactory: claude.factory,
  });
  const until = async (label, check, timeoutMs = 45_000) => {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const state = await ws.state();
      const value = await check(state);
      if (value) return value;
      if (Date.now() > end)
        throw new Error(
          'Timed out waiting for ' +
            label +
            '. Runs: ' +
            JSON.stringify(
              state.runs.map((r) => [r.status, r.summary, r.log.slice(-3).map((l) => l.text)]),
            ) +
            ' Jobs: ' +
            JSON.stringify(state.jobs.map((j) => [j.target.section, j.status, j.detail])),
        );
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  };
  const runDone = (runId, status = 'complete') =>
    until('run ' + status, (s) => {
      const run = s.runs.find((r) => r.id === runId);
      return run && run.status === status ? run : undefined;
    });
  try {
    ws.start();

    // The key decides which models are offered. Nothing is hard-coded to particular models.
    claude.state.models = [
      'claude-haiku-5-5',
      'claude-opus-5-5',
      'claude-sonnet-5-5',
      'claude-fable-5-2',
    ];
    await ws.key('set', KEY);
    let state = await ws.state();
    assert.deepEqual(
      state.models.map((m) => [m.id, m.maxOutputTokens, m.effort]),
      claude.state.models.map((id) => [id, 64000, true]),
    );
    // Nothing is stored as the user's pick: both roles are automatic, and automatic is the shipped
    // preference among what the key offers. An Opus for requests and for plans.
    assert.equal(state.settings.model, '');
    assert.equal(state.settings.plannerModel, '');
    assert.equal(state.claude.model, 'claude-opus-5-5', 'the shipped preference for requests');
    assert.equal(state.claude.plannerModel, 'claude-opus-5-5', 'the shipped preference for planning');
    assert.deepEqual(state.claude.automatic, {
      model: 'claude-opus-5-5',
      plannerModel: 'claude-opus-5-5',
    });
    // A model picked by hand wins while the key offers it, and automatic says what it would be.
    await ws.settings({ plannerModel: 'claude-fable-5-2' });
    state = await ws.state();
    assert.equal(state.claude.plannerModel, 'claude-fable-5-2');
    assert.equal(state.claude.automatic.plannerModel, 'claude-opus-5-5');
    await assert.rejects(ws.settings({ model: 'claude-made-up' }), /Select a model/);
    // A key that no longer offers the pick, or the preferred model: back to automatic, which is
    // then the next preference the key does offer.
    claude.state.models = ['claude-sonnet-5-5', 'claude-haiku-5-5'];
    await ws.key('models');
    state = await ws.state();
    assert.equal(state.settings.plannerModel, '');
    assert.equal(state.claude.model, 'claude-sonnet-5-5');
    assert.equal(state.claude.plannerModel, 'claude-sonnet-5-5');
    claude.state.models = ['claude-opus-5-5'];
    await ws.key('models');
    state = await ws.state();
    assert.equal(state.claude.model, 'claude-opus-5-5');
    assert.equal(state.claude.plannerModel, 'claude-opus-5-5');
    // The month's spending limit is set from the start, and nothing has been spent.
    assert.deepEqual(state.claude.spend, { monthUsd: 0, limitUsd: 200, reached: false });
    claude.state.models = [];
    await assert.rejects(ws.key('models'), /cannot see any Claude model/);
    claude.state.models = ['claude-opus-5-5', 'claude-sonnet-5-5'];
    await ws.key('models');
    assert.equal(state.hasKey, true);
    assert.ok(!JSON.stringify(await ws.state()).includes(KEY), 'the key never reaches the renderer');

    await ws.account('add', '', 'Work subscription');
    const [account] = (await ws.state()).accounts;
    const site = fixture.createSite();
    session
      .fromPartition('persist:acct-' + account.id)
      .protocol.handle('https', (request) => site.handle(request));
    await ws.account('open', account.id);
    await ws.account('done', account.id);

    // 1. A plain-language request. Claude chooses what and where; the software does everything else.
    const E = { jurisdiction: 'california', code_id: 'example-electrical-code-2022' };
    claude.state.turns = [
      () => [call('search_library', { query: 'fire pump sources' })],
      () => [call('list_site_codes', { site_id: 'upcodes', jurisdiction: 'California' })],
      (r) => {
        assert.deepEqual(
          r[0].codes.map((c) => c.code_id),
          ['example-electrical-code-2022', 'example-building-code-2022'],
        );
        return [
          call('resolve_code', {
            code_name: 'Example Electrical Code',
            edition: '2022',
            jurisdiction: 'california',
            section: '695.3',
          }),
        ];
      },
      (r) => {
        assert.equal(r[0].candidates.length, 1);
        assert.equal(r[0].candidates[0].location, 'needs_toc');
        return [call('open_page', { account_id: account.id, ref: r[0].candidates[0].ref })];
      },
      (r, body) => {
        assert.equal(r[0].ok, true, JSON.stringify(r[0]));
        assert.equal(r[0].adoption_status, 'with_amendments');
        assert.equal(r[0].section_found, true);
        assert.ok(r[0].heading_markers.includes('695.3'));
        const ref = JSON.parse(
          body.messages.at(-3).content.find((b) => b.type === 'tool_result').content,
        ).candidates[0].ref;
        return [call('get_section', { account_id: account.id, ref })];
      },
      (r) => {
        assert.equal(r[0].ok, true, JSON.stringify(r[0]));
        assert.deepEqual(
          r[0].outline.map((o) => o.marker),
          ['695.3', '(A)', '(1)', '(2)', '(B)'],
        );
        assert.equal(r[0].outline[0].untrusted_title, 'Placeholder Sources for Sample Pumps');
        assert.equal(r[0].from_cache, false);
        return [call('save_pull', { candidate_id: r[0].candidate_id, identity_confirmed: true })];
      },
      (r) => [call('render_document', { pull_id: r[0].pull_id, formats: ['pdf'] })],
      (r) => {
        assert.match(
          r[0].files[0].path_label,
          /example-electrical-code-2022_695\.3_california_\d{8}\.pdf/,
        );
        return 'Pulled Example Electrical Code 2022 § 695.3 (California, adopted with amendments). The PDF is in the library.';
      },
    ];
    const quickId = await ws.startRun({
      mode: 'quick',
      request: 'California fire pump power sources in the Example Electrical Code 2022',
      accountId: account.id,
      includeDocx: false,
      forceRefresh: false,
    });
    const quick = await runDone(quickId);
    assert.equal(claude.state.turns.length, 0, 'every recorded turn was used');
    assert.equal(quick.pullIds.length, 1);
    assert.match(quick.summary, /695\.3/);
    assert.ok(quick.usage.iterations === 8 && quick.usage.input > 0);
    assert.ok(quick.usage.estCostUsd > 0, 'usage is costed from the editable price table');
    assert.ok(quick.log.some((l) => /Opening|Reading|Verifying/.test(l.text)));
    const pulled = await ws.pull(quick.pullIds[0]);
    assert.equal(pulled.target.section, '695.3');
    assert.equal(pulled.accountLabel, 'Work subscription');
    // What left the machine: the request, tool arguments and bounded outlines. Never section text.
    const sent = JSON.stringify(claude.state.calls);
    for (const body of [
      'dependable placeholder source',
      'First listed sample combination',
      'judging placeholder reliability',
    ])
      assert.ok(!sent.includes(body), 'section text was sent to the model: ' + body);
    assert.ok(!sent.includes(KEY) && !/cookie|password/i.test(sent));
    assert.ok(!/"(?:url|href|html)"\s*:/.test(JSON.stringify(claude.state.calls.map((c) => c.tools))));
    assert.deepEqual(
      site.state.requests.filter((p) => !p.startsWith('/viewer/')),
      ['/', '/codes/california'],
    );

    // 2. An ambiguous request asks one question, waits, and continues with the answer.
    const before = claude.state.calls.length;
    claude.state.turns = [
      () => [
        call('ask_user', {
          question: 'Which edition of the Example Electrical Code?',
          options: ['2022', '2019'],
        }),
      ],
      (r) => {
        assert.equal(
          r[0].answer ?? r[0].untrusted_answer ?? r[0].user_answer,
          '2022',
          JSON.stringify(r[0]),
        );
        return [
          call('resolve_code', {
            code_name: 'Example Electrical Code',
            edition: '2022',
            jurisdiction: 'california',
            section: '695.4(B)',
          }),
        ];
      },
      (r) => {
        assert.equal(
          r[0].candidates[0].location,
          'catalog',
          'the chapter was learned from the first pull',
        );
        return [call('enqueue', { single: { ref: r[0].candidates[0].ref, account_id: account.id } })];
      },
      (r) => {
        assert.equal(r[0].job_ids.length, 1);
        return 'Queued § 695.4(B). It will appear in the library when the pull finishes.';
      },
    ];
    const askId = await ws.startRun({
      mode: 'quick',
      request: 'Example Electrical Code 695.4(B) in California',
      accountId: account.id,
      includeDocx: true,
      forceRefresh: false,
    });
    const waiting = await runDone(askId, 'awaiting_user');
    assert.equal(waiting.question.text, 'Which edition of the Example Electrical Code?');
    assert.deepEqual(waiting.question.options, ['2022', '2019']);
    assert.equal(claude.state.calls.length, before + 1, 'nothing runs while the question is open');
    await ws.answerRun(askId, '2022');
    const answered = await runDone(askId);
    assert.equal(answered.jobIds.length, 1);
    const queued = await until('queued pull', (s) => {
      const job = s.jobs.find((j) => j.id === answered.jobIds[0]);
      return job && job.status === 'complete' ? job : undefined;
    });
    assert.equal(queued.target.section, '695.4(B)');

    // 3. A project: facts with the user's own words, a drafted plan, and an approval gate.
    const notes =
      'Two-storey lab building in Sacramento, California. Example Electrical Code 2022 applies. ' +
      'One electric fire pump with a standby generator.';
    claude.state.turns = [
      () => [
        call('record_project_facts', {
          location: {
            city: {
              id: 'city',
              value: 'Sacramento',
              confidence: 'stated',
              source_quote: 'Sacramento, California',
            },
            state: {
              id: 'state',
              value: 'California',
              confidence: 'stated',
              source_quote: 'Sacramento, California',
            },
          },
          adopted_codes: [
            {
              id: 'code',
              value: { code_name: 'Example Electrical Code', edition: '2022' },
              confidence: 'stated',
              source_quote: 'Example Electrical Code 2022 applies',
            },
          ],
          occupancy: {},
          building: {
            stories: { id: 'stories', value: 2, confidence: 'stated', source_quote: 'Two-storey' },
          },
          fire_protection: {
            fire_pump: {
              id: 'pump',
              value: { present: true, driver: 'electric' },
              confidence: 'stated',
              source_quote: 'One electric fire pump',
            },
            sprinklers: {
              id: 'sprinklers',
              value: { present: true },
              confidence: 'stated',
              source_quote: 'fully sprinklered',
            },
          },
          electrical: {
            generators: {
              id: 'gen',
              value: { present: true, purpose: 'standby' },
              confidence: 'stated',
              source_quote: 'standby generator',
            },
          },
          hazardous: {},
          other: [],
          open_questions: [],
        }),
      ],
      (r) => {
        assert.equal(r[0].ok, true, JSON.stringify(r[0]));
        const item = (section, reason, fact, extra = {}) => ({
          code_name: 'Example Electrical Code',
          edition: '2022',
          jurisdiction: 'california',
          section,
          reason,
          evidence_fact_ids: [fact],
          ...extra,
        });
        return [
          call('plan_pulls', {
            title: 'Sacramento lab building',
            items: [
              item('695.4', 'Continuity of power for the electric fire pump (fact pump).', 'pump'),
              item('695.5', 'Transformers serving the fire pump (fact pump).', 'pump'),
              item('695.4', 'Duplicate of the first item.', 'pump'),
              item('903.4', 'Sprinkler supervision (fact sprinklers).', 'sprinklers', {
                code_name: 'Imaginary Fire Code',
              }),
            ],
          }),
        ];
      },
      (r) => {
        assert.equal(r[0].accepted, 2);
        assert.deepEqual(
          r[0].rejected.map((x) => [x.index, x.code]),
          [
            [2, 'duplicate'],
            [3, 'unresolved'],
          ],
        );
        return [call('enqueue', { plan_id: r[0].plan_id })];
      },
      (r) => {
        assert.equal(r[0].ok, false);
        assert.equal(r[0].error.code, 'not_approved');
        return 'Drafted 2 items for the Sacramento lab building. The plan awaits your approval.';
      },
    ];
    // Plans have their own model setting. Picked by hand here, so the two roles can be told apart.
    await ws.settings({ plannerModel: 'claude-sonnet-5-5' });
    const planRunId = await ws.startRun({
      mode: 'project',
      request: notes,
      accountId: account.id,
      includeDocx: true,
      forceRefresh: false,
    });
    const planned = await runDone(planRunId);
    assert.equal(claude.state.turns.length, 0);
    assert.equal(
      claude.state.calls.at(-1).model,
      'claude-sonnet-5-5',
      'the planning role has its own model',
    );
    // Plans think harder than requests. This model reports no levels, so the effort is lowered
    // to the highest an earlier list is read as offering.
    assert.deepEqual(claude.state.calls.at(-1).output_config, { effort: 'high' });
    await ws.settings({ plannerModel: '' });
    assert.equal((await ws.state()).claude.plannerModel, 'claude-opus-5-5');
    const draft = (await ws.state()).plans.find((p) => p.id === planned.planId);
    assert.equal(draft.status, 'draft');
    assert.equal(draft.mode, 'project');
    assert.deepEqual(
      draft.items.map((i) => [i.section, i.origin, i.factIds]),
      [
        ['695.4', 'project_fact', ['pump']],
        ['695.5', 'project_fact', ['pump']],
      ],
    );
    const facts = Object.fromEntries(draft.facts.map((f) => [f.id, f]));
    assert.equal(facts.pump.confidence, 'stated');
    assert.equal(facts.pump.quote, 'One electric fire pump');
    assert.equal(
      facts.sprinklers.confidence,
      'inferred',
      'a quote the user never wrote cannot be "stated"',
    );
    assert.equal(facts.sprinklers.quote, 'fully sprinklered', 'what Claude gave is kept for review');
    assert.equal(facts.stories.value, '2');
    assert.equal(
      (await ws.state()).jobs.filter((j) => j.planId === draft.id).length,
      0,
      'nothing is queued before approval',
    );

    // Approve: the queue pulls each item with no model in the loop, and follows one level of references.
    const modelCalls = claude.state.calls.length;
    await ws.approve({ ...draft, maxXrefDepth: 1, maxXrefTotal: 3 });
    const finished = await until('plan complete', (s) => {
      const p = s.plans.find((x) => x.id === draft.id);
      return p.status === 'complete' ? p : undefined;
    });
    assert.equal(claude.state.calls.length, modelCalls, 'batch pulls need no model');
    assert.deepEqual(
      finished.items.map((i) => [i.section, i.origin]),
      [
        ['695.4', 'project_fact'],
        ['695.5', 'project_fact'],
        ['700.12', 'xref'],
      ],
      '§ 695.4 cites Section 700.12, which was added within the caps',
    );
    const jobs = (await ws.state()).jobs.filter((j) => j.planId === draft.id);
    assert.ok(jobs.every((j) => j.status === 'complete' && j.accountId === account.id));
    assert.match(jobs.find((j) => j.target.section === '700.12').reason, /Referenced by § 695\.4/);

    // 4. The bundle: verbatim documents, with every reason and note kept in separate files.
    const exportsDir = path.join(workDir, 'exports');
    fs.mkdirSync(exportsDir);
    const chooseFolder = dialog.showOpenDialog;
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [exportsDir] });
    let bundle;
    try {
      bundle = await ws.bundle(draft.id);
    } finally {
      dialog.showOpenDialog = chooseFolder;
    }
    for (const filename of [
      'INDEX.md',
      'INDEX.csv',
      'GAPS.md',
      'FACTS.md',
      'manifest.json',
      'COMBINED-with-contents.pdf',
    ])
      assert.ok(fs.statSync(path.join(bundle, filename)).isFile(), filename);
    // The combined PDF: a contents page CodePull made, then each section exactly as verified.
    const combinedTexts = await pageTexts(
      fs.readFileSync(path.join(bundle, 'COMBINED-with-contents.pdf')),
    );
    assert.match(combinedTexts[0], /^Contents/);
    assert.match(combinedTexts[0], /§ 695\.4 Continuity of Sample Power/);
    assert.match(combinedTexts[0], /§ 700\.12 Standby Samples/);
    assert.ok(
      !/Continuity of power|Work subscription|https?:/.test(combinedTexts[0]),
      'a reason or source on the contents page',
    );
    const index = fs.readFileSync(path.join(bundle, 'INDEX.md'), 'utf8');
    assert.match(index, /Continuity of power for the electric fire pump/);
    assert.match(index, /\| 3 \| example-electrical-code-2022 \| 2022 \| california \| 700\.12 \|/);
    assert.match(index, /Cross-reference \| complete/);
    assert.match(index, /Work subscription/);
    const gapReport = fs.readFileSync(path.join(bundle, 'GAPS.md'), 'utf8');
    assert.ok(!/695\.4\(A\)/.test(gapReport), 'a reference into the pulled section is not a gap');
    if (process.env.CODEPULL_SHOW_BUNDLE)
      for (const f of ['INDEX.md', 'GAPS.md', 'FACTS.md'])
        console.log('----- ' + f + '\n' + fs.readFileSync(path.join(bundle, f), 'utf8'));
    const factsFile = fs.readFileSync(path.join(bundle, 'FACTS.md'), 'utf8');
    assert.match(factsFile, /Your words: “One electric fire pump”/);
    assert.match(factsFile, /Claude gave “fully sprinklered”, which is not in your notes/);
    assert.ok(
      !factsFile.includes('Your words: “fully sprinklered”'),
      'words the user never wrote are not shown as theirs',
    );
    assert.equal(manifest0(bundle).limits.crossReferencesTotal, 3);
    const manifest = manifest0(bundle);
    assert.equal(manifest.status, 'complete');
    assert.deepEqual(manifest.counts, {
      items: 3,
      documents: 3,
      blocked: 0,
      failed: 0,
      notPulled: 0,
      needsReview: 0,
    });
    assert.equal(manifest.items.length, 3);
    const pdfDir = path.join(bundle, 'pdf'),
      docxDir = path.join(bundle, 'docx');
    const pdfs = fs.readdirSync(pdfDir).filter((f) => f.endsWith('.pdf'));
    assert.equal(pdfs.length, 3);
    for (const file of pdfs) {
      // rule_R5 and rule_R6: the PDF text is exactly the header line, the tree and page numbers.
      const sidecar = JSON.parse(
        fs.readFileSync(path.join(pdfDir, file.replace(/\.pdf$/, '.pull.json')), 'utf8'),
      );
      const bytes = fs.readFileSync(path.join(pdfDir, file));
      assert.equal(createHash('sha256').update(bytes).digest('hex'), sidecar.sha256.pdf);
      const row = store.all(
        'SELECT tree_json FROM pulls WHERE source_url=? ORDER BY pulled_at DESC',
        sidecar.sourceUrl,
      )[0];
      const check = await verifyPdf(bytes, JSON.parse(String(row.tree_json)));
      assert.equal(check.ok, true, file + ' carries only code text, the header line and page numbers');
      assert.equal(sidecar.accountLabel, 'Work subscription');
      assert.ok(sidecar.appVersion && sidecar.adapterVersion && sidecar.pulledAt && sidecar.sourceUrl);
    }
    assert.equal(fs.readdirSync(docxDir).filter((f) => f.endsWith('.docx')).length, 3);

    // 5. A reissue pass: every delivered document is rendered again from its saved capture, with
    // no page load, into a new bundle beside the delivered one. Nothing changed, so nothing is
    // rebuilt: each document is the delivered file, and the index says so.
    const loadsBeforeReissue = site.state.requests.length;
    const reissued = await ws.reissue(draft.id);
    assert.equal(site.state.requests.length, loadsBeforeReissue, 'a reissue loads no page');
    assert.notEqual(reissued, bundle);
    assert.equal(path.dirname(reissued), path.dirname(bundle), 'written beside the delivered bundle');
    const reissue = manifest0(reissued).reissue;
    assert.equal(reissue.fromBundle, path.basename(bundle));
    assert.deepEqual([reissue.reissued, reissue.unchanged], [0, 3]);
    for (const file of pdfs)
      assert.equal(
        createHash('sha256')
          .update(fs.readFileSync(path.join(reissued, 'pdf', file)))
          .digest('hex'),
        createHash('sha256')
          .update(fs.readFileSync(path.join(pdfDir, file)))
          .digest('hex'),
        file + ' is the delivered file',
      );
    assert.match(fs.readFileSync(path.join(reissued, 'INDEX.csv'), 'utf8'), /"Reissued"/);
    assert.ok(fs.existsSync(path.join(bundle, 'INDEX.md')), 'the delivered bundle stays');

    // 6. Pulls ticked in the library, combined into one PDF in the order the user set: a contents
    // page, then each section's verified pages unchanged, checked page for page. The name the user
    // typed names the file only (rule_R4), and nothing is loaded from the site.
    const pullOf = (section) => jobs.find((j) => j.target.section === section).pullId;
    const pullIds = [pullOf('700.12'), pullOf('695.4'), pullOf('695.5')];
    const ownPdf = (pullId) =>
      fs.readFileSync(path.join(workDir, 'artifacts', store.artifact(pullId, 'pdf')));
    const preview = await ws.combinePreview(pullIds);
    assert.deepEqual(
      preview.entries.map((e) => e.pullId),
      pullIds,
    );
    assert.equal(preview.contentsPages, 1);
    assert.match(preview.entries[1].heading, /^§ 695\.4 Continuity of Sample Power/);
    for (const entry of preview.entries) {
      assert.ok(entry.pages >= 1, 'pages of ' + entry.heading);
      assert.match(entry.code, /Example Electrical Code 2022/);
    }
    await assert.rejects(ws.combine({ pullIds: [pullIds[0]], order: 'code', format: 'pdf', name: 'x' }));
    await assert.rejects(
      ws.combine({ pullIds: [pullIds[0], pullIds[0]], order: 'code', format: 'pdf', name: 'x' }),
    );
    const loadsBeforeCombine = site.state.requests.length;
    const combinedFile = path.join(exportsDir, 'Fire pump sections.pdf');
    const saveDialog = dialog.showSaveDialog;
    const combineTo = async (request, chosen) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: chosen });
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
      try {
        return await ws.combine(request);
      } finally {
        dialog.showSaveDialog = saveDialog;
        dialog.showOpenDialog = chooseFolder;
      }
    };
    const request = { pullIds, order: 'custom', format: 'pdf', name: 'Fire pump sections' };
    const result = await combineTo(request, combinedFile);
    assert.equal(site.state.requests.length, loadsBeforeCombine, 'combining loads no page');
    assert.deepEqual(result, { path: combinedFile, sections: 3, pages: result.pages });
    const combinedBytes = fs.readFileSync(combinedFile);
    const combinedPages = await pageTexts(combinedBytes);
    assert.equal(combinedPages.length, result.pages);
    assert.match(combinedPages[0], /^Contents/);
    assert.ok(
      combinedPages[0].indexOf('§ 700.12') < combinedPages[0].indexOf('§ 695.4'),
      'the contents page follows the order given',
    );
    assert.ok(
      !/Fire pump sections|Work subscription|https?:|\d{4}-\d{2}-\d{2}/.test(combinedPages[0]),
      'a name, an account, a source or a date on the contents page',
    );
    const record = JSON.parse(
      fs.readFileSync(path.join(exportsDir, 'Fire pump sections.pull.json'), 'utf8'),
    );
    assert.equal(record.kind, 'combined');
    assert.equal(record.order, 'custom');
    assert.equal(record.file, 'Fire pump sections.pdf');
    assert.equal(record.sha256, createHash('sha256').update(combinedBytes).digest('hex'));
    assert.deepEqual(
      record.sections.map((section) => section.pull.key.section),
      ['700.12', '695.4', '695.5'],
    );
    let page = record.contentsPages + 1;
    for (const [i, pullId] of pullIds.entries()) {
      const own = await pageTexts(ownPdf(pullId));
      assert.equal(record.sections[i].startsOnPage, page);
      assert.deepEqual(combinedPages.slice(page - 1, page - 1 + own.length), own, 'pages of ' + pullId);
      assert.equal(record.sections[i].pull.sourceUrl.startsWith('https://'), true);
      page += own.length;
    }
    assert.equal(page - 1, combinedPages.length);
    // Saved again over the same file, with the user's leave: the same bytes.
    await combineTo(request, combinedFile);
    assert.ok(fs.readFileSync(combinedFile).equals(combinedBytes), 'the same pulls give the same PDF');
    // A cancelled choice writes nothing.
    dialog.showSaveDialog = async () => ({ canceled: true, filePath: '' });
    try {
      assert.equal(await ws.combine(request), null);
    } finally {
      dialog.showSaveDialog = saveDialog;
    }
    // A folder: the combined PDF, each section's PDF, record and Word document named in order,
    // and an index. A second folder of the same name does not replace the first.
    const folderRequest = { ...request, order: 'code', format: 'folder', name: '../Fire pumps' };
    const folder = (await combineTo(folderRequest, exportsDir)).path;
    assert.equal(path.dirname(folder), exportsDir, 'the name never becomes a path');
    assert.equal(path.basename(folder), 'Fire-pumps');
    assert.ok(fs.readFileSync(path.join(folder, 'COMBINED-with-contents.pdf')).equals(combinedBytes));
    const listed = fs.readdirSync(path.join(folder, 'pdf'));
    assert.deepEqual(
      listed.filter((f) => f.endsWith('.pdf')).map((f) => f.slice(0, 3)),
      ['01-', '02-', '03-'],
    );
    assert.equal(listed.filter((f) => f.endsWith('.pull.json')).length, 3);
    assert.equal(fs.readdirSync(path.join(folder, 'docx')).length, 3);
    const folderIndex = fs.readFileSync(path.join(folder, 'INDEX.md'), 'utf8');
    assert.match(folderIndex, /^# \.\.\/Fire pumps/);
    assert.match(folderIndex, /\| 1 \| § 700\.12 Standby Samples/);
    const folderManifest = JSON.parse(fs.readFileSync(path.join(folder, 'manifest.json'), 'utf8'));
    assert.equal(folderManifest.documents.length, 3);
    assert.ok(folderManifest.files.some((f) => f.name === 'COMBINED-with-contents.pdf'));
    const second = (await combineTo(folderRequest, exportsDir)).path;
    assert.equal(path.basename(second), 'Fire-pumps_2');
    assert.ok(!fs.readdirSync(exportsDir).some((f) => f.startsWith('.codepull-combined-')));

    // A tool argument can never become part of an address, and a search never reveals which
    // pulls contain a word unless the user allowed excerpts.
    const quietSite = site.state.requests.length;
    claude.state.turns = [
      () => [
        call('site_search', {
          account_id: account.id,
          query: 'anything',
          jurisdiction: 'california',
          code_id: '../../logout',
        }),
      ],
      (r) => {
        assert.equal(r[0].ok, false, JSON.stringify(r[0]));
        assert.equal(r[0].error.code, 'invalid_args');
        return [call('search_library', { query: 'dependable' })];
      },
      (r) => {
        assert.deepEqual(r[0].hits ?? r[0].results ?? [], [], 'a word from the text finds nothing');
        return [call('search_library', { query: 'fire pumps' })];
      },
      (r) => {
        const hits = r[0].hits ?? r[0].results ?? [];
        assert.ok(hits.length >= 1, 'what identifies a pull is searchable: ' + JSON.stringify(r[0]));
        return 'Nothing to pull.';
      },
    ];
    await runDone(
      await ws.startRun({
        mode: 'quick',
        request: 'what do I have on fire pumps',
        accountId: account.id,
        includeDocx: false,
        forceRefresh: false,
      }),
    );
    assert.equal(claude.state.turns.length, 0);
    assert.equal(site.state.requests.length, quietSite, 'no page was loaded for a malformed code name');
    await ws.settings({ textSharing: 'excerpts' });
    claude.state.turns = [
      () => [call('search_library', { query: 'dependable' })],
      (r) => {
        assert.ok(
          (r[0].hits ?? r[0].results ?? []).length >= 1,
          'with excerpts allowed, text is searched',
        );
        return [call('ask_user', { question: 'Refresh the saved copy?', options: ['Yes', 'No'] })];
      },
    ];
    const sharedId = await ws.startRun({
      mode: 'quick',
      request: 'which pull mentions a dependable source',
      accountId: account.id,
      includeDocx: false,
      forceRefresh: false,
    });
    await runDone(sharedId, 'awaiting_user');
    // Lowering text sharing ends a run that worked under the higher setting: its transcript,
    // which would go out again with the next call, may hold text shared then.
    await ws.settings({ textSharing: 'outline' });
    const callsAtLowering = claude.state.calls.length;
    await ws.answerRun(sharedId, 'Yes');
    const ended = await runDone(sharedId, 'failed');
    assert.match(ended.summary ?? ended.log.at(-1).text, /Text sharing was lowered/);
    assert.equal(claude.state.calls.length, callsAtLowering, 'nothing more was sent');

    // A run that stops to ask a question keeps the facts it recorded. The plan it drafts after
    // the answer cites them, and it is one plan, not two.
    const plansBefore = (await ws.state()).plans.length;
    claude.state.turns = [
      () => [
        call('record_project_facts', {
          location: {
            state: { id: 'st', value: 'California', confidence: 'stated', source_quote: 'California' },
          },
          adopted_codes: [],
          occupancy: {},
          building: {},
          fire_protection: {
            fire_pump: {
              id: 'fp',
              value: { present: true },
              confidence: 'stated',
              source_quote: 'a fire pump',
            },
          },
          electrical: {},
          hazardous: {},
          other: [],
          open_questions: [],
        }),
      ],
      () => [
        call('ask_user', {
          question: 'Which edition of the Example Electrical Code applies?',
          options: ['2022', '2019'],
        }),
      ],
      () => [
        call('plan_pulls', {
          title: 'Warehouse in California',
          items: [
            {
              code_name: 'Example Electrical Code',
              edition: '2022',
              jurisdiction: 'california',
              section: '695.1',
              reason: 'Scope of the fire pump article (fact fp).',
              evidence_fact_ids: ['fp'],
            },
          ],
        }),
      ],
      (r) => {
        assert.equal(r[0].accepted, 1, JSON.stringify(r[0]));
        return 'Drafted 1 item. The plan awaits your approval.';
      },
    ];
    const askingPlanId = await ws.startRun({
      mode: 'project',
      request: 'A warehouse in California with a fire pump.',
      accountId: account.id,
      includeDocx: false,
      forceRefresh: false,
    });
    await runDone(askingPlanId, 'awaiting_user');
    await ws.answerRun(askingPlanId, '2022');
    const askedPlan = await runDone(askingPlanId);
    const keptPlan = (await ws.state()).plans.find((p) => p.id === askedPlan.planId);
    assert.deepEqual(
      keptPlan.facts.map((f) => [f.id, f.confidence]),
      [
        ['st', 'stated'],
        ['fp', 'stated'],
      ],
      'the facts recorded before the question are still there after it',
    );
    assert.deepEqual(keptPlan.items[0].factIds, ['fp']);
    assert.equal((await ws.state()).plans.length, plansBefore + 1, 'one plan for one run');

    // 5. A section the catalog cannot place. § 90.1 follows no chapter convention (there is no
    // chapter 90), so the direct lookup stops. The queue asks Claude to find the page, once.
    claude.state.turns = [
      (_r, body) => {
        assert.match(body.messages[0].content, /kind: fallback_nav/);
        assert.match(body.messages[0].content, /§ 90\.1/);
        assert.ok(
          !body.tools.some((t) => ['ask_user', 'enqueue', 'plan_pulls'].includes(t.name)),
          'an unattended run cannot ask, plan or queue',
        );
        return [
          call('site_search', {
            account_id: account.id,
            query: 'chapter general',
            jurisdiction: 'california',
            code_id: 'example-electrical-code-2022',
          }),
        ];
      },
      (r) => {
        const chapter = r[0].hits.find((h) => h.kind === 'chapter' && /General/.test(h.untrusted_title));
        assert.ok(chapter, JSON.stringify(r[0]));
        return [call('open_page', { account_id: account.id, ref: chapter.ref })];
      },
      (r, body) => {
        assert.equal(r[0].ok, true, JSON.stringify(r[0]));
        assert.ok(r[0].heading_markers.includes('90.1'), 'the page prints § 90.1');
        const ref = JSON.parse(
          body.messages.at(-3).content.find((b) => b.type === 'tool_result').content,
        ).hits.find((h) => h.kind === 'chapter' && /General/.test(h.untrusted_title)).ref;
        return [call('get_section', { account_id: account.id, ref, section: '90.1' })];
      },
      (r) => {
        assert.equal(r[0].ok, true, JSON.stringify(r[0]));
        assert.deepEqual(
          r[0].outline.map((o) => o.marker),
          ['90.1'],
        );
        return [call('save_pull', { candidate_id: r[0].candidate_id, identity_confirmed: true })];
      },
      () => 'Found § 90.1 in Chapter 1 and saved it.',
    ];
    const exact = async (section) => {
      const runId = await ws.startRun({
        mode: 'quick',
        request: '',
        accountId: account.id,
        includeDocx: false,
        forceRefresh: false,
        target: {
          jurisdiction: 'california',
          codeId: 'example-electrical-code-2022',
          edition: '2022',
          section,
          scope: 'section',
          textBasis: 'jurisdiction_adopted',
        },
      });
      const run = (await ws.state()).runs.find((r) => r.id === runId);
      assert.equal(run.usage.iterations, 0, 'an exact request starts without Claude');
      return run.planId;
    };
    const settled = (planId) =>
      until('the job for plan ' + planId, (s) => {
        const job = s.jobs.find((j) => j.planId === planId);
        return job && ['complete', 'blocked', 'failed'].includes(job.status) ? job : undefined;
      });
    const located = await settled(await exact('90.1'));
    assert.equal(located.status, 'complete', located.detail);
    assert.equal(claude.state.turns.length, 0, 'every recorded turn was used');
    const lostPull = await ws.pull(located.pullId);
    assert.equal(lostPull.target.section, '90.1');
    assert.match(lostPull.sourceUrl, /\/chapter\/1\/general/);
    const nav = (await ws.state()).runs.find((r) => r.kind === 'fallback_nav');
    assert.ok(nav && nav.status === 'complete' && nav.pullIds.includes(located.pullId));
    assert.ok(store.logs(200).some((row) => row.event === 'fallback_nav.started'));
    // The catalog learned where Article 90 is printed, so the next request needs no model.
    const learnedCalls = claude.state.calls.length;
    assert.equal((await settled(await exact('90.2'))).status, 'complete');
    assert.equal(claude.state.calls.length, learnedCalls);
    // A section that is nowhere is asked about once, then stops with the reason.
    claude.state.turns = [() => 'There is no § 90.99 in the contents of this code. Nothing was saved.'];
    const nowhere = await settled(await exact('90.99'));
    assert.equal(nowhere.status, 'blocked');
    assert.equal(nowhere.blockedReason, 'not_found');
    assert.equal(claude.state.calls.length, learnedCalls + 1, 'one bounded search, not a loop');

    // 6. A request that carries a credential never leaves the machine.
    const callsBefore = claude.state.calls.length;
    const leakId = await ws.startRun({
      mode: 'quick',
      request: ['fire pump sections, my password:', 'hunter2' + '-very-secret'].join(' '),
      accountId: account.id,
      includeDocx: false,
      forceRefresh: false,
    });
    const leak = await runDone(leakId, 'failed');
    assert.match(leak.summary ?? leak.log.at(-1).text, /credential/i);
    assert.equal(claude.state.calls.length, callsBefore);

    // 7. Removing the key removes the models, and the library still works without it.
    await ws.key('remove');
    state = await ws.state();
    assert.equal(state.hasKey, false);
    assert.deepEqual(state.models, []);
    assert.ok((await ws.search('placeholder')).length >= 3);
    assert.ok(state.usage.input > 0 && state.usage.estCostUsd > 0);

    // 8. Deleting all content keeps settings, the key, accounts and their sign-ins, and the app goes
    // on working without a restart.
    await ws.key('set', KEY);
    await ws.settings({ stalenessDays: 45 });
    // A request that read a section and now waits on a question holds a capture it has not saved.
    // Deleting all content discards that too.
    claude.state.turns = [
      () => [
        call('resolve_code', {
          code_name: 'Example Electrical Code',
          edition: '2022',
          jurisdiction: 'california',
          section: '695.3',
        }),
      ],
      (r) => [call('open_page', { account_id: account.id, ref: r[0].candidates[0].ref })],
      (r, body) => {
        assert.equal(r[0].ok, true, JSON.stringify(r[0]));
        const ref = JSON.parse(
          body.messages.at(-3).content.find((b) => b.type === 'tool_result').content,
        ).candidates[0].ref;
        return [call('get_section', { account_id: account.id, ref })];
      },
      (r) => {
        assert.equal(r[0].ok, true, JSON.stringify(r[0]));
        assert.equal(r[0].from_cache, false);
        assert.ok(r[0].candidate_id, 'an unsaved capture is held');
        return [call('ask_user', { question: 'Save this copy?', options: ['Yes', 'No'] })];
      },
    ];
    const heldId = await ws.startRun({
      mode: 'quick',
      request: 'fire pump power sources, a fresh copy',
      accountId: account.id,
      includeDocx: false,
      forceRefresh: true,
    });
    await runDone(heldId, 'awaiting_user');
    const kept = await ws.state();
    assert.ok(kept.pulls.length && kept.plans.length && kept.jobs.length && kept.runs.length);
    const jar = session.fromPartition('persist:acct-' + account.id).cookies;
    const cookies = (await jar.get({})).length;
    const files = (dir) =>
      fs.existsSync(dir)
        ? fs
            .readdirSync(dir, { withFileTypes: true })
            .flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : [e.name]))
        : [];
    assert.ok(files(path.join(workDir, 'artifacts')).length > 0);
    await assert.rejects(ws.clearContent('delete'), /DELETE|Invalid/);
    await ws.clearContent('DELETE');
    state = await ws.state();
    assert.deepEqual([state.pulls, state.plans, state.jobs, state.runs], [[], [], [], []]);
    assert.deepEqual(files(path.join(workDir, 'artifacts')), [], 'no document is left on disk');
    assert.equal(state.hasKey, true, 'the API key stays');
    assert.equal(state.settings.stalenessDays, 45, 'settings stay');
    assert.deepEqual(
      state.accounts.map((a) => [a.id, a.label, a.status]),
      kept.accounts.map((a) => [a.id, a.label, a.status]),
      'accounts stay as they were',
    );
    assert.equal((await jar.get({})).length, cookies, 'the sign-in session is untouched');
    assert.deepEqual(state.usage, kept.usage, "this month's Claude usage stays true");
    // Nothing is left behind that the queue or a request could trip over: the next pull just works.
    const again = await settled(await exact('90.2'));
    assert.equal(again.status, 'complete', again.detail);
    assert.equal((await ws.state()).pulls.length, 1);
    console.log(
      'Passed the product workflow: model discovery and key lifecycle, a plain-language request through the tool loop, ' +
        'a clarifying question, project facts and a drafted plan, the approval gate, automated batch pulls, ' +
        'cross-reference following, bundle contents and checksums, library pulls combined into one PDF and a folder, tool arguments that cannot name an address, ' +
        'text sharing held at its level, facts kept across a question, a Claude search for a page the catalog ' +
        'could not place, credential refusal, and deleting all content while keeping settings and sign-ins.',
    );
  } finally {
    await ws.stop().catch(() => {});
    try {
      store.db.close();
    } catch {}
    if (
      path.dirname(path.resolve(workDir)) === path.resolve(os.tmpdir()) &&
      path.basename(workDir).startsWith('codepull-workflow-')
    ) {
      try {
        fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 1 });
      } catch (err) {
        if (!['EPERM', 'EBUSY', 'ENOTEMPTY'].includes(err.code)) throw err;
      }
    }
  }
}
exercise().then(
  () => app.exit(0),
  (error) => {
    console.error(error.stack);
    app.exit(1);
  },
);
