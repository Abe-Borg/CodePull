import JSZip from 'jszip';
import { DOMParser } from '@xmldom/xmldom';
import {
  type SectionTree,
  type Block,
  flattenBlock,
  exportBlocks,
  sectionMarker,
  normalizeForCompare,
} from './tree';

export interface Identity {
  jurisdiction: string;
  codeId: string;
  edition: string;
  section: string;
  textBasis?: 'jurisdiction_adopted' | 'model_via_unamended_page';
}
type CheckId = 'V1' | 'V2' | 'V3' | 'V4' | 'V5' | 'V6' | 'V7' | 'V8' | 'V9';
export interface VerifyReport {
  status: 'verified' | 'verified_with_warnings' | 'failed';
  checks: Record<CheckId, { ok: boolean; skipped?: boolean; details?: unknown }>;
  warnings: { code: string; message: string; blockId?: string }[];
  stats: {
    rawLines: number;
    blocks: number;
    gaps: number;
    pdfPages: number;
    docxParagraphs?: number;
    /** Figures and equations kept as pictures. The text checks skip them; the documents count them. */
    images?: number;
  };
  /** How the documents were laid out: wide tables scaled to fit, or set on a landscape page. */
  layout?: DocumentLayout;
  at: string;
  verifierVersion: string;
}
/** Tables printed smaller than the text, or on a landscape page, by block ID. */
export interface DocumentLayout {
  /** `whole`: short enough to keep on one page; it is never split. */
  tables: Record<string, { scale: number; landscape: boolean; whole?: boolean }>;
}
/** Pictures of the source kept for review (check V9): how many blocks were flagged and kept. */
export interface ReviewPictures {
  flagged: number;
  kept: number;
}
export interface VerifyInput {
  tree: SectionTree;
  rawLines: string[];
  identity?: Identity;
  accountLabel: string;
  appVersion: string;
  boundaryConfirmed?: boolean;
  includeAdoptionTable?: boolean;
}
export class VerificationError extends Error {
  constructor(public readonly report: VerifyReport) {
    super(
      'Document verification failed (' +
        Object.entries(report.checks)
          .filter(([, v]) => !v.ok)
          .map(([k]) => k)
          .join(', ') +
        '). ' +
        explainFailure(report),
    );
    this.name = 'VerificationError';
  }
}

/** The checks that failed, with what each found. Numbers, block IDs and character codes only. */
export function failedChecks(report: VerifyReport): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(report.checks)
      .filter(([, check]) => !check.ok)
      .map(([id, check]) => [id, check.details ?? {}]),
  );
}

const blockNames: Record<string, string> = {
  heading: 'a heading',
  paragraph: 'a paragraph',
  list_item: 'a list item',
  note: 'a note or exception',
  table: 'a table',
  figure: 'a figure caption',
  gap: 'a gap mark',
  header: 'the header line',
};
/** One character of a difference, named so that no text is repeated: a kind, or a code point. */
function named(code: unknown): string {
  if (code === 'end') return 'nothing more';
  if (code === 'letter' || code === 'digit') return 'a ' + code;
  if (code === 'space') return 'a space';
  if (code === 'U+00AD') return 'a soft hyphen (U+00AD)';
  if (code === 'U+002D') return 'a hyphen (U+002D)';
  return typeof code === 'string' ? 'the character ' + code : 'something else';
}
function textDifference(document: string, details: Record<string, unknown>): string {
  const where = [
    typeof details.page === 'number' ? 'on page ' + details.page + ' of the PDF' : '',
    typeof details.blockId === 'string'
      ? 'in block ' + details.blockId + ' (' + (blockNames[String(details.blockType)] ?? 'text') + ')'
      : '',
  ]
    .filter(Boolean)
    .join(', ');
  return (
    'The ' +
    document +
    ' does not read back as the text read from the page. The first difference is ' +
    (where || 'at character ' + details.firstDifferentCharacter) +
    ': the page has ' +
    named(details.expected) +
    ' where the ' +
    document +
    ' has ' +
    named(details.printed) +
    '.'
  );
}
/**
 * What a failed report found, in a sentence or two for the person looking at a blocked pull. It
 * names blocks, pages and character codes, never the text.
 */
