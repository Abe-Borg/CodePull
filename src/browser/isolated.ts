import type { WebContents } from 'electron';
import { domKit } from '../extract/page';

/** One isolated world for all app-owned page programs. Page scripts cannot see or alter it. */
const WORLD = 1007;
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
export async function isolated<T>(
  contents: WebContents,
  main: Function,
  args: unknown[] = [],
  kit = true,
): Promise<T> {
  const result = (await contents.executeJavaScriptInIsolatedWorld(WORLD, [
    { code: pageScript(main, args, kit) },
  ])) as { value: T } | { error: string };
  if (!result || typeof result !== 'object') throw new Error('The page did not answer.');
  if ('error' in result) throw new Error(result.error);
  return result.value;
}
