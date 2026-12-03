import { sectionMarker } from '../../document/tree';
import type { CaptureTarget, CatalogView, ResolvedUrl, TocChapter, ViewerIdentity } from '../adapter';
import { chapterDesignation } from '../../shared/harvest';
import { namedChapter } from '../catalog';

export const ORIGIN = 'https://up.codes';
export const HOME = ORIGIN + '/';
export const ADAPTER_VERSION = 'upcodes@2.7.3';
export const allowedHosts = ['up.codes', 'www.up.codes'] as const;
/**
 * Identity providers a user may be sent to while signing in by hand. Permitted only while the
 * account window is visible. This list is a seed: it has not been confirmed against the live
 * sign-in flow, and a provider missing from it is reported to the user rather than opened.
 */
export const loginAllowedHosts = [
  'accounts.google.com',
  'accounts.youtube.com',
  'login.microsoftonline.com',
  'login.live.com',
  'appleid.apple.com',
] as const;
/**
 * Purchase, trial and sign-up routes. Never loaded and never posted to, in any mode. Plurals and
 * verb forms are listed so that `/payments` is caught as surely as `/payment`.
 */
export const forbidden =
  /(?:^|[^a-z0-9])(?:check[-_ ]?outs?|purchas(?:e|es|ed|ing)|subscri(?:be|bes|bed|bing|ption|ptions)|upgrad(?:e|es|ed|ing)|billing|pricing|prices?|plans?|sign[-_ ]?ups?|register|registration|(?:free[-_ ]?)?trials?|payments?|pay|buy|cart|orders?|account[-_ ]?creation(?:[-_ ]?confirmation)?|get[-_ ]?copilot)(?:$|[^a-z0-9])/i;
/** A code, or one chapter of it. The words in these paths are code titles, not site routes. */
const viewerPath = /^\/viewer\/[\w-]+\/[\w-]+(?:\/chapter\/[\w.-]+\/[\w%-]+)?\/?$/i;
/** A jurisdiction's list of codes. */
const indexPath = /^\/codes\/[\w-]+\/?$/i;

/**
 * Undo percent-escapes one at a time, up to three layers deep. A malformed escape elsewhere in
 * the address must not hide a word that is spelled with escapes.
 */
function decoded(route: string) {
  for (let i = 0; i < 3; i++) {
    const next = route.replace(/%([0-9a-f]{2})/gi, (_all, hex: string) =>
      String.fromCharCode(parseInt(hex, 16)),
    );
    if (next === route) break;
    route = next;
  }
  return route;
}
const onSite = (url: URL) =>
  url.protocol === 'https:' &&
  !url.port &&
  !url.username &&
  !url.password &&
  (allowedHosts as readonly string[]).includes(url.hostname);

export function permittedNavigation(value: string, interactive = false): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.port || url.username || url.password) return false;
    if ((allowedHosts as readonly string[]).includes(url.hostname))
      return (
        viewerPath.test(url.pathname) || !forbidden.test(decoded(url.pathname + url.search + url.hash))
      );
    // A sign-in provider's query string carries the site's own return address. Judge its path only.
    if (interactive && (loginAllowedHosts as readonly string[]).includes(url.hostname))
      return !forbidden.test(decoded(url.pathname));
    return false;
  } catch {
    return false;
  }
}
/**
 * The only pages app code loads by itself: a code, one of its chapters, or a jurisdiction's list
 * of codes, with no query string. Nothing a tool argument or a page can say widens this.
 */
export function permittedAutomated(value: string): boolean {
  try {
    const url = new URL(value);
    return onSite(url) && !url.search && (viewerPath.test(url.pathname) || indexPath.test(url.pathname));
  } catch {
    return false;
  }
}
/**
 * Where a sign-in with the saved password may start: the site's home page or its own sign-in page,
 * with no query string. Third-party sign-in providers are never automated.
 */
