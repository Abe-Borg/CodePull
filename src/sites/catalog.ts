import type { OutlineEntry } from '../extract/page';
import { chapterDesignation } from '../shared/harvest';
import { canonicalSection } from '../shared/section';
import type { ChapterOutline, CatalogView, CodeInfo, SearchHit, TocChapter } from './adapter';

/** Row access for the `catalog` table. Values are identifiers and short titles, never section text. */
export interface CatalogStore {
  catalogGet(
    siteId: string,
    kind: string,
    key: string,
  ): { value: unknown; fetchedAt: string } | undefined;
  catalogSet(siteId: string, kind: string, key: string, value: unknown): void;
  catalogList(
    siteId: string,
    kind: string,
    prefix?: string,
  ): { key: string; value: unknown; fetchedAt: string }[];
}
export interface CodeFacts {
  /** Chapters with a page. Only these are ever turned into an address. */
  chapters: TocChapter[];
  /**
   * Everything the contents page lists, in its order, including entries with no page link. Read
   * for a whole code; absent when the contents were read before CodePull kept it.
   */
  listing?: TocChapter[];
  /** Whether the site's own contents page has been read, as opposed to chapters learned in passing. */
  complete: boolean;
  title?: string;
  /** The adoption banner last read from a page of this code. Only ever a hint: pulls re-read it. */
  adoption?: { status: 'with_amendments' | 'without_amendments' | 'unknown'; raw?: string; at: string };
}
const WEEK = 7 * 24 * 3_600_000;
const words = (s: string) =>
  s
    .toLowerCase()
    .split(/[^a-z0-9.()]+/)
    .filter((w) => w.length > 1);

/**
 * The chapter or appendix of a code that a whole-chapter request names, among what is known of the
 * code's contents, and the designation to pull it under: the one the request gave, or the one the
 * contents print for it ("1", "11B", "A").
 *
 * A request names it by its address ("8b") or by its printed designation ("A" for an appendix
 * whose address is `appendix-a`). It may also name it by a section in it, as a plan does that asks
 * for chapter "101" meaning Chapter 1, or "A101" meaning Appendix A. Then it is the chapter whose
 * page was seen to print that section, otherwise the one the section's number points to (by
 * hundreds: 101 → 1, 1207 → 12, C401 → C4; with a letter, A101 → A; a decimal: 9.3 → 9). Only a
 * chapter the contents list with a page is ever named: undefined when there is none, or the
 * contents are not known.
 */
export function namedChapter(
  section: string,
  known: CatalogView,
): { chapter: TocChapter; designation: string; bySection: boolean } | undefined {
  const wanted = canonicalSection(section).replace(/\*$/, '').toUpperCase();
  if (!wanted) return;
  const pages: TocChapter[] = [];
  for (const c of [...known.chapters, ...known.outlines.map((o) => o.chapter)])
    if (!c.unlinked && !pages.some((p) => p.n.toLowerCase() === c.n.toLowerCase())) pages.push(c);
  const printed = (c: TocChapter) => chapterDesignation(c.title, c.n);
  // By its address first: a continuation page ("8b") may print the same "Chapter 8" as the page
  // before it, and must not stand in for it.
  const named = (d: string) =>
    pages.find((c) => c.n.toUpperCase() === d) ?? pages.find((c) => printed(c) === d);
  const direct = named(wanted);
  if (direct) return { chapter: direct, designation: wanted, bySection: false };
  const number = /^([A-Z]{0,4})(\d+)(?=$|[.-]\d)/.exec(wanted);
  if (!number) return;
  // A chapter whose page was seen to print this section heading. A printed "SPS 382.30" is the
  // section "SPS382.30".
  for (const outline of known.outlines) {
    const designation = printed(outline.chapter);
    if (
      designation &&
      !outline.chapter.unlinked &&
      outline.sections.some(
        (s) =>
          s.kind === 'section' && canonicalSection(s.marker.replace(/\*$/, '')).toUpperCase() === wanted,
      )
    )
      return { chapter: outline.chapter, designation, bySection: true };
  }
  const [, prefix = '', digits = ''] = number;
  const n = Number(digits);
  const chapterOf = n >= 100 ? String(Math.floor(n / 100)) : wanted !== prefix + digits ? String(n) : '';
  // A letter stays: A101 is never Chapter 1, even where the contents have no Appendix A. A state
  // code numbered with a word in front keeps its whole chapter number: SPS382.30 is in SPS382.
  const guesses = [prefix.length > 1 ? prefix + digits : '', chapterOf && prefix + chapterOf, prefix];
  for (const guess of guesses.filter(Boolean)) {
    const chapter = named(guess);
    if (chapter) return { chapter, designation: guess, bySection: true };
  }
  return;
}

/**
 * What the app has learned about a site: its code lists, chapter addresses, and the section
 * markers printed on each chapter it has loaded. Index pages are re-read after seven days.
 */
