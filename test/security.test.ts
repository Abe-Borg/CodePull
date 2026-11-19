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

test('no code is built from strings, and nothing opens an external program', () => {
  for (const file of sources('src')) {
    const text = read(file);
    assert.ok(!/\beval\(|new Function\(/.test(text), file);
    assert.ok(!/shell\.openExternal\(/.test(text), file);
    assert.ok(!/child_process/.test(text), file);
  }
});
