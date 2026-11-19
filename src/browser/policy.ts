import { sectionMarker } from '../document/tree';

export const canonicalizeSection = sectionMarker;
export const HOME = 'https://up.codes/';
export const ADAPTER_VERSION = 'upcodes-selection@1.1.0';
export const AUTOMATED_ACCESS = false;
const hosts = new Set(['up.codes', 'www.up.codes']);
const forbidden =
  /(?:^|[^a-z0-9])(?:check[-_ ]?out|purchas(?:e|ing)|subscri(?:be|ption)s?|upgrade|billing|pricing|sign[-_ ]?up|register|registration|(?:free[-_ ]?)?trial|payment)(?:$|[^a-z0-9])/i;

export type BlockReason =
  | 'paywall'
  | 'challenge'
  | 'rate_limited'
  | 'session_expired'
  | 'not_found'
  | 'layout_changed'
  | 'user_action_required';
export class BlockedError extends Error {
  constructor(
    public readonly reason: BlockReason,
    message: string,
  ) {
    super(message);
    this.name = 'BlockedError';
  }
}

export function permittedNavigation(value: string): boolean {
  try {
    const url = new URL(value);
    if (
      url.protocol !== 'https:' ||
      !hosts.has(url.hostname) ||
      url.port ||
      url.username ||
      url.password
    )
      return false;
    let route = url.pathname + url.search + url.hash;
    for (let i = 0; i < 3; i++) {
      const decoded = decodeURIComponent(route);
      if (decoded === route) break;
      route = decoded;
    }
    return !forbidden.test(route);
  } catch {
    return false;
  }
}

export function parseViewerURL(value: string) {
  if (!permittedNavigation(value)) return null;
  const url = new URL(value);
  const match = /^\/viewer\/([\w-]+)\/([\w-]+)(?:\/chapter\/([\w.-]+)\/[\w%-]+)?\/?$/i.exec(
    url.pathname,
  );
  if (!match) return null;
  // Viewer identity and recorded provenance never include query parameters.
  const valueAnchor = decodeURIComponent(url.hash.slice(1));
  const anchor = /^[A-Za-z]*\d[\w.() -]{0,99}$/.test(valueAnchor) ? valueAnchor : '';
  return {
    jurisdiction: match[1]!,
    codeId: match[2]!,
    chapter: match[3],
    anchor,
    sourceUrl: url.origin + url.pathname + (anchor ? '#' + encodeURI(anchor) : ''),
  };
}

export function partitionFor(accountId: string): string {
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(accountId)) throw new Error('Invalid account identifier.');
  return 'persist:acct-' + accountId;
}

export function blockedByStatus(status: number): BlockedError | undefined {
  if (status === 429)
    return new BlockedError(
      'rate_limited',
      'UpCodes asked this account to stop. Resume only after checking the site.',
    );
  if (status === 401)
    return new BlockedError('session_expired', 'Sign back in to this UpCodes account.');
  if (status === 403 || status === 402)
    return new BlockedError(
      'paywall',
      'UpCodes denied access to this page. Check access in the account window.',
    );
  if (status === 404 || status === 410)
    return new BlockedError('not_found', 'UpCodes could not find this viewer page.');
  return undefined;
}

/** Executed only in an isolated Chromium world. No credentials or page text are returned. */
export function inspectSession() {
  function visible(el: Element) {
    return el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible';
  }
  if (
    /^\/(?:user\/)?(?:log[-_]?in|sign[-_]?in)(?:[/?#]|$)/i.test(location.pathname) ||
    Array.from(document.querySelectorAll('input[type=password]')).some(visible)
  ) {
    return { state: 'signed_out' as const, reason: 'The account window is showing a sign-in form.' };
  }
  const notices = [
    document.title,
    ...Array.from(document.querySelectorAll('[role=dialog],dialog[open], h1'))
      .filter(visible)
      .map((el) => (el as HTMLElement).innerText?.slice(0, 700) || ''),
  ];
  if (
    notices.some((t) =>
      /verify (?:that )?you are (?:a )?human|checking your browser|just a moment(?:\.\.\.|…)|security verification|complete the captcha/i.test(
        t,
      ),
    )
  ) {
    return {
      state: 'unknown' as const,
      reason: 'A security challenge is active.',
      blocked: 'challenge' as const,
    };
  }
  if (
    notices.some((t) =>
      /subscription required|upgrade (?:your plan )?to (?:view|access)|subscribe to (?:continue|view|access)|access denied/i.test(
        t,
      ),
    )
  ) {
    return {
      state: 'unknown' as const,
      reason: 'The site reports that this content requires access.',
      blocked: 'paywall' as const,
    };
  }
  const controls = Array.from(
    document.querySelectorAll<HTMLElement>('a,button,[role=button],[role=menuitem]'),
  ).filter(visible);
  const controlLabels = (el: HTMLElement) => [el.getAttribute('aria-label'), el.title, el.innerText];
  if (
    controls.some((el) =>
      controlLabels(el).some((s) => /^(?:sign out|log out|logout)$/i.test(s?.trim() || '')),
    )
  )
    return { state: 'signed_in' as const, reason: 'A visible sign-out control is present.' };
  if (
    /^\/home\/?$/.test(location.pathname) &&
    controls.some((el) => controlLabels(el).some((s) => /\bopen user menu\b/i.test(s || ''))) &&
    Array.from(document.querySelectorAll<HTMLElement>('h1,h2,h3,[role=heading]')).some(
      (el) => visible(el) && /^welcome back,\s*\S/i.test(el.innerText.trim()),
    )
  )
    return {
      state: 'signed_in' as const,
      reason: 'UpCodes shows your account menu and personal welcome.',
    };
  return {
    state: 'unknown' as const,
    reason:
      'Sign-in could not be confirmed. Open the user menu in UpCodes, leave it open, return to CodePull and check again.',
  };
}