export function permittedSignIn(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      onSite(url) &&
      !url.search &&
      /^\/(?:(?:user\/)?(?:log[-_]?in|sign[-_]?in)\/?)?$/i.test(url.pathname)
    );
  } catch {
    return false;
  }
}
/** Why the site sent an automated load somewhere it may not go. */
export function refusedDestination(
  value: string,
): 'paywall' | 'session_expired' | 'user_action_required' {
  try {
    const url = new URL(value);
    if ((loginAllowedHosts as readonly string[]).includes(url.hostname)) return 'session_expired';
    if (onSite(url) && forbidden.test(decoded(url.pathname + url.search + url.hash))) return 'paywall';
  } catch {
    // Not an address at all.
  }
  return 'user_action_required';
}

export function parseViewerURL(value: string): ViewerIdentity | null {
  if (!permittedNavigation(value)) return null;
  const url = new URL(value);
  const match = /^\/viewer\/([\w-]+)\/([\w-]+)(?:\/chapter\/([\w.-]+)\/([\w%-]+))?\/?$/i.exec(
    url.pathname,
  );
  if (!match) return null;
  // Viewer identity and recorded provenance never include query parameters.
  let valueAnchor = '';
  try {
    valueAnchor = decodeURIComponent(url.hash.slice(1));
  } catch {}
  // A state code's word may be joined to its number by "_": `SPS_381.01`.
  const anchor = /^[A-Za-z]*_?\d[\w.() -]{0,99}$/.test(valueAnchor) ? valueAnchor : '';
  const chapterUrl = ORIGIN + url.pathname.replace(/\/$/, '');
  return {
    jurisdiction: match[1]!.toLowerCase(),
    codeId: match[2]!.toLowerCase(),
    chapter: match[3],
    chapterSlug: match[4],
    anchor,
    sourceUrl: chapterUrl + (anchor ? '#' + encodeURI(anchor) : ''),
    chapterUrl,
  };
}
export const isViewer = (url: string) => !!parseViewerURL(url);

/** Short names as they appear in page addresses. Anything else never becomes part of an address. */
export const isSlug = (value: string) => /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/i.test(value);
/**
 * A place's name as the site's addresses write it: lower case, its words joined by "_"
 * ("North Carolina" → `north_carolina`). A single hyphen is kept, as in a place named with one.
 */
export const placeSlug = (name: string) =>
  name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, (run) => (run === '-' ? '-' : '_'))
    .replace(/^[-_]+|[-_]+$/g, '');
function part(value: string, what: string, pattern?: RegExp): string {
  if (!(pattern ? pattern.test(value) : isSlug(value)))
    throw new Error('“' + String(value).slice(0, 60) + '” is not a ' + what + ' as the site writes it.');
  return value;
}
export const codeRootUrl = (jurisdiction: string, codeId: string) =>
  `${ORIGIN}/viewer/${part(jurisdiction, 'jurisdiction')}/${part(codeId, 'code')}`;
export const codesIndexUrl = (jurisdiction: string) =>
  `${ORIGIN}/codes/${part(jurisdiction, 'jurisdiction')}`;
export const chapterUrl = (jurisdiction: string, codeId: string, chapter: TocChapter) =>
  `${codeRootUrl(jurisdiction, codeId)}/chapter/${part(chapter.n, 'chapter number', /^[\w.-]+$/)}/${part(chapter.slug, 'chapter name', /^[\w%-]+$/)}`;

/** `695.4(B)(2)` → base `695.4`, path `['(B)', '(2)']`. */
export function splitSection(section: string): { base: string; path: string[] } {
  const canonical = sectionMarker(section);
  const at = canonical.indexOf('(');
  if (at < 0) return { base: canonical, path: [] };
  return { base: canonical.slice(0, at), path: canonical.slice(at).match(/\([^)]*\)/g) ?? [] };
}
/** The fragment the viewer uses for a section. Subsections were observed as `695.4_(B)`. */
export function anchorFor(target: Pick<CaptureTarget, 'section' | 'scope'>): string {
  const kind = target.scope?.kind ?? 'section';
  if (kind === 'article' || kind === 'chapter') return '';
  const { base, path } = splitSection(target.section);
  // The site writes a space as "_": the chapter "SPS 381" is `#SPS_381_`, so the section
  // "SPS 381.01" is taken to be `#SPS_381.01` (not seen on the live site).
  const printed = base.replace(/^([A-Z]{3,4})(?=\d)/, '$1_');
  return path.length ? printed + '_' + path.join('') : printed;
}
/**
 * Where a section number usually sits. NEC articles and I-code sections number by hundreds
 * (695 → chapter 6, 1207 → chapter 12); standards number by chapter (9.3.2 → chapter 9).
 * This is a starting point only: the page is confirmed by finding the heading on it.
 */
