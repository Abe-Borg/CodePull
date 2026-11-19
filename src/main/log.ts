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
