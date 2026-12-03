// The page reader, the account browser and the site module in real Chromium.
// Run after TypeScript compilation: electron test/browser.electron.cjs
const { app, BrowserWindow, session, webContents } = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { pageScript } = require('../dist/browser/isolated.js');
const { ElectronViewDriver, pacedDriver } = require('../dist/browser/driver.js');
const { Pacing } = require('../dist/browser/pacing.js');
const {
  chapterStruck,
  contentsEntries,
  readLocated,
  readSelection,
} = require('../dist/extract/page.js');
const { buildCapture } = require('../dist/extract/build-tree.js');
const { getSiteAdapter, listSiteAdapters } = require('../dist/sites/registry.js');
const fixture = require('./fixtures/browser-source.cjs');
const site = require('./fixtures/site.cjs');

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'codepull-browser-test-')));
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});
// Exercise the production viewer and its controls without displaying fixture windows.
app.on('browser-window-created', (_event, window) => {
  window.show = () => {};
  window.showInactive = () => {};
});
const adapter = getSiteAdapter('upcodes');
const target = {
  jurisdiction: 'california',
  codeId: 'example-code-2022',
  edition: '2022',
  section: '100.1',
};

/** Run a page program on arbitrary markup, the way the driver does on a site page. */
async function read(win, body, main, args, title = 'Example Code 2022 | Viewer') {
  const html = `<!doctype html><meta charset="utf-8"><title>${title}</title>${body}`;
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  const result = await win.webContents.executeJavaScriptInIsolatedWorld(1007, [
    { code: pageScript(main, args) },
  ]);
  if (result.error) throw new Error(result.error);
  return result.value;
}
const spec = (section, extra = {}) => ({
  section,
  path: [],
  scope: 'section',
  anchors: [section],
  ...extra,
});
const texts = (capture) => capture.lines.filter((l) => l.kind === 'text').map((l) => l.text);
const letters = (s) => s.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
const agrees = (capture) => letters(capture.selection) === letters(capture.coverage.join(' '));