export function explainFailure(report: VerifyReport): string {
  const out: string[] = [];
  const details = (id: CheckId) => (report.checks[id].details ?? {}) as Record<string, unknown>;
  const failed = (id: CheckId) => !report.checks[id].ok;
  if (failed('V1'))
    out.push(
      'The lines read from the page and the blocks made from them disagree' +
        (details('V1').blockId ? ' at block ' + details('V1').blockId : '') +
        '.',
    );
  if (failed('V2')) {
    const d = details('V2');
    if (typeof d.firstDifferentCharacter === 'number') out.push(textDifference('PDF', d));
    if (d.footerOk === false)
      out.push(
        'Page ' +
          (d.footerPage ?? '?') +
          ' of the PDF does not carry its page number alone in the bottom margin.',
      );
    if (typeof d.imagesPrinted === 'number' && d.imagesPrinted !== d.images)
      out.push(
        'The PDF draws ' +
          d.imagesPrinted +
          ' picture(s) where the section holds ' +
          (d.images ?? 0) +
          '.',
      );
  }
  if (failed('V3')) {
    const d = details('V3');
    if (typeof d.firstDifferentCharacter === 'number') out.push(textDifference('Word document', d));
    if (typeof d.imagesPlaced === 'number' && d.imagesPlaced !== d.images)
      out.push(
        'The Word document holds ' +
          d.imagesPlaced +
          ' picture(s) where the section holds ' +
          (d.images ?? 0) +
          '.',
      );
  }
  if (failed('V5')) out.push('The page read is not the code, edition, section or text basis asked for.');
  if (failed('V6')) out.push('A record of where the text came from is missing.');
  if (failed('V7')) {
    const missing = details('V7').missingImages;
    out.push(
      'The file of a picture is missing or altered' +
        (Array.isArray(missing) ? ' (' + missing.slice(0, 5).join(', ') + ')' : '') +
        '.',
    );
  }
  if (failed('V8')) out.push('The label of a site control was read as a line of code text.');
  return out.join(' ');
}

function ordinal(marker: string): { kind: string; value: number } | undefined {
  const m = /^(?:\((\d+|[a-z])\)|([a-z])\.)$/i.exec(marker);
  const value = m?.[1] ?? m?.[2];
  if (!value) return;
  return /^\d+$/.test(value)
    ? { kind: 'number', value: Number(value) }
    : {
        kind: value === value.toLowerCase() ? 'letter' : 'capital',
        value: value.toUpperCase().charCodeAt(0) - 64,
      };
}

/**
 * The blocks a person must compare with the source: every gap, and every block a warning points
 * at. They are the ones whose source region is kept as a picture for review.
 */
export function flaggedBlocks(tree: SectionTree, rawLines: string[], boundaryConfirmed?: boolean) {
  const { warnings } = verifySource({
    tree,
    rawLines,
    boundaryConfirmed,
    accountLabel: 'review',
    appVersion: 'review',
  });
  return [...new Set(warnings.flatMap((w) => (w.blockId ? [w.blockId] : [])))];
}

