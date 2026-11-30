import type { WebContents } from 'electron';
import { domKit } from '../extract/page';

/** One isolated world for all app-owned page programs. Page scripts cannot see or alter it. */
export const WORLD = 1007;
/**
 * The channels of an account view's preload (src/browser/page-relay.ts), which runs a page program
 * in `WORLD` at once, even while the page is still loading what it holds. The main process sends
 * a program on the first and hears its answer on the second.
 */
export const PAGE_PROGRAM = 'codepull:page-program';
export const PAGE_ANSWER = 'codepull:page-answer';
const literal = (value: unknown) =>
  JSON.stringify(value).replace(/[\u2028\u2029]/g, (c) => (c === '\u2028' ? '\\u2028' : '\\u2029'));

/**
 * Source for one call of an app-owned function inside the page. Arguments travel as JSON data.
 * With `kit`, the function receives a fresh DOM reader as its first argument.
 */
export function pageScript(main: Function, args: unknown[] = [], kit = true): string {
  const reader = kit ? '(' + domKit.toString() + ')(), ' : '';
  // Electron can replace an error thrown in the world with a generic failure. Carry our own
  // messages across the boundary as data. `__name` is a no-op some compilers reference.
  return (
    '(() => { const __name = (f) => f; try { return { value: (' +
    main.toString() +
    ')(' +
    reader +
    '...' +
    literal(args) +
    ') }; } catch (e) { return { error: String((e && e.message) || e).slice(0, 320) }; } })()'
  );
}
/** What a page program sent back: its value, or the error it threw. */
export function unwrap<T>(result: unknown): T {
  if (!result || typeof result !== 'object') throw new Error('The page did not answer.');
  if ('error' in result) throw new Error(String(result.error));
  return (result as { value: T }).value;
}
/**
 * Run an app-owned function in the page's isolated world. Electron holds the call until the page
 * has stopped loading; the account driver uses its preload instead while a page that is already
 * read in is still loading its pictures (`ElectronViewDriver.evaluate`).
 */
export async function isolated<T>(
  contents: WebContents,
  main: Function,
  args: unknown[] = [],
  kit = true,
): Promise<T> {
  return unwrap<T>(
    await contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: pageScript(main, args, kit) }]),
  );
}