async function reader(win) {
  // What the reader keeps, what it sets aside, and that Chromium agrees with its account of the range.
  const styled = await read(
    win,
    `<style>.caps{text-transform:uppercase}.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
      .row{display:flex;gap:8px}.mark{user-select:none}.wrap{display:contents}.icon{font-family:"Material Icons"}</style>
    <div id="toc"><a href="#a">100.1 Scope of the sample</a><a href="#b">100.2 Next sample</a></div>
    <main><h2 class="row"><span>100.1</span><span>Scope of the sample</span></h2>
    <p>First sentence<span class="sr"> hidden helper</span> continues <button>Copy link</button> to the end.</p>
    <div class="wrap"><p>Text inside a wrapper without a box.</p></div>
    <p><span class="mark">(1)</span> A marker that cannot be selected.</p>
    <p>An <span role="button" tabindex="0">inline control</span> inside a sentence.</p>
    <p>Heading icon <i class="icon" aria-hidden="true">link</i> stays out.</p>
    <svg width="16" height="16"><title>Decoration</title><circle r="4"/></svg>
    <img alt="A sample figure" width="320" height="200" src="data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==">
    <table><tr><td>Outer<table><tr><td>Inner</td></tr></table></td></tr></table>
    <h3 class="caps"><b>(a) lower case in the source</b></h3><p>Body under the capitalised heading.</p>
    <button>UpCodes Diagrams (3)</button>
    <h2>100.2 Next sample</h2><p>After.</p></main>`,
    readLocated,
    [spec('100.1'), '2022'],
  );
  assert.ok(!styled.error, JSON.stringify(styled));
  assert.deepEqual(texts(styled), [
    '100.1 Scope of the sample',
    'First sentence continues to the end.',
    'Text inside a wrapper without a box.',
    '(1) A marker that cannot be selected.',
    'An inline control inside a sentence.',
    'Heading icon stays out.',
    '(A) LOWER CASE IN THE SOURCE',
    'Body under the capitalised heading.',
  ]);
  assert.ok(agrees(styled), 'Chromium and the reader account for the same characters');
  assert.deepEqual(
    styled.lines.filter((l) => l.kind === 'gap').map((l) => [l.figure, !!l.table]),
    [
      [true, false],
      [false, true],
    ],
    'a real figure and a nested table are recorded as gaps; a 16 px icon is not',
  );
  assert.deepEqual(styled.signals, ['interactive_text_kept']);
  assert.deepEqual(styled.boundary, { confirmed: true, next: '100.2' });
  assert.equal(styled.lines[0].heading, true);

  // Bold run-in headings in plain blocks, a duplicate marker in running text, and the end of the code.
  const plain = await read(
    win,
    `<div class="content">
     <div><b>Section 100 Sample Group</b></div>
     <div><b>100.1 General.</b> Body of the first sample. See <b>100.3</b> for more.</div>
     <div><b>100.1.1 Detail.</b> Body of the detail.</div>
     <div><b>100.3 Last.</b> The last sample in the chapter.</div></div>
     <div class="foot">Footer words outside the code</div>`,
    readLocated,
    [spec('100.1'), '2022'],
  );
  assert.deepEqual(
    plain.lines.map((l) => [l.text.slice(0, 22), l.heading, l.boldPrefix]),
    [
      ['100.1 General. Body of', false, 14],
      ['100.1.1 Detail. Body o', false, 15],
    ],
  );
  assert.equal(plain.boundary.next, '100.3');
  const last = await read(
    win,
    `<div class="content"><div><b>100.1 General.</b> One.</div><div><b>100.3 Last.</b> The last sample.</div></div>
     <div class="foot">Footer words outside the code</div>`,
    readLocated,
    [spec('100.3'), '2022'],
  );
  assert.equal(last.boundary.confirmed, false, 'nothing after the last section confirms where it ends');
  assert.deepEqual(
    texts(last),
    ['100.3 Last. The last sample.'],
    'text outside the code is not swept in',
  );
  // A last heading with no text of its own takes none from outside the code either: the box
  // around the numbered headings holds the code's text, so it shows where the code ends.
  const bare = await read(
    win,
    `<div class="content"><h2>100.1 General</h2><p>One.</p><h2>100.3 Last</h2></div>
     <div class="foot">Footer words outside the code</div>`,
    readLocated,
    [spec('100.3'), '2022'],
  );
  assert.deepEqual(texts(bare), ['100.3 Last']);
  assert.deepEqual(bare.signals, []);
  // A chapter whose only numbered heading is its own, in a box of its own: the heading's box
  // says nothing about where the text is. All of it is read, and the reader says how it ended.
  const unnumbered = `<div class="head"><h1>Chapter 5 Sample Standards</h1></div>
     <div class="body"><p>First sample standard.</p><h2>SSI</h2><p>Second sample standard.</p></div>`;
  const standards = await read(win, unnumbered, readLocated, [
    spec('5', { scope: 'chapter' }),
    '2022',
    true,
  ]);
  assert.deepEqual(texts(standards), [
    'Chapter 5 Sample Standards',
    'First sample standard.',
    'SSI',
    'Second sample standard.',
  ]);
  assert.deepEqual(standards.signals, ['end_without_numbered_headings']);
  assert.equal(standards.boundary.confirmed && standards.boundary.pageEnd, true);
  assert.ok(agrees(standards));
  // A heading that prints the chapter as reserved has no text to look for.
  const reservedPage = await read(
    win,
    `<div class="head"><h1>Chapter 5 [Reserved]</h1></div><div class="other"><p>Words of the site.</p></div>`,
    readLocated,
    [spec('5', { scope: 'chapter' }), '2022', true],
  );
  assert.deepEqual(texts(reservedPage), ['Chapter 5 [Reserved]']);

  // Subsections, including a depth the page prints no heading for.
  const nested = `<h2>100.1 Sample</h2><p>Intro.</p><h3>(A) First</h3><p>A body.</p>
    <h3>(B) Second</h3><h4>(1) One</h4><p>(a) <i>Title.</i> Lettered text.</p><h4>(2) Two</h4><p>Two body.</p>
    <h3>(C) Third</h3><p>C body.</p><h2>100.2 Next</h2>`;
  const b = await read(win, nested, readLocated, [
    spec('100.1', { scope: 'subsection', path: ['(B)'] }),
    '2022',
  ]);
  assert.deepEqual(texts(b)[0], '(B) Second');
  assert.equal(b.boundary.next, '(C)');
  assert.equal(texts(b).length, 5);
  const b2 = await read(win, nested, readLocated, [
    spec('100.1', { scope: 'subsection', path: ['(B)', '(2)'] }),
    '2022',
  ]);
  assert.deepEqual(texts(b2), ['(2) Two', 'Two body.']);
  const deep = await read(win, nested, readLocated, [
    spec('100.1', { scope: 'subsection', path: ['(B)', '(1)', '(a)'] }),
    '2022',
  ]);
  assert.deepEqual(deep.narrowedPath, ['(B)', '(1)']);
  assert.deepEqual(texts(deep), ['(1) One', '(a) Title. Lettered text.']);

  // Article and chapter units, and a heading that is not on the page.
  const article = `<h1>Chapter 6 Special Equipment</h1><h2>Article 695 Sample Pumps</h2><h2>695.1 Scope</h2><p>One.</p>
    <h2>695.3 Sources</h2><p>Three.</p><h2>Article 700 Emergency Samples</h2><h2>700.1 Scope</h2><p>Seven.</p>`;
  const whole = await read(win, article, readLocated, [spec('695', { scope: 'article' }), '2022']);
  assert.deepEqual(texts(whole), [
    'Article 695 Sample Pumps',
    '695.1 Scope',
    'One.',
    '695.3 Sources',
    'Three.',
  ]);
  assert.equal(whole.chapter, 'Chapter 6 Special Equipment');
  const missing = await read(win, article, readLocated, [spec('696.1'), '2022']);
  assert.equal(missing.error, 'section_not_found');
  assert.deepEqual(
    missing.outline.map((o) => o.marker),
    ['Chapter 6', 'Article 695', '695.1', '695.3', 'Article 700', '700.1'],
    'the printed markers are reported so the right chapter can be found next time',
  );
  assert.ok(!JSON.stringify(missing.outline).includes('One.'));
  // The reader names the code whatever year its title prints: a state may title a model code by
  // the year it adopted it, and the tree builder weighs that year against the code's address
  // (`buildCapture`). A code whose only name with a year reads as a chapter is left unnamed.
  const otherYear = await read(win, article, readLocated, [spec('695.1'), '2019']);
  assert.equal(otherYear.title, 'Example Code 2022');
  const chapterOnly = await read(
    win,
    article,
    readLocated,
    [spec('695.1'), '2019'],
    'Chapter 6 Example Code 2022 | Viewer',
  );
  assert.equal(chapterOnly.error, 'invalid');
}