export function verifySource({
  tree,
  rawLines,
  identity,
  accountLabel,
  appVersion,
  boundaryConfirmed,
}: VerifyInput): VerifyReport {
  const expected = tree.blocks
    .flatMap((b) => flattenBlock(b).map((s) => ({ id: b.id, text: normalizeForCompare(s) })))
    .filter((line) => line.text);
  const raw = rawLines.map(normalizeForCompare).filter(Boolean);
  const firstMismatch = expected.findIndex((s, i) => s.text !== raw[i]);
  const sourceOk = firstMismatch === -1 && raw.length === expected.length;
  const warnings: VerifyReport['warnings'] = [];
  if (!boundaryConfirmed)
    warnings.push({
      code: 'boundary_unconfirmed',
      message: 'The end of the requested section needs human review.',
    });
  for (const hint of tree.meta.heuristicsUsed) warnings.push({ code: 'heuristic', message: hint });
  const previous = new Map<number, ReturnType<typeof ordinal>>();
  let gaps = 0,
    headingSeen = false;
  for (const [i, b] of tree.blocks.entries()) {
    if (b.type === 'heading') {
      for (const d of previous.keys()) if (d > b.depth) previous.delete(d);
      const old = previous.get(b.depth),
        current = ordinal(b.marker);
      // A subsection pull begins at its own marker, e.g. (B), not at the first of its series.
      const opening = !headingSeen && tree.meta.scope.kind === 'subsection';
      headingSeen = true;
      if (
        current &&
        !opening &&
        current.value !== (old && old.kind === current.kind ? old.value + 1 : 1)
      )
        warnings.push({
          code: 'marker_sequence',
          message: 'Check the source heading sequence at ' + b.marker + '.',
          blockId: b.id,
        });
      previous.set(b.depth, current);
      const next = tree.blocks[i + 1];
      if (next?.type === 'heading' && next.depth <= b.depth)
        warnings.push({
          code: 'heading_without_body',
          message:
            'Check whether this heading has any text before the next heading at the same or a higher level.',
          blockId: b.id,
        });
    }
    if (b.type === 'gap') {
      gaps++;
      warnings.push({ code: b.reason, message: b.detail ?? b.reason.replace(/_/g, ' '), blockId: b.id });
    }
    const parts = b.type === 'table' ? [...b.header, ...b.rows].flat() : 'spans' in b ? [b] : [];
    if (
      b.provenance?.markerSource === 'reconstructed' ||
      parts.some((p) => p.spans?.some((s) => s.heuristic))
    )
      warnings.push({
        code: 'reconstructed',
        message: 'Check reconstructed source formatting.',
        blockId: b.id,
      });
  }
  const m = tree.meta;
  const sameTarget =
    !identity ||
    (m.jurisdiction === identity.jurisdiction &&
      m.codeId === identity.codeId &&
      m.edition === identity.edition &&
      sectionMarker(m.targetCanonical) === sectionMarker(identity.section));
  const bannerOk =
    identity?.textBasis !== 'model_via_unamended_page' ||
    /^Adopts Without Amendments(?:\s|$)/i.test((m.adoptionBannerRaw ?? '').trim());
  const provenance =
    [
      m.headerLine,
      m.codeTitle,
      m.jurisdiction,
      m.codeId,
      m.edition,
      m.sourceUrl,
      m.pulledAt,
      m.extractorVersion,
      accountLabel,
      appVersion,
    ].every((v) => typeof v === 'string' && v.trim()) && m.edition.toLowerCase() !== 'unknown';
  // These exact control labels are never part of a source block. Matching full lines avoids rejecting normative references to them.
  const chromeLine = raw.findIndex((line) =>
    /^(?:copy link to clipboard|start (?:your |a )?free trial|share this section|add to project|sign in to continue|unlock premium features)$/i.test(
      line,
    ),
  );
  const checks: VerifyReport['checks'] = {
    V1: {
      ok: sourceOk,
      ...(!sourceOk && {
        details: {
          firstMismatch,
          blockId: expected[firstMismatch]?.id,
          expectedCount: expected.length,
          observedCount: raw.length,
        },
      }),
    },
    V2: { ok: true, skipped: true },
    V3: { ok: true, skipped: true },
    V4: { ok: true },
    V5: { ok: sameTarget && bannerOk },
    V6: { ok: provenance },
    V7: { ok: true },
    V8: { ok: chromeLine === -1, ...(chromeLine >= 0 && { details: { rawLine: chromeLine } }) },
    V9: { ok: true, skipped: true },
  };
  return {
    status: Object.values(checks).every((c) => c.ok)
      ? warnings.length
        ? 'verified_with_warnings'
        : 'verified'
      : 'failed',
    checks,
    warnings,
    stats: {
      rawLines: raw.length,
      blocks: tree.blocks.length,
      gaps,
      pdfPages: 0,
      images: tree.blocks.filter((b) => b.type === 'image').length,
    },
    at: new Date().toISOString(),
    verifierVersion: '1.1.0',
  };
}

