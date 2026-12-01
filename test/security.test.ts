import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(import.meta.dirname, '..');
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');
const sources = (dir: string): string[] =>
  fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    return entry.isDirectory() ? sources(file) : /\.tsx?$/.test(entry.name) ? [file] : [];
  });

test('every window and page view is sandboxed and isolated', () => {
  const required = [
    'contextIsolation: true',
    'sandbox: true',
    'nodeIntegration: false',
    'webSecurity: true',
    'webviewTag: false',
    'allowRunningInsecureContent: false',
  ];
  const app = read('src/main/index.ts');
  const driver = read('src/browser/driver.ts');
  for (const setting of required) {
    assert.ok(app.includes(setting), 'app window: ' + setting);
    assert.ok(driver.includes(setting), 'account window: ' + setting);
  }
  // Every preference object for a site page is built from the shared secure set.
  const preferences = driver.match(/webPreferences:\s*\{[^}]*\}/g) ?? [];
  assert.ok(preferences.length >= 3);
  for (const block of preferences) assert.match(block, /\.\.\.secure\b/, block);
  for (const file of sources('src')) {
    const text = read(file);
    assert.ok(!/nodeIntegration:\s*true|contextIsolation:\s*false|sandbox:\s*false/.test(text), file);
    assert.ok(!/webSecurity:\s*false|webviewTag:\s*true/.test(text), file);
  }
});

