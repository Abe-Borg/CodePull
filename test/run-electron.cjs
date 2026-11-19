// Runs Electron checks one after another, each with a time limit, and stops at the first failure.
//   node test/run-electron.cjs smoke test/browser.electron.cjs
// `smoke` starts the packaged entry point with --smoke. Anything else is a test script.
const { spawn } = require('node:child_process');
const path = require('node:path');

const electron = require('electron');
const root = path.resolve(__dirname, '..');
const targets = process.argv.slice(2);
const limitMs = Number(process.env.CODEPULL_TEST_TIMEOUT_MS) || 8 * 60_000;
// Chromium refuses to start as root with its sandbox on, which is how containers usually run.
const flags =
  process.platform === 'linux' && process.getuid && process.getuid() === 0 ? ['--no-sandbox'] : [];
// Chromium's own start-up chatter, which says nothing about the checks.
const noise =
  /dbus|\bGPU\b|gpu_|Gtk-|libva|vaapi|NODE_OPTION|DevTools listening|viz_main|command_buffer|ozone|Fontconfig/i;

function run(target) {
  const args =
    target === 'smoke'
      ? ['.', '--smoke', ...flags]
      : [path.join('test', 'electron-entry.cjs'), target, ...flags];
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(electron, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    let pending = '';
    const print = (chunk) => {
      pending += chunk;
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() ?? '';
      for (const line of lines) if (line.trim() && !noise.test(line)) console.log(line);
    };
    child.stdout.setEncoding('utf8').on('data', print);
    child.stderr.setEncoding('utf8').on('data', print);
    const timer = setTimeout(() => {
      console.error(`${target}: no result after ${Math.round(limitMs / 1000)} s. Stopping it.`);
      child.kill('SIGKILL');
    }, limitMs);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (pending.trim() && !noise.test(pending)) console.log(pending);
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      const ok = code === 0;
      console.log(
        `${ok ? 'ok' : 'FAILED'}  ${target}  (${seconds} s${ok ? '' : `, exit ${code ?? signal}`})`,
      );
      resolve(ok);
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      console.error(`${target}: ${error.message}`);
      resolve(false);
    });
  });
}

(async () => {
  if (!targets.length) {
    console.error('Name at least one check: smoke, or a test script.');
    process.exit(2);
  }
  for (const target of targets) if (!(await run(target))) process.exit(1);
})();