/** What a document prints, piece by piece: the header line, then each block's lines. */
function expectedParts(tree: SectionTree, includeAdoptionTable: boolean) {
  return [
    { id: undefined as string | undefined, type: 'header', text: tree.meta.headerLine },
    ...exportBlocks(tree, includeAdoptionTable).flatMap((b: Block) =>
      (b.type === 'gap' ? ['· · ·'] : flattenBlock(b)).map((text) => ({
        id: b.id as string | undefined,
        type: b.type as string,
        text,
      })),
    ),
  ];
}
function expectedDocument(tree: SectionTree, includeAdoptionTable: boolean): string {
  return normalizeForCompare(
    expectedParts(tree, includeAdoptionTable)
      .map((part) => part.text)
      .join(' '),
  );
}
/** The block whose text holds a place in the expected document. */
function blockAt(tree: SectionTree, includeAdoptionTable: boolean, offset: number) {
  let end = -1;
  for (const part of expectedParts(tree, includeAdoptionTable)) {
    const length = normalizeForCompare(part.text).length;
    if (!length) continue;
    end += length + 1;
    if (offset <= end)
      return part.id ? { blockId: part.id, blockType: part.type } : { blockType: part.type };
  }
  return {};
}
const pictures = (tree: SectionTree, includeAdoptionTable: boolean) =>
  exportBlocks(tree, includeAdoptionTable).filter((b) => b.type === 'image').length;
/**
 * One character of a difference without repeating the text: a letter or a digit is only called
 * that, anything else is given by its code point, which is what tells a soft hyphen from a
 * hyphen or shows a character that prints nothing.
 */
function charClass(text: string, offset: number): string {
  const code = text.codePointAt(offset);
  if (code === undefined) return 'end';
  const ch = String.fromCodePoint(code);
  if (/\p{L}/u.test(ch)) return 'letter';
  if (/\p{N}/u.test(ch)) return 'digit';
  if (ch === ' ') return 'space';
  return 'U+' + code.toString(16).toUpperCase().padStart(4, '0');
}
function checkText(actual: string, expected: string) {
  const normalized = normalizeForCompare(actual);
  if (normalized === expected) return { ok: true };
  let offset = 0;
  while (offset < normalized.length && normalized[offset] === expected[offset]) offset++;
  // Keep source text out of logs/reports. The mismatch points back into the source by offset,
  // and names the two characters by kind or code point only.
  return {
    ok: false,
    details: {
      firstDifferentCharacter: offset,
      actualCharacters: normalized.length,
      expectedCharacters: expected.length,
      expected: charClass(expected, offset),
      printed: charClass(normalized, offset),
    },
  };
}

/**
 * The lines a page begins with that repeat a table's header rows, as Chromium prints them on
 * every page a table spans. Zero unless the expected text does not itself continue with them.
 */
function repeatedHead(lines: string[], heads: string[], expectedRest: string): number {
  const squash = (s: string) => s.replace(/ /g, '');
  const rest = squash(expectedRest);
  for (const head of heads) {
    const want = squash(head);
    if (!want || rest.startsWith(want)) continue;
    let seen = '';
    for (let i = 0; i < lines.length && seen.length < want.length; i++) {
      seen += squash(lines[i]!);
      if (seen === want) return i + 1;
    }
  }
  return 0;
}

