// The preload of an account's site view. It runs in Electron's own isolated world for preloads,
// which the site's scripts cannot reach, and gives the page nothing: no bridge, no globals.
//
// It does one thing. The main process sends it a page program, already wrapped by `pageScript`
// (src/browser/isolated.ts); it runs that program in the app's own isolated world, the world every
// other page program runs in, at once, and sends the answer back. Electron's
// `webContents.executeJavaScriptInIsolatedWorld` holds a program until the page has stopped
// loading, so a page whose pictures were slow to arrive could not be read until all of them had.
//
// A sandboxed preload cannot load other files. The world and the two channel names are written
// here again; test/security.test.ts checks they match src/browser/isolated.ts.
import { ipcRenderer, webFrame } from 'electron';

const WORLD = 1007;
ipcRenderer.on('codepull:page-program', (_event, id: unknown, code: unknown) => {
  if (typeof id !== 'number' || typeof code !== 'string') return;
  const answer = (value: unknown) => {
    try {
      ipcRenderer.send('codepull:page-answer', id, value);
    } catch {
      // An answer that cannot be sent is no answer: the main process reports that.
      ipcRenderer.send('codepull:page-answer', id, undefined);
    }
  };
  webFrame.executeJavaScriptInIsolatedWorld(WORLD, [{ code }]).then(answer, () => answer(undefined));
});