export class Catalog {
  constructor(
    private store: CatalogStore,
    private now: () => number = Date.now,
  ) {}
  private stale(fetchedAt: string) {
    return this.now() - Date.parse(fetchedAt) > WEEK;
  }
  codes(siteId: string, jurisdiction: string) {
    const row = this.store.catalogGet(siteId, 'codes', jurisdiction);
    if (!row) return;
    return {
      codes: row.value as CodeInfo[],
      fetchedAt: row.fetchedAt,
      stale: this.stale(row.fetchedAt),
    };
  }
  saveCodes(siteId: string, jurisdiction: string, codes: CodeInfo[]) {
    this.store.catalogSet(siteId, 'codes', jurisdiction, codes);
  }
  allCodes(siteId: string): CodeInfo[] {
    return this.store.catalogList(siteId, 'codes').flatMap((row) => row.value as CodeInfo[]);
  }
  code(siteId: string, jurisdiction: string, codeId: string): CodeInfo | undefined {
    return this.codes(siteId, jurisdiction)?.codes.find((c) => c.codeId === codeId);
  }
  facts(siteId: string, jurisdiction: string, codeId: string) {
    const row = this.store.catalogGet(siteId, 'toc', jurisdiction + '/' + codeId);
    if (!row) return;
    const value = row.value as CodeFacts;
    return {
      ...value,
      chapters: value.chapters ?? [],
      fetchedAt: row.fetchedAt,
      stale: this.stale(row.fetchedAt),
    };
  }
  private writeFacts(
    siteId: string,
    jurisdiction: string,
    codeId: string,
    change: (facts: CodeFacts) => void,
  ) {
    const current = this.facts(siteId, jurisdiction, codeId);
    const facts: CodeFacts = {
      chapters: current?.chapters ?? [],
      listing: current?.listing,
      complete: current?.complete ?? false,
      title: current?.title,
      adoption: current?.adoption,
    };
    change(facts);
    this.store.catalogSet(siteId, 'toc', jurisdiction + '/' + codeId, facts);
  }
  /**
   * The contents as read: chapters with a page become the chapters addresses are made from; the
   * whole list, entries without a page included, is kept in order for a whole code.
   */
  saveToc(siteId: string, jurisdiction: string, codeId: string, chapters: TocChapter[]) {
    this.writeFacts(siteId, jurisdiction, codeId, (facts) => {
      facts.chapters = chapters.filter((c) => !c.unlinked);
      facts.listing = chapters;
      facts.complete = true;
    });
  }
  saveIdentity(
    siteId: string,
    jurisdiction: string,
    codeId: string,
    identity: { title?: string; adoption?: CodeFacts['adoption'] },
  ) {
    this.writeFacts(siteId, jurisdiction, codeId, (facts) => {
      if (identity.title) facts.title = identity.title;
      if (identity.adoption) facts.adoption = identity.adoption;
    });
  }
  /** Remember which section markers a loaded chapter prints. */
  saveOutline(
    siteId: string,
    jurisdiction: string,
    codeId: string,
    chapter: TocChapter,
    sections: OutlineEntry[],
  ) {
    const key = [jurisdiction, codeId, chapter.n, chapter.slug].join('/');
    this.store.catalogSet(siteId, 'outline', key, { chapter, sections: sections.slice(0, 1500) });
    this.writeFacts(siteId, jurisdiction, codeId, (facts) => {
      if (!facts.chapters.some((c) => c.n === chapter.n && c.slug === chapter.slug))
        facts.chapters.push(chapter);
    });
  }
  outlines(siteId: string, jurisdiction: string, codeId: string): ChapterOutline[] {
    return this.store
      .catalogList(siteId, 'outline', jurisdiction + '/' + codeId + '/')
      .map((row) => row.value as ChapterOutline);
  }
  view(siteId: string, jurisdiction: string, codeId: string): CatalogView {
    return {
      chapters: this.facts(siteId, jurisdiction, codeId)?.chapters ?? [],
      outlines: this.outlines(siteId, jurisdiction, codeId),
    };
  }
  /** Search code titles, chapter titles and the headings of chapters already loaded. */
  search(
    siteId: string,
    query: string,
    within: { jurisdiction?: string; codeId?: string } = {},
    limit = 10,
  ): SearchHit[] {
    const terms = words(query);
    if (!terms.length) return [];
    const scored: { hit: SearchHit; score: number; order: number }[] = [];
    let order = 0;
    const consider = (hit: SearchHit, text: string, exact?: string) => {
      const hay = text.toLowerCase();
      let score = terms.filter((t) => hay.includes(t)).length;
      if (exact && terms.some((t) => t === exact.toLowerCase())) score += terms.length + 1;
      if (score) scored.push({ hit, score: score + (hit.kind === 'section' ? 0.5 : 0), order: order++ });
    };
    const inScope = (jurisdiction: string, codeId: string) =>
      (!within.jurisdiction || within.jurisdiction === jurisdiction) &&
      (!within.codeId || within.codeId === codeId);
    for (const row of this.store.catalogList(siteId, 'outline')) {
      const [jurisdiction, codeId] = row.key.split('/') as [string, string];
      if (!inScope(jurisdiction, codeId)) continue;
      const outline = row.value as ChapterOutline;
      for (const s of outline.sections)
        consider(
          {
            kind: 'section',
            jurisdiction,
            codeId,
            section: s.marker,
            title: s.title,
            chapter: outline.chapter,
          },
          s.marker + ' ' + s.title,
          s.marker,
        );
    }
    for (const row of this.store.catalogList(siteId, 'toc')) {
      const [jurisdiction, codeId] = row.key.split('/') as [string, string];
      if (!inScope(jurisdiction, codeId)) continue;
      for (const chapter of (row.value as CodeFacts).chapters ?? [])
        consider(
          { kind: 'chapter', jurisdiction, codeId, title: chapter.title, chapter },
          'chapter ' + chapter.n + ' ' + chapter.title,
        );
    }
    if (!within.codeId)
      for (const code of this.allCodes(siteId))
        if (inScope(code.jurisdiction, code.codeId))
          consider(
            { kind: 'code', jurisdiction: code.jurisdiction, codeId: code.codeId, title: code.title },
            code.title + ' ' + code.codeId + ' ' + code.jurisdiction,
          );
    return scored
      .sort((a, b) => b.score - a.score || a.order - b.order)
      .slice(0, limit)
      .map((s) => s.hit);
  }
}