/**
 * What a document prints as one text, with where each table cell's own text lies in it. Nothing
 * when the pieces do not add up to `expected` exactly, which no ordinary text does.
 */
export function cellRegions(tree: SectionTree, includeAdoptionTable: boolean, expected: string) {
  const regions: { start: number; end: number; table?: string }[] = [];
  let text = '';
  const add = (piece: string, table?: string) => {
    const normal = normalizeForCompare(piece);
    if (!normal) return;
    if (text) text += ' ';
    regions.push({ start: text.length, end: text.length + normal.length, table });
    text += normal;
  };
  add(tree.meta.headerLine);
  for (const b of exportBlocks(tree, includeAdoptionTable)) {
    if (b.type === 'gap') add('· · ·');
    else if (b.type === 'table') {
      if (b.caption) add(b.caption);
      for (const row of [...b.header, ...b.rows]) for (const c of row) add(c.text, b.id);
    } else for (const line of flattenBlock(b)) add(line);
  }
  return text === expected ? regions : undefined;
}

/** How many times the second reading may go back to a line it could have read another way. */
const SPLIT_ROW_TURNS = 20_000;

/**
 * Read the pages again, allowing for one thing the plain reading cannot follow: a table row
 * taller than a page. Such a row is cut across pages with its cells side by side, so a page
 * prints the first part of one cell and then the first part of the next, and the following page
 * prints the rest of each. Every character of every cell is there, in order, but not in the order
 * of the text, where a cell is whole before the next begins. The same holds for a cell that spans
 * several rows and runs over a page.
 *
 * So a cell of a table may be left unfinished where the next line begins the table's next cell.
 * What is left of it must then go on at the top of the next page, before anything else of that
 * page, and so on every page after until it is finished: a page that holds none of it, while it
 * is unfinished, is refused, so no later row is ever read before the rest of an earlier one.
 * Nothing else is allowed: every printed line must be the very text that is expected at one of
 * those places, a cell is never taken up again on the page it was left on, and at the end
 * nothing may be left over on either side.
 *
 * Two cells can hold the same line, and such a line can then be read as either's. Each way is
 * followed, the plainest first, until one reads every page to the end; each obeys every rule
 * above, so this accepts nothing more, and only stops a correct document being refused for the
 * way it was first read. Resolves to how many cells were read across a page break, or to nothing
 * when the pages do not read as the text this way either.
 */