app
  .whenReady()
  .then(async () => {
    const win = new BrowserWindow({
      show: false,
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    try {
      assert.deepEqual(
        listSiteAdapters().map((a) => a.id),
        ['upcodes'],
      );
      assert.throws(() => getSiteAdapter('unknown'), /enabled/);
      await reader(win);

      // A highlighted range, as a user captures by hand.
      await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(fixture.html));
      await win.webContents.executeJavaScript(fixture.select);
      const selected = await win.webContents.executeJavaScriptInIsolatedWorld(1007, [
        { code: pageScript(readSelection, ['2022']) },
      ]);
      const built = buildCapture(adapter.parseViewerURL(fixture.url), target, selected.value, 'test@1');
      assert.ok(built.tree.blocks.some((b) => b.type === 'table' && b.rows[0][1].text === 'Right'));
      assert.ok(
        built.tree.blocks.some((b) => 'spans' in b && b.spans.some((s) => s.marks.includes('i'))),
      );
      assert.ok(built.rawLines.includes('Final paragraph.'));
      assert.equal(built.tree.meta.adoptionBannerRaw, 'Adopts With Amendments');
      assert.equal(built.tree.meta.headerLine, 'Example Building Code 2022 · Chapter 1 General');

      // The account browser: one isolated profile per account, guarded navigation, session reading.
      const driver = new ElectronViewDriver(() => adapter);
      const kv = new Map();
      const pacing = new Pacing(
        { get: (k, f) => (kv.has(k) ? kv.get(k) : f), set: (k, v) => void kv.set(k, v) },
        () => ({
          minDelaySec: 6,
          jitterSec: 0,
          maxPerHour: 120,
          maxPerDay: 600,
          intraChapterDelayMs: 500,
          activeWorkers: 2,
        }),
        { now: () => Date.now(), random: () => 0, sleep: async () => {} },
      );
      const ctx = (accountId) => ({
        driver: pacedDriver(driver, pacing, () => 'Fixture'),
        accountId,
        log: () => {},
      });
      const html = fixture.html;
      const viewerUrl = fixture.url;
      const testProfile = session.fromPartition('persist:acct-fixture');
      const seen = [];
      testProfile.protocol.handle('https', (request) => {
        seen.push(request.url);
        if (request.url.includes('/away')) return Response.redirect('https://up.codes/pricing', 302);
        const body = request.url.includes('limited') ? 'Try later' : html;
        return new Response(body, {
          status: request.url.includes('limited') ? 429 : 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
      });
      await driver.show('fixture', 'Offline fixture', 'https://up.codes/home');
      const home = webContents.getAllWebContents().find((w) => w.session === testProfile);
      const closedMenu = '<button aria-label="Open user menu">AB</button>';
      const welcome = '<h2>Welcome back, fixture</h2>';
      const sessionWith = async (markup) => {
        await home.executeJavaScript('document.body.innerHTML = ' + JSON.stringify(markup));
        return adapter.checkSession(ctx('fixture'));
      };
      assert.equal(
        (await sessionWith(closedMenu + welcome + '<button>Start Free Trial</button>')).state,
        'signed_in',
      );
      assert.equal((await sessionWith(closedMenu)).state, 'unknown');
      const inconclusive = await sessionWith(welcome);
      assert.equal(inconclusive.state, 'unknown');
      assert.match(inconclusive.reason, /open the user menu/i);
      assert.equal(
        (await sessionWith(closedMenu + '<div hidden>' + welcome + '</div>')).state,
        'unknown',
      );
      assert.equal((await sessionWith('<button>Log out</button>')).state, 'signed_in');
      assert.equal(
        (await sessionWith(closedMenu + welcome + '<input type="password">')).state,
        'signed_out',
      );
      assert.equal((await adapter.detectBlocked(ctx('fixture'))).reason, 'session_expired');
      await sessionWith(closedMenu + welcome + '<dialog open>Subscription required</dialog>');
      assert.equal((await adapter.detectBlocked(ctx('fixture'))).reason, 'paywall');
      await sessionWith(closedMenu + welcome + '<h1>Verify you are human</h1>');
      assert.equal((await adapter.detectBlocked(ctx('fixture'))).reason, 'challenge');
      await sessionWith(closedMenu + welcome);
      assert.equal(await adapter.detectBlocked(ctx('fixture')), null);

      await driver.show('fixture', 'Offline fixture', viewerUrl);
      const page = webContents.getAllWebContents().find((w) => w.session === testProfile);
      assert.ok(page);
      await assert.rejects(
        adapter.captureSelection(ctx('fixture'), target),
        /select from the section heading/,
      );
      await page.executeJavaScript(fixture.select);
      const actual = await adapter.captureSelection(ctx('fixture'), target);
      assert.deepEqual(actual.rawLines, built.rawLines);
      assert.equal(actual.tree.meta.sourceUrl, viewerUrl);
      // The live CEC viewer increments a named counter on li::before, restarting
      // in each ol. Include native, custom ::marker and unsupported formats too.
      await page.executeJavaScript(`(() => {
        const style = document.createElement('style');
        style.textContent = '.content-root ol.u-list-parenthesized{counter-reset:list-item list}' +
          '.content-root .u-list-parenthesized>li{list-style:none;position:relative}' +
          '.content-root .u-list-parenthesized>li:before{counter-increment:list;position:absolute;left:-20px;content:"(" counter(list,decimal) ")"}' +
          '.lettered{list-style:lower-alpha}' +
          '.unsupported{list-style:none}.unsupported>li:before{content:"x" / "spoken alternate"}' +
          '.plain{list-style:none}.inner{list-style:none}.inner>li>span:before{content:counter(list-item)}' +
          '.beside{list-style:none}.beside>li>i:before{content:counter(list-item) ")"}';
        document.head.append(style);
        document.querySelector('#capture').innerHTML =
          '<h2>100.1 Scope</h2><section><h3>(A) Covered</h3><div class="content-root">' +
          '<ol class="u-list-parenthesized"><li>Alpha</li><li>Bravo</li></ol></div></section>' +
          '<section><h3>(B) Not Covered</h3><div class="content-root"><ol class="u-list-parenthesized">' +
          '<li>Charlie</li><li>Delta<div>Nested note</div></li><li>Echo</li></ol></div></section>' +
          '<ol reversed start="8"><li>Eight<ol class="lettered" start="2"><li>Bravo nested</li></ol></li>' +
          '<li value="4">Four</li></ol><ol class="unsupported"><li>Check label</li></ol>' +
          // A list the page prints with no numbers or bullets has nothing missing. One whose
          // labels are generated inside the item still has.
          '<ul class="plain"><li>Foxtrot plain</li><li>Golf plain</li></ul>' +
          '<ol class="inner"><li><span>Hotel inner</span></li></ol>' +
          '<ol class="beside"><li><i></i>India beside</li></ol>';
      })()`);
      await page.executeJavaScript(fixture.select);
      const numbered = await adapter.captureSelection(ctx('fixture'), target);
      assert.deepEqual(
        numbered.tree.blocks
          .filter((b) => b.type === 'list_item')
          .map((b) => [b.marker, b.text, b.level]),
        [
          ['(1)', 'Alpha', 1],
          ['(2)', 'Bravo', 1],
          ['(1)', 'Charlie', 1],
          ['(2)', 'Delta', 1],
          ['(3)', 'Echo', 1],
          ['8.', 'Eight', 1],
          ['b.', 'Bravo nested', 2],
          ['4.', 'Four', 1],
        ],
      );
      assert.equal(numbered.tree.blocks.filter((b) => b.type === 'gap').length, 3);
      const texts = numbered.tree.blocks.map((b) => [b.type, b.text]);
      for (const plain of ['Foxtrot plain', 'Golf plain']) {
        const at = texts.findIndex(([, text]) => text === plain);
        assert.equal(texts[at][0], 'paragraph');
        assert.notEqual(texts[at - 1][0], 'gap', plain);
      }
      for (const labelled of ['Hotel inner', 'India beside'])
        assert.equal(texts[texts.findIndex(([, text]) => text === labelled) - 1][0], 'gap', labelled);
      assert.ok(numbered.rawLines.includes('(2) Delta'));

      // Purchase and sign-up addresses: refused up front, and refused when a page redirects there.
      await assert.rejects(driver.show('fixture', 'Fixture', 'https://up.codes/checkout'), /address/);
      await assert.rejects(driver.open('fixture', 'https://up.codes/checkout'), /outside/);
      await assert.rejects(driver.open('fixture', 'https://example.com/'), /outside/);
      // A code page that sends the account to a purchase page means the account lacks access.
      // That is a stop for the account, not a problem with one pull.
      await assert.rejects(
        driver.open('fixture', viewerUrl.replace('/general', '/away')),
        (error) => error.reason === 'paywall' && /did not open it/.test(error.message),
      );
      // App code loads codes, chapters and code lists, and nothing else on the site.
      for (const elsewhere of [
        'https://up.codes/',
        'https://up.codes/account',
        viewerUrl.split('#')[0] + '?x=1',
        'https://up.codes/viewer/california/../../logout',
      ])
        await assert.rejects(driver.open('fixture', elsewhere), /outside/, elsewhere);
      assert.ok(!seen.some((url) => /checkout|pricing|example\.com/.test(url)));

      // Each account has its own storage, and it survives closing the window.
      await driver.open('fixture', viewerUrl);
      const current = webContents.getAllWebContents().find((w) => w.session === testProfile);
      await current.executeJavaScript("localStorage.setItem('isolation-proof','profile-a')");
      const secondProfile = session.fromPartition('persist:acct-fixture-b');
      secondProfile.protocol.handle(
        'https',
        () => new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
      );
      await driver.open('fixture-b', viewerUrl);
      const second = webContents.getAllWebContents().find((w) => w.session === secondProfile);
      assert.equal(await second.executeJavaScript("localStorage.getItem('isolation-proof')"), null);
      await driver.closeAccount('fixture', false);
      await driver.open('fixture', viewerUrl);
      const reopened = webContents.getAllWebContents().find((w) => w.session === testProfile);
      assert.equal(
        await reopened.executeJavaScript("localStorage.getItem('isolation-proof')"),
        'profile-a',
      );

      // A rate limit is a stop, whichever way the page is reached.
      await assert.rejects(
        adapter.openSection(ctx('fixture'), {
          url: viewerUrl.replace('/general', '/limited'),
          chapterUrl: viewerUrl.replace('/general', '/limited').split('#')[0],
          confidence: 'guess',
        }),
        (err) => err.reason === 'rate_limited',
      );
      await assert.rejects(
        adapter.captureSelection(ctx('fixture'), target),
        (err) => err.reason === 'rate_limited',
      );

      // The site's own index and contents pages, read as addresses and short labels.
      const pages = site.createSite();
      const catalogProfile = session.fromPartition('persist:acct-catalog');
      catalogProfile.protocol.handle('https', (request) => pages.handle(request));
      const codes = await adapter.listCodes(ctx('catalog'), 'california');
      assert.deepEqual(
        codes.map((c) => [c.codeId, c.title, c.edition]),
        [
          ['example-electrical-code-2022', 'Example Electrical Code 2022', '2022'],
          ['example-building-code-2022', 'Example Building Code 2022', '2022'],
        ],
      );
      const chapters = await adapter.readToc(ctx('catalog'), {
        jurisdiction: 'california',
        codeId: 'example-electrical-code-2022',
      });
      assert.deepEqual(
        chapters.map((c) => [c.n, c.slug, c.title]),
        [
          ['1', 'general', 'Chapter 1 General'],
          ['6', 'special-equipment', 'Chapter 6 Special Equipment'],
          ['7', 'special-conditions', 'Chapter 7 Special Conditions'],
          ['8', 'communications', 'Chapter 8 Communications'],
        ],
      );
      // A code whose contents list an annex with no link: it is kept, in its place, marked as a
      // chapter with no page. It never becomes an address.
      const listed = await adapter.readToc(ctx('catalog'), {
        jurisdiction: 'nevada',
        codeId: 'example-mechanical-code-2024',
      });
      assert.deepEqual(
        listed.slice(-2).map((c) => [c.n, c.slug, c.title, !!c.unlinked]),
        [
          ['appendix-a', 'sample-appendix', 'Appendix A Sample Appendix', false],
          ['B', '', 'Informative Annex B Sample Guidance', true],
        ],
      );
      assert.equal(listed.filter((c) => c.unlinked).length, 1);
      assert.ok(!listed.some((c) => c.deleted), 'no chapter of a code without strikes is deleted');
      // A code whose contents strike a chapter through: that chapter is deleted, and only that one.
      const amended = await adapter.readToc(ctx('catalog'), {
        jurisdiction: 'utah',
        codeId: 'example-amended-code-2021',
      });
      assert.deepEqual(
        amended.map((c) => [c.n, !!c.deleted]),
        [
          ['1', false],
          ['2', true],
          ['3', false],
          ['4', false],
        ],
      );
      // How an entry without a link is told apart from a chapter's own number beside its link,
      // from a hidden entry, and from a heading printed outside the contents.
      // Served from the site's own origin: contents links are links to the same site.
      const contentsWindow = new BrowserWindow({
        show: false,
        webPreferences: { partition: 'persist:contents-markup', sandbox: true, contextIsolation: true },
      });
      session
        .fromPartition('persist:contents-markup')
        .protocol.handle(
          'https',
          () => new Response(markup, { headers: { 'Content-Type': 'text/html' } }),
        );
      let markup = '';
      const readServed = async (body, main, args) => {
        markup = `<!doctype html><meta charset="utf-8"><title>Contents</title>${body}`;
        await contentsWindow.loadURL('https://up.codes/viewer/x/y');
        const result = await contentsWindow.webContents.executeJavaScriptInIsolatedWorld(1007, [
          { code: pageScript(main, args) },
        ]);
        if (result.error) throw new Error(result.error);
        return result.value;
      };
      const entries = await readServed(
        `<h1>Chapter 9 Not In The Contents</h1>
        <ol><li><span>Chapter 3</span> <a href="/viewer/x/y/chapter/3/planning">Sample Planning</a></li>
          <li><a href="/viewer/x/y/chapter/4/fire">Chapter 4 Sample Fire</a></li>
          <li><span title="Not hosted"><b>Annex C</b> Sample Notes</span></li>
          <li style="display:none">Annex D Hidden Sample</li>
          <li><a href="/viewer/x/y/chapter/appendix-e/e">Appendix E Sample</a></li></ol>`,
        contentsEntries,
        ['^/viewer/x/y/chapter/([\\w.-]+)/([\\w%-]+)/?$'],
      );
      const shownEntries = (found) => found.map((e) => [e.path ?? '', e.label]);
      assert.deepEqual(shownEntries(entries), [
        ['/viewer/x/y/chapter/3/planning', 'Sample Planning'],
        ['/viewer/x/y/chapter/4/fire', 'Chapter 4 Sample Fire'],
        ['', 'Annex C Sample Notes'],
        ['/viewer/x/y/chapter/appendix-e/e', 'Appendix E Sample'],
      ]);
      const chapterPattern = ['^/viewer/x/y/chapter/([\\w.-]+)/([\\w%-]+)/?$'];
      // One hosted chapter, its unlinked annexes in the entries beside it.
      assert.deepEqual(
        shownEntries(
          await readServed(
            `<ol><li><a href="/viewer/x/y/chapter/1/one">Chapter 1 Sample One</a></li>
            <li><span>Informative Annex A Sample Guidance</span></li><li>Informative Annex B Sample Tables</li></ol>`,
            contentsEntries,
            chapterPattern,
          ),
        ),
        [
          ['/viewer/x/y/chapter/1/one', 'Chapter 1 Sample One'],
          ['', 'Informative Annex A Sample Guidance'],
          ['', 'Informative Annex B Sample Tables'],
        ],
      );
      // Hosted chapters in one list, the annexes in a list of their own beside it.
      assert.deepEqual(
        shownEntries(
          await readServed(
            `<div><ol><li><a href="/viewer/x/y/chapter/1/one">Chapter 1 Sample One</a></li>
              <li><a href="/viewer/x/y/chapter/2/two">Chapter 2 Sample Two</a></li></ol>
            <ul><li>Informative Annexes<ul><li>Annex A Sample Guidance</li><li>Annex B Sample Tables</li></ul></li></ul></div>`,
            contentsEntries,
            chapterPattern,
          ),
        ),
        [
          ['/viewer/x/y/chapter/1/one', 'Chapter 1 Sample One'],
          ['/viewer/x/y/chapter/2/two', 'Chapter 2 Sample Two'],
          ['', 'Annex A Sample Guidance'],
          ['', 'Annex B Sample Tables'],
        ],
      );
      // A flat contents of links and labels, with no list items at all.
      assert.deepEqual(
        shownEntries(
          await readServed(
            `<p>Chapter 5 is described below.</p><div class="toc"><a href="/viewer/x/y/chapter/1/one">Chapter 1 Sample One</a>
            <a href="/viewer/x/y/chapter/2/two">Chapter 2 Sample Two</a> <span class="muted">Annex C Sample Notes</span></div>`,
            contentsEntries,
            chapterPattern,
          ),
        ),
        [
          ['/viewer/x/y/chapter/1/one', 'Chapter 1 Sample One'],
          ['/viewer/x/y/chapter/2/two', 'Chapter 2 Sample Two'],
          ['', 'Annex C Sample Notes'],
        ],
        'a paragraph outside the contents is not an entry',
      );
      // A chapter the contents strike through, as a site marks one the jurisdiction deleted: by a
      // line drawn on its list item, on its link, or by a del element. Only the whole label counts.
      const strikes = `<style>.cut{text-decoration:line-through}</style>`;
      assert.deepEqual(
        (
          await readServed(
            `${strikes}<ol><li><a href="/viewer/x/y/chapter/1/one">Chapter 1 Sample One</a></li>
            <li class="cut"><a href="/viewer/x/y/chapter/2/two">Chapter 2 Sample Two</a></li>
            <li><a class="cut" href="/viewer/x/y/chapter/3/three">Chapter 3 Sample Three</a></li>
            <li><a href="/viewer/x/y/chapter/4/four"><del>Chapter 4 Sample Four</del></a></li>
            <li><a href="/viewer/x/y/chapter/5/five"><s>Chapter 5</s> Sample Five</a></li></ol>`,
            contentsEntries,
            chapterPattern,
          )
        ).map((e) => [e.label, !!e.struck]),
        [
          ['Chapter 1 Sample One', false],
          ['Chapter 2 Sample Two', true],
          ['Chapter 3 Sample Three', true],
          ['Chapter 4 Sample Four', true],
          ['Chapter 5 Sample Five', false],
        ],
      );
      const struckHere = (body) =>
        readServed(`${strikes}${body}`, chapterStruck, ['/viewer/x/y/chapter/20/sample-hangars']);
      assert.equal(
        await struckHere(
          `<aside><ol><li><a href="/viewer/x/y/chapter/19/before">Chapter 19 Sample Before</a></li>
          <li><a class="cut" href="/viewer/x/y/chapter/20/sample-hangars#20">Chapter 20 Sample Hangars</a></li></ol></aside>
          <main><h3>Sample notice</h3></main>`,
        ),
        true,
        'its own entry in the contents beside it is struck through',
      );
      assert.equal(
        await struckHere(
          `<nav><a href="/viewer/x/y/chapter/20/sample-hangars">Chapter 20 Sample Hangars</a></nav>
          <aside><a class="cut" href="/viewer/x/y/chapter/20/sample-hangars">Chapter 20 Sample Hangars</a></aside>`,
        ),
        false,
        'one entry for it printed plainly, and it is not taken as deleted',
      );
      assert.equal(
        await struckHere(
          `<aside><a class="cut" href="/viewer/x/y/chapter/20/sample-hangars">Sample Hangars</a>
          <a class="cut" href="/viewer/x/y/chapter/21/other">Chapter 21 Sample Other</a></aside>`,
        ),
        false,
        'a struck link that does not read as a contents entry, or leads elsewhere, says nothing',
      );
      assert.equal(
        await struckHere(
          `<aside><a href="/viewer/x/y/chapter/20/sample-hangars"><s>Chapter 20</s> Sample Hangars</a></aside>`,
        ),
        false,
        'a label struck only in part is not struck',
      );
      contentsWindow.destroy();
      assert.ok(!pages.state.requests.some((p) => /pricing/.test(p)));

      await driver.closeAccount('fixture', true);
      await driver.closeAccount('fixture-b', true);
      await driver.closeAccount('catalog', true);
      console.log(
        'Passed the page reader (kept, set-aside and gap content, run-in headings, subsections, articles), a highlighted selection, ' +
          'CSS-counter list markers, session and block detection, guarded navigation, two-account isolation, and catalog reading.',
      );
      app.exit(0);
    } catch (error) {
      console.error(error);
      app.exit(1);
    }
  })
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
