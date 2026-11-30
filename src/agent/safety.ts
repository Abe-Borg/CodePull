import type { AgentRun } from '../shared/bridge';

/**
 * Secrets never reach Claude or a log (R8). Every request body is scanned before it leaves, and
 * every error or log string is scrubbed with the same patterns.
 */
const patterns: readonly RegExp[] = [
  // Anthropic and similarly shaped provider keys. A key is not part of a longer word such as
  // "risk-assessment", and it always carries digits.
  /(?<![A-Za-z0-9])sk-(?:ant-|proj-)?(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{16,}/,
  // HTTP credential headers: a cookie pair, or an authorization scheme with its value.
  /\b(?:set-)?cookie\s*:\s*[^\s;=]{1,128}=[^\s;]+/i,
  /\bauthorization\s*:\s*(?:bearer|basic|digest|token|negotiate)\s+\S+/i,
  // A bearer token carries digits. Prose such as "the bearer acknowledges" does not.
  /\bbearer\s+(?=[A-Za-z0-9_.~+/=-]*\d)[A-Za-z0-9_.~+/=-]{16,}/i,
  // JSON Web Tokens.
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  // A labelled credential, as people paste them into notes.
  /\b(?:password|passwd|api[_ -]?key|secret[_ -]?key|access[_ -]?token|session[_-]?(?:id|token))\s*[:=]\s*\S{4,}/i,
];
const urlWithQuery = /https?:\/\/[^\s"'<>]+\?[^\s"'<>]+/g;

export class SecretScanError extends Error {
  readonly code = 'secret_scan_blocked';
  constructor() {
    super('Remove the credential from the request before sending it to Claude.');
    this.name = 'SecretScanError';
  }
}

/** Registered values shorter than this would match ordinary words. */
const minimumSecretLength = 4;
function registered(secrets: readonly string[]): string[] {
  return secrets.filter((s) => typeof s === 'string' && s.trim().length >= minimumSecretLength);
}

/**
 * The provider's own sealed reasoning is opaque base64 that we must echo unchanged. It cannot
 * carry anything the user typed, so it is left out of the scan.
 */
function serialize(value: unknown): string {
  return (
    JSON.stringify(value, function (this: unknown, key: string, item: unknown) {
      const owner = this as { type?: unknown } | null;
      if (key === 'signature' && owner?.type === 'thinking') return '';
      if (key === 'data' && owner?.type === 'redacted_thinking') return '';
      if (key === 'encrypted_content') return '';
      return item;
    }) ?? ''
  );
}

export function containsSecret(text: string, secrets: readonly string[] = []): boolean {
  return patterns.some((p) => p.test(text)) || registered(secrets).some((s) => text.includes(s));
}

/** Throws before a request leaves when its body carries a credential or a registered secret. */
export function scanOutbound(value: unknown, secrets: readonly string[] = []): void {
  const body = typeof value === 'string' ? value : serialize(value);
  if (containsSecret(body, secrets)) throw new SecretScanError();
  // A registered value can also sit inside a JSON string with escaped characters.
  for (const secret of registered(secrets))
    if (body.includes(JSON.stringify(secret).slice(1, -1))) throw new SecretScanError();
}

/** Remove credentials and query strings from text that is shown, stored or logged. */
export function scrub(text: string, secrets: readonly string[] = []): string {
  let result = text;
  for (const secret of registered(secrets)) result = result.split(secret).join('[redacted]');
  for (const pattern of patterns)
    result = result.replace(new RegExp(pattern.source, pattern.flags + 'g'), '[redacted]');
  return result.replace(urlWithQuery, '[site URL]');
}

/** Whether any string inside a JSON-like value, at any depth, carries a credential. */
export function holdsSecret(value: unknown, secrets: readonly string[] = []): boolean {
  if (typeof value === 'string') return containsSecret(value, secrets);
  if (Array.isArray(value)) return value.some((item) => holdsSecret(item, secrets));
  if (value && typeof value === 'object')
    return Object.values(value).some((item) => holdsSecret(item, secrets));
  return false;
}
/** `scrub` applied to every string inside a JSON-like value, at any depth. Names stay as they are. */
export function scrubDeep<T>(value: T, secrets: readonly string[] = []): T {
  if (typeof value === 'string') return scrub(value, secrets) as T;
  if (Array.isArray(value)) return value.map((item) => scrubDeep(item, secrets)) as T;
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, scrubDeep(item, secrets)]),
    ) as T;
  return value;
}

