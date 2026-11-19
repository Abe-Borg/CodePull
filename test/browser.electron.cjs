// Run after TypeScript compilation: electron test/browser.electron.cjs
const { app, BrowserWindow, session, webContents } = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { readSelection } = require('../dist/browser/dom.js');
const { buildCapture } = require('../dist/browser/build-capture.js');
const { getSiteAdapter, listSiteAdapters } = require('../dist/browser/registry');
const accountBrowser = getSiteAdapter('upcodes');
const fixture = require('./fixtures/browser-source.cjs');
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'codepull-browser-test-')));
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});
// Exercise the production viewer and its controls without displaying fixture windows.
app.on('browser-window-created', (_event, window) => {
  window.show = () => {};
});
app
  .whenReady()
  .then(async () => {
    const win = new BrowserWindow({
      show: false,
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    try {
      const html = fixture.html;
      assert.deepEqual(
        listSiteAdapters().map((a) => a.id),
        ['upcodes'],
      );
      assert.equal(accountBrowser.capabilities.autonomousNavigation, false);
      assert.deepEqual(accountBrowser.supportedModes, ['assistive']);
      assert.throws(() => getSiteAdapter('unknown'), /enabled/);
      await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
      const read = () =>
        win.webContents.executeJavaScriptInIsolatedWorld(1007, [
          { code: '(' + readSelection.toString() + ')("2022")' },
        ]);
      await win.webContents.executeJavaScript(fixture.select);
      const data = await read();
      const target = {
        jurisdiction: 'california',
        codeId: 'example-code-2022',
        edition: '2022',
        section: '100.1',
      };
      const { tree, rawLines } = buildCapture(
        'https://up.codes/viewer/california/example-code-2022/chapter/1/general#100.1',
        target,
        data,
      );
      assert.ok(tree.blocks.some((b) => b.type === 'table' && b.rows[0][1].text === 'Right'));
      assert.ok(tree.blocks.some((b) => 'spans' in b && b.spans.some((s) => s.marks.includes('i'))));
      assert.ok(rawLines.includes('Final paragraph.'));
      assert.equal(tree.meta.adoptionBannerRaw, 'Adopts With Amendments');
      assert.equal(tree.meta.headerLine, 'Example Building Code 2022 · Chapter 1 General');
      const viewerUrl = fixture.url;
      const testProfile = session.fromPartition('persist:acct-fixture');
      const seen = [];
      testProfile.protocol.handle('https', (request) => {
        seen.push(request.url);
        const body = request.url.includes('limited') ? 'Try later' : html;
        return new Response(body, {
          status: request.url.includes('limited') ? 429 : 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
      });
      await accountBrowser.open('fixture', 'Offline fixture', 'https://up.codes/home');
      const home = webContents.getAllWebContents().find((w) => w.session === testProfile);
      const closedMenu = '<button aria-label="Open user menu">AB</button>';
      const welcome = '<h2>Welcome back, fixture</h2>';
      const sessionWith = async (markup) => {
        await home.executeJavaScript('document.body.innerHTML = ' + JSON.stringify(markup));
        return accountBrowser.checkSession('fixture');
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
      assert.equal(
        (await sessionWith(closedMenu + welcome + '<dialog open>Subscription required</dialog>')).state,
        'unknown',
      );
      assert.equal(
        (await sessionWith(closedMenu + welcome + '<h1>Verify you are human</h1>')).state,
        'unknown',
      );
      await accountBrowser.open('fixture', 'Offline fixture', viewerUrl);
      const site = webContents.getAllWebContents().find((w) => w.session === testProfile);
      assert.ok(site);
      await assert.rejects(accountBrowser.capture('fixture', target), /select from the section heading/);
      await site.executeJavaScript(fixture.select);
      const actual = await accountBrowser.capture('fixture', target);
      assert.deepEqual(actual.rawLines, rawLines);
      assert.equal(actual.tree.meta.sourceUrl, viewerUrl);
      // The live CEC viewer increments a named counter on li::before, restarting
      // in each ol. Include native, custom ::marker and unsupported formats too.
      await site.executeJavaScript(`(() => {
        const style = document.createElement('style');
        style.textContent = '.content-root ol.u-list-parenthesized{counter-reset:list-item list}' +
          '.content-root .u-list-parenthesized>li{list-style:none;position:relative}' +
          '.content-root .u-list-parenthesized>li:before{counter-increment:list;position:absolute;left:-20px;content:"(" counter(list,decimal) ")"}' +
          '.lettered{list-style:lower-alpha}' +
          '.unsupported{list-style:none}.unsupported>li:before{content:"x" / "spoken alternate"}';
        document.head.append(style);
        document.querySelector('#capture').innerHTML =
          '<h2>100.1 Scope</h2><section><h3>(A) Covered</h3><div class="content-root">' +
          '<ol class="u-list-parenthesized"><li>Alpha</li><li>Bravo</li></ol></div></section>' +
          '<section><h3>(B) Not Covered</h3><div class="content-root"><ol class="u-list-parenthesized">' +
          '<li>Charlie</li><li>Delta<div>Nested note</div></li><li>Echo</li></ol></div></section>' +
          '<ol reversed start="8"><li>Eight<ol class="lettered" start="2"><li>Bravo nested</li></ol></li>' +
          '<li value="4">Four</li></ol><ol class="unsupported"><li>Check label</li></ol>';
      })()`);
      await site.executeJavaScript(fixture.select);
      const numbered = await accountBrowser.capture('fixture', target);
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
      assert.equal(numbered.tree.blocks.filter((b) => b.type === 'gap').length, 1);
      assert.ok(numbered.rawLines.includes('(2) Delta'));
      await assert.rejects(
        accountBrowser.open('fixture', 'Fixture', 'https://up.codes/checkout'),
        /address/,
      );
      assert.ok(!seen.some((url) => url.includes('checkout')));
      await site.executeJavaScript("localStorage.setItem('isolation-proof','profile-a')");
      const secondProfile = session.fromPartition('persist:acct-fixture-b');
      secondProfile.protocol.handle(
        'https',
        () => new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
      );
      await accountBrowser.open('fixture-b', 'Second account', viewerUrl);
      const second = webContents.getAllWebContents().find((w) => w.session === secondProfile);
      assert.equal(await second.executeJavaScript("localStorage.getItem('isolation-proof')"), null);
      await accountBrowser.closeAccount('fixture', false);
      await accountBrowser.open('fixture', 'Reopened profile', viewerUrl);
      const reopened = webContents.getAllWebContents().find((w) => w.session === testProfile);
      assert.equal(
        await reopened.executeJavaScript("localStorage.getItem('isolation-proof')"),
        'profile-a',
      );
      await accountBrowser.open('fixture', 'Fixture', viewerUrl.replace('/general', '/limited'));
      await assert.rejects(
        accountBrowser.capture('fixture', target),
        (err) => err.reason === 'rate_limited',
      );
      await accountBrowser.closeAccount('fixture', true);
      await accountBrowser.closeAccount('fixture-b', true);
      console.log(
        'Passed Chromium selection, identity, styling, tables, two-account isolation, session reopening, guarded navigation and HTTP block checks.',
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
