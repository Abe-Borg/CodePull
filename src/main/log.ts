import type { Store } from '../db/store';

const secretKey =
  /^(?:api[_-]?key|password|passwd|secret|cookie|set-cookie|authorization|token|session|html|body|text|raw)$/i;
const credentials =
  /(?:sk-(?:ant-|proj-)?[a-zA-Z0-9_-]{16,}|(?:authorization|cookie|set-cookie|api[_ -]?key|password|session[_-]?(?:id|token))\s*[:=]\s*\S+|bearer\s+[a-zA-Z0-9_.-]{12,}|eyJ[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{6,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/gi;

/** Remove credentials and query strings from a string, and cap its length. */
export function scrubText(value: string, max = 300): string {
  return value
    .replace(credentials, '[redacted]')
    .replace(/(https?:\/\/[^\s?#"']+)\?[^\s"']*/g, '$1')
    .slice(0, max);
}
/**
 * Make a value safe to store in the log: secret-named fields are dropped, strings are scrubbed
 * and capped (headings fit; section text does not), and nesting is bounded.
 */
export function redact(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined || typeof value === 'number' || typeof value === 'boolean')
    return value;
  if (typeof value === 'string') return scrubText(value, 120);
  if (depth > 4) return '[…]';
  if (Array.isArray(value)) return value.slice(0, 40).map((v) => redact(v, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value as Record<string, unknown>).slice(0, 40))
      out[key] = secretKey.test(key) ? '[redacted]' : redact(v, depth + 1);
    return out;
  }
  return String(value).slice(0, 60);
}
/**
 * An address as the log keeps it: host and path, never a query or a fragment. That is all that
 * tells one code page from another, and nothing about who asked for it.
 */
export function loggedAddress(value: string): string {
  try {
    const u = new URL(value);
    return (u.hostname + u.pathname).slice(0, 160);
  } catch {
    return '';
  }
}
/**
 * Where an error was thrown, as frames like `Scheduler.work dist/queue/scheduler.js:412:19`: the
 * function, and the file from the app's own folders on. The folder the app is installed in, which
 * holds the user's name on Windows, is left out, and so is everything but the location.
 */
export function framesOf(stack: unknown, max = 8): string[] | undefined {
  if (typeof stack !== 'string' || !stack) return undefined;
  const frames: string[] = [];
  for (const raw of stack.split('\n')) {
    const line = raw.trim();
    if (!line.startsWith('at ')) continue;
    const body = line.slice(3);
    const open = body.lastIndexOf(' (');
    const fn = open > 0 ? body.slice(0, open) : '';
    const where = (open > 0 ? body.slice(open + 2, -1) : body).replace(/\\/g, '/');
    const at = /^(.*?):(\d+):(\d+)$/.exec(where);
    if (!at) continue;
    const file = at[1]!.replace(/^file:\/\/\/?/, '');
    const cut = file.search(/(?:^|\/)(?:dist|src|test|node_modules)\//);
    const named = cut >= 0 ? file.slice(cut).replace(/^\//, '') : (file.split('/').pop() ?? '');
    const place = (/^[\w@./-]{1,120}$/.test(named) ? named : '?') + ':' + at[2] + ':' + at[3];
    frames.push(/^[\w$.<>[\] ]{1,60}$/.test(fn) ? fn + ' ' + place : place);
    if (frames.length >= max) break;
  }
  return frames.length ? frames : undefined;
}
/**
 * An error message as the log keeps it. The app's own messages name what failed, never code text,
 * but a message the JavaScript engine writes can quote what it was given: a JSON parse error
 * repeats the start of the text it could not read. Quoted text is left out, credentials and
 * queries too.
 */
export function quietMessage(message: string, max = 200): string {
  return scrubText(
    message
      .replace(/"[^"\n]{0,400}"(?:\.\.\.)?/g, '"…"')
      .replace(/(Unexpected token) '[^'\n]{1,4}'/g, '$1'),
    max,
  );
}
/**
 * What the log keeps of an error: its kind, its message without credentials, queries or quoted
 * text, and where it was thrown.
 */
export function errorFacts(error: unknown): { kind: string; message: string; at?: string[] } {
  if (!(error instanceof Error)) return { kind: typeof error, message: quietMessage(String(error)) };
  const at = framesOf(error.stack);
  return {
    kind: /^\w{1,40}$/.test(error.name) ? error.name : 'Error',
    message: quietMessage(error.message),
    ...(at && { at }),
  };
}
/** The names in React's component stack, innermost first: which components were drawing. */
export function componentNames(stack: unknown, max = 12): string[] | undefined {
  if (typeof stack !== 'string') return undefined;
  const names: string[] = [];
  for (const match of stack.matchAll(/^\s*(?:at\s+)?([A-Za-z_$][\w$.]{0,60})/gm)) {
    if (names.length >= max) break;
    names.push(match[1]!);
  }
  return names.length ? names : undefined;
}
export interface LogRefs {
  jobId?: string;
  pullId?: string;
  accountId?: string;
  runId?: string;
}
export type AppLog = (
  component: string,
  event: string,
  data?: Record<string, unknown>,
  refs?: LogRefs,
  level?: 'info' | 'warn' | 'error',
) => void;

/** A local, redacted event log in the database. Nothing is sent anywhere. */
export function createLog(store: Store): AppLog {
  let written = 0;
  return (component, event, data, refs = {}, level = 'info') => {
    try {
      store.log({
        level,
        component: scrubText(component, 40),
        event: scrubText(event, 80),
        ...refs,
        data: data ? JSON.stringify(redact(data)) : undefined,
      });
      if (++written % 500 === 0) store.trimLogs();
    } catch {
      // Logging must never break the work it describes.
    }
  };
}