export function conventionChapter(target: Pick<CaptureTarget, 'section' | 'scope'>): string | undefined {
  const kind = target.scope?.kind ?? 'section';
  const { base } = splitSection(target.section);
  if (kind === 'chapter') return base;
  // A state code numbered with a word in front keeps its whole chapter number: SPS382.30 is in
  // the chapter the contents print as "Chapter SPS 382".
  const worded = /^([A-Za-z]{3,4})(\d+)(?=[.-]|$)/.exec(base);
  if (worded) return worded[1]!.toUpperCase() + worded[2];
  const lead = /^[A-Za-z]{0,2}(\d+)/.exec(base)?.[1];
  if (!lead) return;
  const n = Number(lead);
  if (n >= 100) return String(Math.floor(n / 100));
  return /[.-]/.test(base) ? String(n) : undefined;
}
/** The same printed marker: "SPS 381.01" is the section "SPS381.01". */
const sameMarker = (a: string, b: string) =>
  sectionMarker(a.replace(/\*$/, '')).toUpperCase() ===
  sectionMarker(b.replace(/\*$/, '')).toUpperCase();

/** Pure. Candidate chapter pages for a target from what is already known; never loads a page. */
export function resolveUrl(target: CaptureTarget, known: CatalogView): ResolvedUrl[] {
  const kind = target.scope?.kind ?? 'section';
  const { base } = splitSection(target.section);
  const anchor = anchorFor(target);
  const out: ResolvedUrl[] = [];
  const add = (chapter: TocChapter, confidence: ResolvedUrl['confidence']) => {
    const page = chapterUrl(target.jurisdiction, target.codeId, chapter);
    if (!out.some((o) => o.chapterUrl === page))
      out.push({ url: page + (anchor ? '#' + encodeURI(anchor) : ''), chapterUrl: page, confidence });
  };
  // A whole chapter or appendix is the one the contents name so: by its address, its printed
  // designation, or a section in it.
  if (kind === 'chapter') {
    const named = namedChapter(base, known);
    if (named) add(named.chapter, 'catalog');
    return out;
  }
  for (const outline of known.outlines) {
    const seen =
      kind === 'article'
        ? outline.sections.some(
            (s) =>
              s.kind === 'keyword' &&
              /^(?:Article|Section)\s/i.test(s.marker) &&
              sameMarker(s.marker.replace(/^\w+\s+/, ''), base),
          )
        : outline.sections.some((s) => s.kind === 'section' && sameMarker(s.marker, base));
    if (seen) add(outline.chapter, 'catalog');
  }
  const guess = conventionChapter(target);
  // By its address first, then by the designation the contents print ("SPS_382_" is SPS382).
  const chapter =
    guess &&
    (known.chapters.find((c) => !c.unlinked && c.n.toLowerCase() === guess.toLowerCase()) ??
      known.chapters.find(
        (c) => !c.unlinked && chapterDesignation(c.title, c.n) === guess.toUpperCase(),
      ));
  if (chapter) add(chapter, 'guess');
  return out.slice(0, 3);
}
/** A candidate from an address the user supplied for this request. */
export function fromSourceUrl(target: CaptureTarget, sourceUrl: string): ResolvedUrl | undefined {
  const id = parseViewerURL(sourceUrl);
  if (!id || !id.chapter || id.jurisdiction !== target.jurisdiction || id.codeId !== target.codeId)
    return;
  const anchor = anchorFor(target) || id.anchor;
  return {
    url: id.chapterUrl + (anchor ? '#' + encodeURI(anchor) : ''),
    chapterUrl: id.chapterUrl,
    confidence: 'exact_pattern',
  };
}