export function readSplitRows(
  pages: string[][],
  heads: string[],
  expected: string,
  regions: { start: number; end: number; table?: string }[],
): number | undefined {
  /** What is left of a cell: the page it was left on or last set aside on, and the last page it had a line of. */
  interface Left {
    start: number;
    end: number;
    page: number;
    took: number;
  }
  /** Where the reading stands: the line in hand (or none, and the next to fetch), and what was read. */
  interface Standing {
    page: number;
    index: number;
    line: string;
    pos: number;
    left: Left[];
    split: number;
  }
  /** Where `line` ends if it is the text expected at `at`, within `limit`. A line break may stand for a space. */
  const fits = (line: string, at: number, limit: number) => {
    const from = at > 0 && expected[at] === ' ' ? at + 1 : at;
    return from + line.length <= limit && expected.startsWith(line, from) ? from + line.length : -1;
  };
  /** The unfinished table cell `pos` is in, and the cell after it when that is of the same table. */
  const cellAt = (pos: number) => {
    let low = 0,
      high = regions.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (regions[mid]!.start <= pos) low = mid;
      else high = mid - 1;
    }
    const cell = regions[low];
    const following = regions[low + 1];
    return cell?.table && cell.start <= pos && pos < cell.end && following?.table === cell.table
      ? { cell, following }
      : undefined;
  };
  /** Every way to read on from `s`, the plainest first; none when it cannot be; a number at the end. */
  const ways = (s: Standing): Standing[] | number => {
    let { page, index, line } = s;
    while (!line) {
      const lines = pages[page];
      if (!lines) return s.pos === expected.length && !s.left.length && s.split ? s.split : [];
      if (index < lines.length) line = lines[index++]!;
      else {
        page++;
        const next = pages[page];
        index = next ? repeatedHead(next, heads, expected.slice(s.pos)) : 0;
      }
    }
    const here = { ...s, page, index, line };
    // What an earlier page left of a cell comes first on a later one.
    const which = s.left.findIndex((rest) => rest.page < page);
    if (which >= 0) {
      const rest = s.left[which]!;
      const without = s.left.filter((other) => other !== rest);
      const instead = (now: Left) => s.left.map((other) => (other === rest ? now : other));
      const out: Standing[] = [];
      const end = fits(line, rest.start, rest.end);
      if (end >= 0) {
        const more = end < rest.end;
        out.push({
          ...here,
          line: '',
          left: more ? instead({ ...rest, start: end, took: page }) : without,
        });
      } else {
        // The last line of two cells can stand on one baseline, and is then read as one line:
        // the end of this cell, a space, and what belongs to the next.
        const from = expected[rest.start] === ' ' ? rest.start + 1 : rest.start;
        const tail = expected.slice(from, rest.end);
        if (tail && line.startsWith(tail + ' '))
          out.push({ ...here, line: line.slice(tail.length + 1), left: without });
      }
      // Its part of this page is over, and it is not taken up again here. A cell that has had no
      // line of this page is never passed over: nothing is read before the rest of it.
      if (rest.took === page) out.push({ ...here, left: instead({ ...rest, page }) });
      return out;
    }
    const out: Standing[] = [];
    const end = fits(line, s.pos, expected.length);
    if (end >= 0) out.push({ ...here, line: '', pos: end });
    // Inside a table cell, the line may begin the table's next cell instead.
    const at = cellAt(s.pos);
    const begun = at ? fits(line, at.following.start, expected.length) : -1;
    if (at && begun >= 0)
      out.push({
        ...here,
        line: '',
        pos: begun,
        split: s.split + 1,
        left: [...s.left, { start: s.pos, end: at.cell.end, page, took: page }],
      });
    return out;
  };
  const others: Standing[] = [];
  let turns = 0;
  let standing: Standing | undefined = { page: 0, index: 0, line: '', pos: 0, left: [], split: 0 };
  while (standing) {
    const next = ways(standing);
    if (typeof next === 'number') return next;
    for (let i = next.length - 1; i > 0; i--) others.push(next[i]!);
    if (!next.length && ++turns > SPLIT_ROW_TURNS) return undefined;
    standing = next[0] ?? others.pop();
  }
  return undefined;
}

