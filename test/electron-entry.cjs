// Entry point for Electron test scripts. A script that cannot load, or throws outside a promise,
// must end the process with the error. Without this Electron shows a dialog and waits forever.
const path = require('node:path');

process.on('uncaughtException', (error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
const script = process.argv.slice(2).find((arg) => !arg.startsWith('-'));
if (!script) {
  console.error('Usage: electron test/electron-entry.cjs <script.cjs>');
  process.exit(2);
}
require(path.resolve(script));