test('the app window cannot navigate or open windows, and site pages refuse permissions', () => {
  const app = read('src/main/index.ts');
  assert.match(app, /setWindowOpenHandler\(\(\) => \(\{ action: 'deny' \}\)\)/);
  assert.match(app, /on\('will-navigate', \(e\) => e\.preventDefault\(\)\)/);
  const driver = read('src/browser/driver.ts');
  assert.match(driver, /setPermissionCheckHandler\(\(\) => false\)/);
  assert.match(driver, /setPermissionRequestHandler\(/);
  assert.match(driver, /will-download/);
  assert.match(driver, /will-attach-webview/);
});

test('the renderer has a strict content policy and loads nothing remote', () => {
  const html = read('src/ui/index.html');
  const policy = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1] ?? '';
  const rule = (name: string) =>
    policy
      .split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith(name + ' ')) ?? '';
  assert.equal(rule('default-src'), "default-src 'self'");
  assert.equal(rule('script-src'), "script-src 'self'");
  assert.equal(rule('object-src'), "object-src 'none'");
  assert.equal(rule('base-uri'), "base-uri 'none'");
  assert.ok(!/unsafe-eval|https?:|\*/.test(policy), policy);
  for (const file of sources('src/ui')) {
    const text = read(file);
    assert.ok(!/\bfetch\(|XMLHttpRequest|WebSocket\(/.test(text), file + ' reaches the network');
    assert.ok(!/dangerouslySetInnerHTML/.test(text), file + ' injects markup');
  }
});

test('the bridge exposes named operations only, each on the allowlist', () => {
  const preload = read('src/main/preload.ts');
  assert.ok(!/ipcRenderer\.(?:send|sendSync|postMessage)\b/.test(preload));
  assert.equal((preload.match(/ipcRenderer\.on\(/g) ?? []).length, 1, 'one fixed subscription');
  assert.match(preload, /ipcRenderer\.on\('codepull:changed'/);
  const exposed = [...preload.matchAll(/invoke\('([A-Za-z]+)'/g)].map((m) => m[1]!);
  assert.ok(exposed.length > 20);
  const main = read('src/main/index.ts');
  const list = /const actions = \[([\s\S]*?)\]/.exec(main)?.[1] ?? '';
  const allowed = new Set([...list.matchAll(/'([A-Za-z]+)'/g)].map((m) => m[1]!));
  for (const name of exposed) assert.ok(allowed.has(name), name + ' is not on the IPC allowlist');
  for (const name of allowed) assert.ok(exposed.includes(name), name + ' is handled but not exposed');
  // Each handler checks who is calling.
  assert.match(main, /senderFrame|event\.sender/);
});

test("the site view's preload gives the page nothing and runs app programs only in the app's world", () => {
  const relay = read('src/browser/page-relay.ts');
  const isolated = read('src/browser/isolated.ts');
  const constant = (name: string) =>
    new RegExp('export const ' + name + " = '?([\\w:-]+)'?;").exec(isolated)?.[1];
  // A sandboxed preload loads no file of its own: the world and channels are repeated, and must match.
  assert.equal(/^const WORLD = (\d+);$/m.exec(relay)?.[1], constant('WORLD'));
  assert.equal(constant('WORLD'), '1007');
  const code = relay.replace(/^\s*\/\/.*$/gm, '');
  assert.deepEqual(
    [...code.matchAll(/require\(|from '([^']+)'/g)].map((m) => m[1]),
    ['electron'],
    'electron only',
  );
  assert.ok(!/contextBridge|exposeIn|window\.|globalThis|document\./.test(code), 'nothing for the page');
  assert.deepEqual(
    [...code.matchAll(/ipcRenderer\.(\w+)\('([\w:-]+)'/g)].map((m) => m[1] + ' ' + m[2]),
    [
      'on ' + constant('PAGE_PROGRAM'),
      'send ' + constant('PAGE_ANSWER'),
      'send ' + constant('PAGE_ANSWER'),
    ],
  );
  // Only the app's isolated world, never the page's own.
  assert.deepEqual(
    [...code.matchAll(/(?:webFrame|ipcRenderer)\.(\w+)/g)].map((m) => m[1]),
    ['on', 'send', 'send', 'executeJavaScriptInIsolatedWorld'],
  );
  assert.match(code, /executeJavaScriptInIsolatedWorld\(WORLD, /);
  // The driver gives the preload to the site view only, and hears answers from its top document only.
  const driver = read('src/browser/driver.ts');
  assert.deepEqual(
    driver.match(/^\s*preload: .*$/gm)?.map((l) => l.trim()),
    ['preload: PAGE_RELAY,'],
  );
  assert.match(driver, /event\.senderFrame !== wc\.mainFrame/);
  // No app code runs in a site page's own world.
  for (const dir of ['src/browser', 'src/sites', 'src/extract', 'src/agent'])
    for (const file of sources(dir))
      assert.ok(!/\.executeJavaScript\(/.test(read(file)), file + ' runs code in the page’s own world');
});

test('no code is built from strings, and only the download button opens an external program', () => {
  const opens: string[] = [];
  for (const file of sources('src')) {
    const text = read(file);
    assert.ok(!/\beval\(|new Function\(/.test(text), file);
    assert.ok(!/child_process/.test(text), file);
    for (const m of text.matchAll(/openExternal\b[^\n]*/g))
      opens.push(file.split(path.sep).join('/') + ': ' + m[0]);
  }
  // One call, in the main process, with an address the screens cannot choose: the release page of a
  // version number checked by `releasePage` (test/updates.test.ts tries hostile values on it).
  assert.deepEqual(opens, ['src/main/workspace.ts: openExternal(page);']);
  const workspace = read('src/main/workspace.ts');
  const method = workspace.slice(
    workspace.indexOf('async openDownloadPage() {'),
    workspace.indexOf('async zipBundle('),
  );
  assert.match(
    method,
    /^async openDownloadPage\(\) \{\n\s+const page = releasePage\(this\.updateCheck\?\.latest\?\.version\);\n/,
  );
  assert.match(method, /\n\s+await shell\.openExternal\(page\);\n/);
});

test('rule_R5: a saved site password is typed by the main process and kept nowhere else', () => {
  // The page programs that drive the sign-in form take a field name, never a value.
  const programs = read('src/sites/upcodes/sign-in.ts');
  for (const name of ['signInState', 'focusSignInField', 'focusedField', 'submitSignIn', 'openSignIn'])
    assert.match(
      programs,
      new RegExp(
        'export function ' + name + '\\(_kit: unknown(?:, field: .username. \\| .password.)?\\)',
      ),
      name,
    );
  assert.ok(
    !/password\s*:\s*string|username\s*:\s*string/.test(programs),
    'a page program takes a credential',
  );
  // The value reaches the page only as typed input, after the driver checked where the focus is.
  const driver = read('src/browser/driver.ts');
  const typing = driver.slice(
    driver.indexOf('async typeInto('),
    driver.indexOf('currentUrl(accountId: string)'),
  );
  assert.ok(typing.includes('wc.insertText(value)'));
  assert.ok(typing.includes('focusedField'), 'typing does not check the focused field');
  assert.ok(typing.includes('allowedHosts'), 'typing does not check that the page is the site');
  assert.ok(
    !/evaluate[^;]*value|executeJavaScript/.test(typing),
    'the value is passed into a page program',
  );
  // The adapter is handed a function that types, not the credentials.
  const adapter = read('src/sites/adapter.ts');
  assert.match(adapter, /signIn\(ctx: PageCtx, type: TypeSaved\): Promise<void>/);
  // Only the fact that a password is saved is written to the database.
  const store = read('src/db/store.ts');
  const code = store.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  assert.ok(
    !/password/i.test(code.replace(/has_saved_password|setSavedPassword|hasSavedPassword/g, '')),
    'the store handles a password value',
  );
  // Saved passwords are encrypted by the operating system, with no plaintext fallback.
  const vault = read('src/main/site-passwords.ts');
  assert.ok(vault.includes('safeStorage.encryptStringAsync'));
  assert.ok(vault.includes('will not keep one'));
  const writes = vault.match(/writeFileSync\([^,]+,\s*[^,]+/g) ?? [];
  assert.ok(writes.length > 0);
  for (const write of writes)
    assert.match(write, /safeStorage\.encryptStringAsync\(/, 'a password is written unencrypted');
  // And they are among the values no request to Claude may carry.
  assert.ok(read('src/main/workspace.ts').includes('secrets: () => this.sitePasswords.values()'));
});

test('rule_R9: the screenshot fallback can only point, and app code checks every page it opens', () => {
  const marks = read('src/extract/marks.ts');
  // The page programs return numbers, kinds and link addresses: never the page's words.
  assert.ok(!/innerText|\.data\b/.test(marks), 'a mark program reads page text');
  assert.match(marks, /marks\.push\(\{ n: marks\.length \+ 1, kind: 'link', href: a\.href \}\)/);
  assert.match(marks, /marks\.push\(\{ n: marks\.length \+ 1, kind: 'block' \}\)/);
  const visual = read('src/agent/visual.ts');
  // Claude's tools are pointing tools. None takes an address, a path or text to type.
  const names = [...visual.matchAll(/name: '([a-z_]+)',\n\s+description/g)].map((m) => m[1]);
  assert.deepEqual(names.sort(), ['give_up', 'mark_end', 'mark_start', 'open_link', 'scroll']);
  assert.ok(!/(?:url|href|path|address|text)\s*:\s*\{\s*type: 'string'/.test(visual));
  assert.ok(visual.includes('deps.permitted(chosen.href)'));
  // A look is bounded by its steps and its page loads, and by the month's spending limit.
  assert.match(visual, /actions: 40/);
  assert.match(visual, /pageLoads: 4/);
  assert.ok(
    visual.includes(
      "if (spend?.reached) throw new VisualGiveUp(spendStopMessage(spend), 'spend_limit');",
    ),
  );
  // The workspace opens a pointed-to link only if app code may open that page by itself, paced.
  const ws = read('src/main/workspace.ts');
  const look = ws.slice(ws.indexOf('private async lookAtPage('), ws.indexOf('private watchSignIn('));
  assert.ok(look.includes('if (!this.adapter.permittedAutomated(url)) return false;'));
  assert.ok(look.includes('ctx.driver.open(accountId, url'), 'a load bypasses the paced driver');
  // The user can turn it off, and then nothing is looked at.
  assert.ok(look.includes('if (!settings.visualFallback) return;'));
  assert.ok(look.includes('this.spend().reached'), 'a look starts past the spending limit');
  // The section is read from the page by the same reader as a capture by hand, never from Claude.
  assert.ok(look.includes('this.adapter.captureSelection(ctx, t)'));
  assert.ok(look.includes("read.tree.meta.heuristicsUsed = ['visual_section_boundary']"));
  // Screenshots are kept in memory only.
  assert.ok(!/writeFile|createWriteStream/.test(look + visual));
});