export async function verifyPdf(bytes: Buffer, tree: SectionTree, includeAdoptionTable = false) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, verbosity: 0 });
  const pdf = await task.promise;
  const pages: string[][] = [];
  let footerPage = 0,
    painted = 0;
  try {
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      const viewport = page.getViewport({ scale: 1 });
      // Every image block is printed once: count the pictures the page paints.
      const ops = await page.getOperatorList();
      painted += ops.fnArray.filter(
        (fn) => fn === pdfjs.OPS.paintImageXObject || fn === pdfjs.OPS.paintInlineImageXObject,
      ).length;
      const text = await page.getTextContent();
      const lines: string[] = [];
      let line = '',
        footer = '';
      for (const item of text.items) {
        if (!('str' in item)) continue;
        const y = viewport.height - item.transform[5];
        // Page numbering is isolated in the bottom 0.9-inch margin. Never discard a numeric body line.
        if (y > viewport.height - 61) footer += item.str;
        else {
          line += item.str;
          if (item.hasEOL) {
            lines.push(line);
            line = '';
          }
        }
      }
      if (normalizeForCompare(footer) !== String(number)) footerPage ||= number;
      if (line) lines.push(line);
      pages.push(lines.map(normalizeForCompare).filter(Boolean));
    }
    const expected = expectedDocument(tree, includeAdoptionTable);
    const heads = exportBlocks(tree, includeAdoptionTable).flatMap((b) =>
      b.type === 'table' && b.header.length
        ? [normalizeForCompare(b.header.map((row) => row.map((c) => c.text).join(' ')).join(' '))]
        : [],
    );
    let actual = '';
    /** Where each page's text begins in what was read, to say which page a difference is on. */
    const pageStarts: number[] = [];
    for (const [index, lines] of pages.entries()) {
      pageStarts.push(actual.length);
      // A table that runs onto this page repeats its header rows at the top. They are printed
      // once more than the tree holds them, so they are set aside, and only there.
      const skip = index ? repeatedHead(lines, heads, expected.slice(actual.length)) : 0;
      for (const printed of lines.slice(skip)) {
        // A physical wrap can land inside a long identifier. Only physical breaks are optional.
        // Intraline spaces, punctuation, and every glyph must still match in both directions.
        if (actual && expected[actual.length] === ' ') actual += ' ';
        actual += printed;
      }
    }
    let result: ReturnType<typeof checkText> = checkText(actual, expected);
    // The plain reading failed. A table row taller than a page is printed in another order than
    // the text, every character of it all the same: read the pages once more with that allowed.
    let cellsAcrossPages: number | undefined;
    if (!result.ok) {
      const regions = cellRegions(tree, includeAdoptionTable, expected);
      cellsAcrossPages = regions && readSplitRows(pages, heads, expected, regions);
      if (cellsAcrossPages) result = { ok: true };
    }
    const images = pictures(tree, includeAdoptionTable);
    const imagesOk = painted === images;
    const footerOk = !footerPage;
    const at = result.details?.firstDifferentCharacter;
    return {
      ok: footerOk && result.ok && imagesOk,
      details: {
        ...result.details,
        ...(at !== undefined && {
          page: Math.max(1, pageStarts.filter((start) => start <= at).length),
          ...blockAt(tree, includeAdoptionTable, at),
        }),
        footerOk,
        ...(footerPage && { footerPage }),
        ...((images || !imagesOk) && { images, imagesPrinted: painted }),
        // Cells of a table row taller than a page, read across the page break that cuts them.
        ...(cellsAcrossPages && { cellsAcrossPages }),
      },
      pageCount: pdf.numPages,
    };
  } finally {
    await task.destroy();
  }
}

export async function verifyDocx(bytes: Buffer, tree: SectionTree, includeAdoptionTable = false) {
  const zip = await JSZip.loadAsync(bytes);
  const xml = await zip.file('word/document.xml')?.async('string');
  if (!xml) throw new Error('Missing Word document body.');
  const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const paragraphs = Array.from(doc.getElementsByTagNameNS(ns, 'p')).map((p) =>
    Array.from(p.getElementsByTagNameNS(ns, '*'))
      .map((n) =>
        n.localName === 't' ? n.textContent : n.localName === 'tab' || n.localName === 'br' ? ' ' : '',
      )
      .join(''),
  );
  const text = checkText(paragraphs.join(' '), expectedDocument(tree, includeAdoptionTable));
  const images = pictures(tree, includeAdoptionTable);
  const drawn = doc.getElementsByTagNameNS(ns, 'drawing').length;
  const at = text.details?.firstDifferentCharacter;
  return {
    ok: text.ok && drawn === images,
    ...((!text.ok || drawn !== images) && {
      details: {
        ...text.details,
        ...(at !== undefined && blockAt(tree, includeAdoptionTable, at)),
        ...((images || drawn) && { images, imagesPlaced: drawn }),
      },
    }),
    paragraphCount: paragraphs.length,
  };
}
