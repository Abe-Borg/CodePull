import { sectionMarker } from '../../document/tree';
import type { CaptureTarget, CatalogView, ResolvedUrl, TocChapter, ViewerIdentity } from '../adapter';

export const ORIGIN = 'https://up.codes';
export const HOME = ORIGIN + '/';
export const ADAPTER_VERSION = 'upcodes@2.0.0';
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
/** Purchase, trial and sign-up routes. Never loaded and never posted to, in any mode. */
export const forbidden =
  /(?:^|[^a-z0-9])(?:check[-_ ]?out|purchas(?:e|ing)|subscri(?:be|ption)s?|upgrade|billing|pricing|sign[-_ ]?up|register|registration|(?:free[-_ ]?)?trial|payment)(?:$|[^a-z0-9])/i;

function decoded(route: string) {
  for (let i = 0; i < 3; i++) {
    let next: string;
    try {
      next = decodeURIComponent(route);
    } catch {
      return route;
    }
    if (next === route) break;
    route = next;
  }
  return route;
}
export function permittedNavigation(value: string, interactive = false): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.port || url.username || url.password) return false;
    if ((allowedHosts as readonly string[]).includes(url.hostname))
      return !forbidden.test(decoded(url.pathname + url.search + url.hash));
    // A sign-in provider's query string carries the site's own return address. Judge its path only.
    if (interactive && (loginAllowedHosts as readonly string[]).includes(url.hostname))
      return !forbidden.test(decoded(url.pathname));
    return false;
  } catch {
    return false;
  }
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
  const anchor = /^[A-Za-z]*\d[\w.() -]{0,99}$/.test(valueAnchor) ? valueAnchor : '';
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
export const codeRootUrl = (jurisdiction: string, codeId: string) =>
  `${ORIGIN}/viewer/${jurisdiction}/${codeId}`;
export const codesIndexUrl = (jurisdiction: string) => `${ORIGIN}/codes/${jurisdiction}`;
export const chapterUrl = (jurisdiction: string, codeId: string, chapter: TocChapter) =>
  `${codeRootUrl(jurisdiction, codeId)}/chapter/${chapter.n}/${chapter.slug}`;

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
  return path.length ? base + '_' + path.join('') : base;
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
  const lead = /^[A-Za-z]{0,2}(\d+)/.exec(base)?.[1];
  if (!lead) return;
  const n = Number(lead);
  if (n >= 100) return String(Math.floor(n / 100));
  return /[.-]/.test(base) ? String(n) : undefined;
}
const sameMarker = (a: string, b: string) =>
  a.replace(/\*$/, '').toUpperCase() === b.replace(/\*$/, '').toUpperCase();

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
  for (const outline of known.outlines) {
    const seen =
      kind === 'chapter'
        ? sameMarker(outline.chapter.n, base)
        : kind === 'article'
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
  const chapter = guess && known.chapters.find((c) => c.n.toLowerCase() === guess.toLowerCase());
  if (chapter) add(chapter, kind === 'chapter' ? 'catalog' : 'guess');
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
