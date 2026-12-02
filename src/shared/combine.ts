import type { Target } from './bridge';

/**
 * Combining pulls from the library into one PDF: the order the sections go in, and which of them
 * would print text another one already holds. Pure; shared by the screens and the main process.
 */

/** How the pulls are ordered in the combined PDF. */
export type CombineOrder = 'code' | 'ticked' | 'custom';

/** One pull as the combined PDF will hold it. */
export interface CombineEntry {
  pullId: string;
  /** The section's number and printed heading, as the contents page names it. Code text. */
  heading: string;
  /** The header line the section's document prints. */
  code: string;
  /** Pages of the section's verified PDF. */
  pages: number;
  /** The chapter the section was read from, as its header line names it, when it names one. */
  chapter?: string;
}
export interface CombinePreview {
  entries: CombineEntry[];
  /** Pages the contents page takes for these sections, as Chromium lays it out. */
  contentsPages: number;
}
/** What the screens send to make a combined PDF. Pull IDs are in the order the PDF holds them. */
export interface CombineRequest {
  pullIds: string[];
  order: CombineOrder;
  /** One PDF with a .pull.json beside it, or a folder laid out like a plan's bundle. */
  format: 'pdf' | 'folder';
  /** Names the file or folder only. Never printed. */
  name: string;
}
export interface CombineResult {
  /** The PDF, or the folder, that was written. */
  path: string;
  sections: number;
  pages: number;
}
/** The most pulls one combined PDF holds. */
export const COMBINE_MAX = 500;

/** A pull with what ordering needs: its key, its code's title and, when known, its chapter. */
export interface Orderable {
  target: Pick<Target, 'jurisdiction' | 'codeId' | 'edition' | 'section' | 'scope' | 'textBasis'>;
  /** The code's title as the site gives it. */
  title: string;
  chapter?: string;
}

const tokens = (value: string) => value.match(/\d+|[A-Za-z]+/g) ?? [];
const text = (a: string, b: string) => a.localeCompare(b, 'en', { sensitivity: 'base' });

/**
 * Section numbers compared part by part, numbers as numbers: 903.3 before 903.3.1.1 before 913.2
 * before 1001.1, and 695.4(A) before 695.4(B). A number goes before letters, so chapter 35 comes
 * before appendix A, and a shorter number before a longer one that starts the same way.
 */
export function compareNumbers(a: string, b: string): number {
  const x = tokens(a),
    y = tokens(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const p = x[i],
      q = y[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    const pn = /^\d/.test(p),
      qn = /^\d/.test(q);
    if (pn && qn) {
      const difference = Number(p) - Number(q) || p.length - q.length;
      if (difference) return difference;
    } else if (pn !== qn) return pn ? -1 : 1;
    else {
      const difference = text(p, q);
      if (difference) return difference;
    }
  }
  return 0;
}

/**
 * The chapter a pull belongs to. A chapter pull is its own chapter. Otherwise the chapter its header
 * line names; failing that the usual numbering: I-code sections number by hundreds (903.2 is in
 * chapter 9, 1207.1 in chapter 12), standards by chapter (9.3.2 is in chapter 9).
 */
export function chapterOf(p: Orderable): string {
  if (p.target.scope === 'chapter') return p.target.section;
  if (p.chapter) return p.chapter;
  // A state code numbered with a word in front keeps its whole chapter number: SPS382.30 is in
  // SPS382.
  const worded = /^([A-Za-z]{3,4})(\d+)(?=[.-]|$)/.exec(p.target.section);
  if (worded) return worded[1]!.toUpperCase() + worded[2];
  const lead = /^[A-Za-z]{0,2}(\d+)/.exec(p.target.section)?.[1];
  if (!lead) return '';
  const n = Number(lead);
  if (n >= 100) return String(Math.floor(n / 100));
  return /[.-]/.test(p.target.section) ? String(n) : '';
}

/**
 * "By code and section number": jurisdiction, then code, edition and text basis, then chapter, a
 * chapter pull ahead of its own sections, then section number. A partial pull follows the whole one.
 */
export function codeOrder(a: Orderable, b: Orderable): number {
  const rank = (p: Orderable) =>
    p.target.scope === 'chapter' ? 0 : p.target.scope === 'custom' ? 2 : 1;
  return (
    text(a.target.jurisdiction, b.target.jurisdiction) ||
    text(a.title || a.target.codeId, b.title || b.target.codeId) ||
    text(a.target.codeId, b.target.codeId) ||
    compareNumbers(a.target.edition, b.target.edition) ||
    text(a.target.textBasis, b.target.textBasis) ||
    compareNumbers(chapterOf(a), chapterOf(b)) ||
    Math.min(rank(a), 1) - Math.min(rank(b), 1) ||
    compareNumbers(a.target.section, b.target.section) ||
    rank(a) - rank(b)
  );
}

export const sameCode = (a: Orderable['target'], b: Orderable['target']) =>
  a.jurisdiction === b.jurisdiction &&
  a.codeId === b.codeId &&
  a.edition === b.edition &&
  a.textBasis === b.textBasis;

/** Whether `outer` holds all of `inner`'s text: a pull covers its subsections (rule 3). */
function covers(outer: Orderable, inner: Orderable): boolean {
  if (!sameCode(outer.target, inner.target) || inner.target.scope === 'chapter') return false;
  // A partial pull may have left out exactly the part the other one holds.
  if (outer.target.scope === 'custom') return false;
  if (outer.target.scope === 'chapter')
    return chapterOf(inner).toUpperCase() === outer.target.section.toUpperCase();
  const a = outer.target.section,
    b = inner.target.section;
  if (a === b) return inner.target.scope === 'custom';
  return b.startsWith(a + '.') || b.startsWith(a + '(');
}

/** The pull in `list` whose text already holds all of `p`'s, so `p` would print twice. */
export function containedIn<T extends Orderable>(p: T, list: readonly T[]): T | undefined {
  return list.find((outer) => outer !== p && covers(outer, p));
}