// C0 and C1 controls, zero-width characters, bidirectional overrides and isolates, and the BOM.
const invisible =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;

/** Website text is data. Strip what could hide or reorder it, flatten it to one line and bound it. */
export function sanitizeUntrusted(value: string, max: number): string {
  const flat = value.replace(invisible, '').replace(/\s+/g, ' ').trim();
  const characters = Array.from(flat);
  return characters.length <= max
    ? flat
    : characters
        .slice(0, Math.max(0, max - 1))
        .join('')
        .trimEnd() + '…';
}

const untrustedLimits: Record<string, number> = {
  untrusted_title: 100,
  untrusted_header_line: 200,
  untrusted_adoption_banner: 200,
  untrusted_chapter_label: 140,
  untrusted_article_label: 140,
  untrusted_context: 200,
  untrusted_excerpt: 800,
};
/** Apply `sanitizeUntrusted` to every `untrusted_*` string, at any depth, in place of the original. */
export function sanitizeUntrustedFields<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => sanitizeUntrustedFields(item)) as T;
  if (!value || typeof value !== 'object') return value;
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (!key.startsWith('untrusted_')) result[key] = sanitizeUntrustedFields(item);
    else if (typeof item === 'string')
      result[key] = sanitizeUntrusted(item, untrustedLimits[key] ?? 200);
    else if (Array.isArray(item))
      result[key] = item
        .filter((entry): entry is string => typeof entry === 'string')
        .map((entry) => sanitizeUntrusted(entry, untrustedLimits[key] ?? 200));
    // Any other shape under an untrusted name is dropped rather than passed through unbounded.
  }
  return result as T;
}

export type RunKind = AgentRun['kind'];
export type ToolName =
  | 'list_accounts'
  | 'search_library'
  | 'list_site_codes'
  | 'resolve_code'
  | 'open_page'
  | 'site_search'
  | 'get_section'
  | 'verify'
  | 'render_document'
  | 'save_pull'
  | 'ask_user'
  | 'record_project_facts'
  | 'plan_pulls'
  | 'enqueue'
  | 'list_xrefs'
  | 'read_excerpt';

/**
 * What each kind of run may call. A plan run drafts and never extracts or saves. Unattended runs
 * cannot stop to ask the user.
 */
const allow: Record<RunKind, readonly ToolName[]> = {
  request: [
    'list_accounts',
    'search_library',
    'list_site_codes',
    'resolve_code',
    'open_page',
    'site_search',
    'get_section',
    'verify',
    'render_document',
    'save_pull',
    'ask_user',
    'enqueue',
    'list_xrefs',
    'read_excerpt',
  ],
  project_plan: [
    'list_accounts',
    'search_library',
    'list_site_codes',
    'resolve_code',
    'open_page',
    'site_search',
    'ask_user',
    'record_project_facts',
    'plan_pulls',
    'enqueue',
    'list_xrefs',
    'read_excerpt',
  ],
  xref_expand: [
    'list_accounts',
    'search_library',
    'resolve_code',
    'enqueue',
    'list_xrefs',
    'read_excerpt',
  ],
  fallback_nav: [
    'list_accounts',
    'search_library',
    'list_site_codes',
    'resolve_code',
    'open_page',
    'site_search',
    'get_section',
    'verify',
    'save_pull',
  ],
};
export function allowedTools(kind: RunKind): readonly ToolName[] {
  return allow[kind];
}
export function toolAllowed(kind: RunKind, name: string): name is ToolName {
  return (allow[kind] as readonly string[]).includes(name);
}
