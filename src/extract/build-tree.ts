import {
  normalizeForCompare,
  sectionMarker,
  validateTree,
  type Block,
  type Mark,
  type Scope,
  type Span,
} from '../document/tree';
import { reviewHints } from '../document/hints';
import type { Anchor, DomCapture, VisibleLine } from './page';
import {
  BlockedError,
  TextDiffers,
  type TextDifference,
  type CaptureTarget,
  type SourceCapture,
  type ViewerIdentity,
} from '../sites/adapter';

/**
 * A printed designation at the start of a heading. The marker is kept exactly as printed. A state
 * code's number with a word in front is one: "Chapter SPS 381", "Chapter SPS 382 Appendix" and,
 * with a dot, "SPS 381.01" (see `markerMatch`).
 */
const markerPattern =
  /^(?<prefix>(?:\[[A-Za-z]+\]\s+)*)(?<marker>(?:Appendix|Annex)\s+(?:\d+|[A-Za-z]{1,2})(?=\s|$)|Chapter\s+[A-Z]{2,4}\s\d+[A-Za-z]?(?:\sAppendix)?(?=\s|$)|(?:(?:Section|Article|Chapter|§)\s+)?(?:[A-Za-z]*\d+[A-Za-z]?(?:[.-]\d+[A-Za-z]?)*(?:\([\w]+\))*\*?|[A-Z]{2,4}\s\d+[A-Za-z]?(?:\.\d+[A-Za-z]?)+(?:\([\w]+\))*\*?|\([\w]+\)|[a-z]\.))(?=\s|$)\s*/i;
/**
 * `markerPattern`, with a word in front of a number taken only in capitals, as a state code
 * prints it ("SPS 381.01"). The pattern ignores case, and "See 1.2" is a sentence.
 */
function markerMatch(text: string) {
  const match = markerPattern.exec(text);
  const word = /^(?:(?:Section|Chapter|§)\s+)?([A-Za-z]{2,4})\s\d/i.exec(
    match?.groups?.marker ?? '',
  )?.[1];
  return word && word !== word.toUpperCase() ? null : match;
}
const listPrefix = /^(\([\w]+\)|[\w]+[.)]|[•◦▪])\s+/;
const plainListPrefix = /^(\(\d+\)|\d+\.|[a-z]\.)\s+(?=\S)/;
const agencies =
  /^(?:BSC(?:-CG)?|SFM|HCD(?:\s*\d(?:-AC)?)?|DSA(?:-(?:AC|SS(?:\/CC)?))?|OSHPD(?:\s*\w+)?|DPH|BSCC|AGR|DWR|CEC|CA|SL|SLC)$/i;

function canonicalMarker(marker: string) {
  return sectionMarker(marker.replace(/\*$/, ''));
}
function markSource(text: string, spans: Span[]) {
  const result = [...spans];
  for (const m of text.matchAll(/\[(?:OSHPD|OSPHD|SFM|BSC(?:-CG)?|HCD|DSA|DPH)\b[^\]]*\]/g)) {
    result.push({ start: m.index, end: m.index + m[0].length, marks: ['amend_tag'] });
    for (const italic of spans.filter(
      (s) => s.marks.includes('i') && s.start <= m.index && s.end >= m.index + m[0].length,
    ))
      result.push({ start: italic.start, end: italic.end, marks: ['amend'] });
  }
  for (const m of text.matchAll(/\[\d+:[\w.()–-]+\]/g))
    result.push({ start: m.index, end: m.index + m[0].length, marks: ['xref_extract'] });
  return result;
}
const FORMAT: readonly Mark[] = ['i', 'b', 'sup', 'sub'];
/** The formatting marks set over all of [start, end), e.g. an italic marker in amended text. */
function marksOver(spans: Span[], start: number, end: number): Mark[] | undefined {
  if (end <= start) return;
  const marks = [
    ...new Set(
      spans
        .filter((s) => s.start <= start && s.end >= end)
        .flatMap((s) => s.marks)
        .filter((m) => FORMAT.includes(m)),
    ),
  ];
  return marks.length ? marks : undefined;
}
/** The spans that fall inside [from, to), re-based to `from`. */
function slice(spans: Span[], from: number, to = Infinity) {
  return spans
    .filter((s) => s.end > from && s.start < to)
    .map((s) => ({ ...s, start: Math.max(0, s.start - from), end: Math.min(s.end, to) - from }))
    .filter((s) => s.end > s.start);
}
function mismatch(message: string): never {
  throw new BlockedError('layout_changed', message);
}
/** One character by kind, never by value: a letter or digit is only called that (see verify.ts). */
function charClass(text: string, offset: number): string {
  const code = text.codePointAt(offset);
  if (code === undefined) return 'end';
  const ch = String.fromCodePoint(code);
  if (/\p{L}/u.test(ch)) return 'letter';
  if (/\p{N}/u.test(ch)) return 'digit';
  return 'U+' + code.toString(16).toUpperCase().padStart(4, '0');
}
/**
 * Where Chromium's account of a unit and the reader's first differ: the part of the unit, what it
 * was read from, and the two characters by kind. Both texts are compared as `letters` gives them.
 */
export function firstDifference(
  page: string,
  parts: string[],
  kinds: readonly string[] | undefined,
  letters: (value: string) => string,
): TextDifference {
  const reader = parts.map(letters);
  const joined = reader.join('');
  let at = 0;
  while (at < page.length && at < joined.length && page[at] === joined[at]) at++;
  // The part holding the first different character; past the end, the last part.
  let part = 0;
  for (let seen = 0; part < reader.length - 1; part++) {
    seen += reader[part]!.length;
    if (at < seen) break;
  }
  return {
    part: part + 1,
    parts: parts.length,
    kind: kinds?.[part] ?? 'text',
    at,
    page: charClass(page, at),
    reader: charClass(joined, at),
    pageCharacters: page.length,
    readerCharacters: joined.length,
  };
}
const kindWords: Record<string, string> = {
  text: 'running text',
  table: 'a table',
  icon: 'an icon',
  picture: 'a picture',
  equation: 'an equation',
  media: 'a media element',
};
/** The four-digit years a code's title or address prints, in order: "ifc-2021" holds 2021. */
function yearsIn(text: string) {
  return [...text.matchAll(/(?<![0-9])(?:19|20)\d{2}(?![0-9])/g)].map((m) => m[0]);
}
/** `(a) Title. body` where the page prints the title in italics. Only DOM evidence qualifies. */
function titled(text: string, spans: Span[]) {
  const lead = /^(\([a-z]\))\s+/.exec(text);
  if (!lead) return;
  const start = lead[0].length;
  const italic = spans.find((s) => s.marks.includes('i') && s.start <= start && s.end > start);
  if (!italic || italic.end - start > 120 || italic.end >= text.length) return;
  let title = text.slice(start, italic.end);
  let rest = text.slice(italic.end);
  let terminator: string;
  const inside = /([.:])\s*$/.exec(title);
  if (inside) {
    terminator = inside[1]!;
    title = title.slice(0, inside.index);
  } else {
    const outside = /^[.:]/.exec(rest);
    if (!outside) return;
    terminator = outside[0];
    rest = rest.slice(1);
  }
  const body = rest.replace(/^\s+/, '');
  if (!title.trim() || /[.:;]/.test(title) || !body) return;
  if (normalizeForCompare([lead[1], title + terminator, body].join(' ')) !== normalizeForCompare(text))
    return;
  const markerMarks = marksOver(spans, 0, lead[1]!.length);
  return {
    marker: lead[1]!,
    ...(markerMarks && { markerMarks }),
    title,
    titleTerminator: terminator,
    // The page sets the period or colon inside the italic title.
    ...(inside && { titleTerminatorItalic: true }),
    text: body,
    spans: slice(spans, text.length - body.length),
  };
}
function isAdoptionTable(line: {
  caption?: string;
  header: { text: string }[][];
  rows: { text: string }[][];
}) {
  if (line.caption && /^Adopting Agenc(?:y|ies)\b/i.test(line.caption)) return true;
  const top = [...line.header, ...line.rows.slice(0, 3)].flat();
  return (
    top.some((c) => /^Adopting Agenc(?:y|ies)\b/i.test(c.text)) ||
    top.filter((c) => agencies.test(c.text.trim())).length >= 3
  );
}
export function headerLine(
  title: string,
  chapter: string | undefined,
  article: string | undefined,
  urlChapter?: string,
) {
  const number = /^Chapter\s+([\w.-]+)/i.exec(chapter ?? '')?.[1] ?? urlChapter;
  // With an article, the approved layout names the chapter by number and the article in full.
  if (article) return [title, number && 'Chapter ' + number, article].filter(Boolean).join(' · ');
  return [title, chapter ?? (number && 'Chapter ' + number)].filter(Boolean).join(' · ');
}

/**
 * Turn what the page reader saw into a validated section tree and its line-by-line baseline.
 * `source` is the adapter's reading of the page address. Nothing here adds, drops or rewrites text.
 */
export function buildCapture(
  source: ViewerIdentity | null,
  target: CaptureTarget,
  data: DomCapture,
  extractorVersion: string,
): SourceCapture {
  if (!source || source.jurisdiction !== target.jurisdiction || source.codeId !== target.codeId)
    mismatch(
      'The open viewer belongs to a different code or jurisdiction. Open the source listed for this request.',
    );
  // The code's title must print the edition asked for, or the site's address for the code must.
  // A code whose title prints no year at all, as a state's own code may be titled, is read, and the
  // pull says the edition is the one given. A state may title a model code it adopted by its own
  // year (North Carolina's 2024 fire code is the 2021 IFC, at `ifc-2021`): the address checked above
  // names the edition, so the page is the one asked for, and the pull says what the title prints.
  const edition = target.edition.trim();
  const printed = [...new Set(yearsIn(data.title))];
  const addressed = yearsIn(source.codeId).at(-1) === edition;
  if (!edition || !data.title.trim())
    mismatch('The displayed code title does not match the requested edition.');
  if (printed.length && !printed.includes(edition) && !addressed)
    mismatch(
      'The code’s title prints ' +
        printed.join(' and ') +
        ', not the ' +
        edition +
        ' edition asked for, and its address on the site does not name ' +
        edition +
        ' either. Ask for the edition its title prints.',
    );
  const editionNote = !printed.length
    ? 'The code’s page prints no edition year. ' +
      edition +
      ' is the edition given when it was asked for, and names this pull in the library.'
    : printed.includes(edition)
      ? undefined
      : 'The code’s title prints ' +
        printed.join(' and ') +
        ', not ' +
        edition +
        '. Its address on the site, ' +
        source.codeId +
        ', names the ' +
        edition +
        ' edition asked for, and that names this pull in the library.';
  // A page asked for as model text is read whatever its banner says. Whether it is saved as model
  // text is decided from the banner recorded here (`savedAs`, rule 8), never by refusing the page.
  // Chromium's own account of the visible text must agree with the reader's, character for
  // character. Only spacing and letter case are set aside: Chromium decides line breaks between
  // boxes and applies CSS capitalisation, and neither can hide a dropped word.
  const letters = (value: string) => normalizeForCompare(value).replace(/\s+/g, '').toLowerCase();
  const pageLetters = letters(data.selection);
  if (pageLetters !== letters(data.coverage.join(' '))) {
    // Say where, never what: the part, its kind, and the two characters by kind.
    const where = firstDifference(pageLetters, data.coverage, data.coverageKinds, letters);
    const place =
      ' They first differ in part ' +
      where.part +
      ' of ' +
      where.parts +
      ' (' +
      (kindWords[where.kind] ?? where.kind) +
      '), ' +
      where.at +
      ' characters in: the page has ' +
      where.page +
      ', the reader ' +
      where.reader +
      '.';
    throw new TextDiffers(
      (data.mode === 'located'
        ? 'The page text and the captured text differ. The page layout may have changed.'
        : 'The visible selection and the DOM capture differ. Select the complete code section without surrounding controls.') +
        place,
      where,
    );
  }
  const located = data.mode === 'located';
  let scope: Scope = target.scope ?? { kind: 'section' };
  let canonical = sectionMarker(target.section);
  let note: string | undefined;
  let narrowedSection: string | undefined;
  if (located && scope.kind === 'subsection' && data.narrowedPath) {
    const base = canonical.slice(0, canonical.indexOf('('));
    const reached = base + data.narrowedPath.join('');
    if (sectionMarker(reached) !== canonical) {
      narrowedSection = sectionMarker(reached);
      note =
        'The page prints no separate heading for § ' +
        canonical +
        '. The enclosing § ' +
        narrowedSection +
        ' was captured in full.';
      canonical = narrowedSection;
      scope = { kind: 'subsection', marker: data.narrowedPath.join('') };
    }
  }
  const blocks: Block[] = [];
  const rawLines: string[] = [];
  let adoptionTable: SourceCapture['adoptionTable'];
  let depth = 0,
    firstMarker = '',
    firstTextSeen = false;
  // Depth follows the nesting the page prints: a marker of a kind already open returns to that
  // level, a new kind opens the next one. It works the same from a section or from a subsection.
  const levels: { kind: string; last: number }[] = [];
  const depthFor = (printed: string) => {
    const m = printed.replace(/\*$/, '');
    const keyword = /^(Section|Article|Chapter|Appendix|Annex|§)\s+/i.exec(m);
    const paren = /^\(([A-Za-z]+|\d+)\)$/.exec(m);
    const number = keyword ? m.slice(keyword[0].length) : m;
    const kind =
      keyword && !/[.-]/.test(number)
        ? 'keyword:' + keyword[1]!.toLowerCase()
        : paren
          ? /^\d+$/.test(paren[1]!)
            ? 'number'
            : paren[1] === paren[1]!.toUpperCase()
              ? 'upper'
              : 'lower'
          : /^[a-z]\.$/.test(m)
            ? 'letter'
            : 'dotted:' + number.split(/[.-]/).length;
    const ordinal = paren
      ? /^\d+$/.test(paren[1]!)
        ? Number(paren[1])
        : paren[1]!.toUpperCase().charCodeAt(0) - 64
      : 0;
    let at = levels.map((l) => l.kind).lastIndexOf(kind);
    // (1) again, below a different kind of marker, starts a new nested series.
    if (at >= 0 && at < levels.length - 1 && paren && ordinal === 1 && levels[at]!.last >= 1) at = -1;
    if (at >= 0) levels.length = at + 1;
    else levels.push({ kind, last: 0 });
    levels[levels.length - 1]!.last = ordinal;
    return levels.length - 1;
  };
  // Where each flaggable block sits on the page: the first block made from a line that has one.
  const anchors: Record<string, Anchor> = {};
  let current: DomCapture['lines'][number] | undefined;
  const anchored = new Set<object>();
  const nextBase = () => {
    const id = 'b' + String(blocks.length + 1).padStart(4, '0');
    if (current?.anchor && !anchored.has(current)) {
      anchors[id] = current.anchor;
      anchored.add(current);
    }
    return { id, depth, domRef: { index: rawLines.length } };
  };
  for (const line of data.lines) {
    current = line;
    if (line.kind === 'gap' && line.image && line.capture) {
      // A picture the page drew, kept as it is. It adds no source line: it holds no text.
      blocks.push({
        ...nextBase(),
        type: 'image',
        kind: line.capture.equation ? 'equation' : 'figure',
        sha256: line.image.sha256,
        mime: 'image/png',
        width: line.image.width,
        height: line.image.height,
        pixelWidth: line.image.pixelWidth,
        pixelHeight: line.image.pixelHeight,
      });
      continue;
    }
    if (line.kind === 'gap') {
      blocks.push({
        ...nextBase(),
        type: 'gap',
        reason: line.table
          ? 'table_not_parsed'
          : line.figure
            ? 'figure_not_captured'
            : 'extraction_unsupported_node',
        detail: line.detail,
      });
      continue;
    }
    if (line.kind === 'table') {
      const adoption = isAdoptionTable(line);
      const table = {
        ...nextBase(),
        type: 'table' as const,
        caption: line.caption,
        header: line.header,
        rows: line.rows,
        provenance2: adoption ? ('adoption_table' as const) : ('code_table' as const),
      };
      if (adoption) adoptionTable = table;
      blocks.push(table);
      rawLines.push(...line.raw);
      continue;
    }
    const text = line.text,
      spans = markSource(text, line.spans);
    const match = markerMatch(text);
    const marker = match?.groups?.marker;
    const first = !firstTextSeen;
    firstTextSeen = true;
    const numbered =
      !!marker && /^(?:(?:Section|Article|Chapter|§)\s+)?(?:[A-Za-z]*|[A-Z]{2,4}\s)\d/i.test(marker);
    const boldPrefix = line.boldPrefix ?? 0;
    // A heading run into its paragraph: the bold run is the heading, the rest is the body.
    const runIn =
      !!match &&
      numbered &&
      !line.heading &&
      !line.listLevel &&
      boldPrefix >= match[0].trimEnd().length &&
      boldPrefix < text.length;
    if (first && !marker)
      mismatch(
        located
          ? 'The located block does not begin with a printed section number.'
          : 'Start the selection with the printed section number and heading.',
      );
    if (first && marker) {
      const scopedMarker =
        scope.kind === 'article'
          ? marker.replace(/^(?:Article|Section)\s+/i, '')
          : scope.kind === 'chapter'
            ? marker.replace(/^(?:Chapter|Appendix|Annex)\s+/i, '')
            : marker;
      if (scope.kind === 'article' && !/^(?:Article|Section)\s+/i.test(marker))
        mismatch('Begin the selection at the printed article heading.');
      if (scope.kind === 'chapter' && !/^(?:Chapter|Appendix|Annex)\s+/i.test(marker))
        mismatch('Begin the selection at the printed chapter heading.');
      firstMarker = canonicalMarker(scopedMarker);
      const sub =
        scope.kind === 'subsection' &&
        canonicalMarker(scope.marker).endsWith(firstMarker) &&
        canonical.endsWith(firstMarker) &&
        (located || sectionMarker(data.parentSection ?? '') + firstMarker === canonical);
      if (firstMarker !== canonical && !sub)
        mismatch(
          'The selected heading does not identify the requested section. Include the printed number at the start.',
        );
    }
    if (marker && (first || line.heading || runIn) && !line.listLevel) {
      const current = canonicalMarker(marker);
      if (!located && !first) {
        if (
          /^(?:Chapter|Appendix|Annex)\s+/i.test(marker) ||
          (scope.kind !== 'chapter' && /^Article\s+/i.test(marker))
        )
          mismatch('The selection extends into the next article or chapter. End before its heading.');
        if (
          /^(?:[A-Za-z]?|[A-Z]{2,4})\d+\./.test(current) &&
          !current.startsWith(canonical + '.') &&
          !current.startsWith(canonical + '(') &&
          scope.kind !== 'article' &&
          scope.kind !== 'chapter'
        )
          mismatch('The selection extends into another numbered section. End before its heading.');
        if (
          scope.kind === 'subsection' &&
          /^\([A-Z]\)$/.test(current) &&
          /^\([A-Z]\)$/.test(firstMarker)
        )
          mismatch('The selection includes another subsection.');
      }
      depth = depthFor(marker);
      const headingEnd = runIn ? boldPrefix : text.length;
      const headingText = text.slice(0, headingEnd).trimEnd();
      const markerAt = match!.groups!.prefix?.length ?? 0;
      const markerMarks = marksOver(spans, markerAt, markerAt + marker.length);
      blocks.push({
        ...nextBase(),
        type: 'heading',
        marker,
        ...(markerMarks && { markerMarks }),
        prefixTags: match!.groups!.prefix?.trim().split(/\s+/).filter(Boolean),
        text: headingText.slice(match![0].length),
        spans: slice(spans, match![0].length, headingText.length),
        provenance: { markerSource: 'dom_text' },
      });
      rawLines.push(headingText);
      if (runIn) {
        const body = text.slice(headingEnd).trimStart();
        if (body) {
          const bodySpans = slice(spans, text.length - body.length);
          blocks.push(
            /^(?:Informational Note|Exception)\b/i.test(body)
              ? {
                  ...nextBase(),
                  type: 'note',
                  kind: /^Exception\b/i.test(body) ? 'exception' : 'informational_note',
                  text: body,
                  spans: bodySpans,
                }
              : { ...nextBase(), type: 'paragraph', variant: 'body', text: body, spans: bodySpans },
          );
          rawLines.push(body);
        }
      }
      continue;
    }
    const inList = line.listLevel && (line.cssMarker || listPrefix.test(text));
    const plain = !line.listLevel && !line.heading ? plainListPrefix.exec(text) : null;
    if (inList || plain) {
      const prefix = line.cssMarker ? undefined : (plain ?? listPrefix.exec(text)!);
      const skip = prefix?.[0].length ?? 0;
      const itemMarker = line.cssMarker ?? prefix![1]!;
      const previous = blocks[blocks.length - 1];
      const level = line.listLevel
        ? (Math.min(3, line.listLevel) as 1 | 2 | 3)
        : /^[a-z]\.$/.test(itemMarker) && previous?.type === 'list_item'
          ? 2
          : 1;
      // A marker drawn by CSS is styled as its pseudo-element is; a printed one as its own text.
      const markerMarks = line.cssMarker ? line.markerMarks : marksOver(spans, 0, prefix![1]!.length);
      blocks.push({
        ...nextBase(),
        type: 'list_item',
        level,
        marker: itemMarker,
        ...(markerMarks?.length && { markerMarks }),
        text: text.slice(skip),
        spans: slice(spans, skip),
        provenance: {
          markerSource:
            line.renderedMarkerPath && line.cssMarker
              ? 'css_counter'
              : line.cssMarker
                ? 'computed_style'
                : 'dom_text',
        },
      });
      rawLines.push(line.cssMarker ? line.cssMarker + ' ' + line.raw : line.raw);
      continue;
    }
    if (line.markerMissing)
      blocks.push({
        ...nextBase(),
        type: 'gap',
        reason: 'extraction_unsupported_node',
        detail:
          'A displayed list marker was unavailable as DOM text or literal computed content. The item text follows.',
      });
    const title = titled(text, spans);
    if (/^(?:Informational Note|Exception)\b/i.test(text))
      blocks.push({
        ...nextBase(),
        type: 'note',
        kind: /^Exception\b/i.test(text) ? 'exception' : 'informational_note',
        text,
        spans,
      });
    else if (title) blocks.push({ ...nextBase(), type: 'paragraph', variant: 'titled', ...title });
    else
      blocks.push({
        ...nextBase(),
        type: 'paragraph',
        variant: line.indent ? 'continuation' : 'body',
        text,
        spans,
      });
    rawLines.push(line.raw);
  }
  if (!firstMarker || rawLines.length < (located ? 1 : 2))
    mismatch('The selection must include the complete heading and section body.');
  let boundaryConfirmed: boolean;
  if (located) boundaryConfirmed = !!data.boundary?.confirmed;
  else {
    // The next peer must be both the next semantic heading and the first visible text after the selection.
    const next = data.followingHeading,
      nextMarker = next && markerMatch(next)?.groups?.marker;
    const peer =
      nextMarker &&
      (scope.kind === 'chapter'
        ? /^(?:Chapter|Appendix|Annex)\s+/i.test(nextMarker)
        : scope.kind === 'article'
          ? /^(?:Chapter|Article)\s+/i.test(nextMarker)
          : scope.kind === 'subsection' &&
              /^\([A-Z]\)$/.test(firstMarker) &&
              /^\([A-Z]\)$/.test(nextMarker)
            ? true
            : /^(?:[A-Za-z]?|[A-Z]{2,4})\d+\./.test(canonicalMarker(nextMarker)) &&
              !canonicalMarker(nextMarker).startsWith(canonical + '.') &&
              !canonicalMarker(nextMarker).startsWith(canonical + '('));
    boundaryConfirmed = Boolean(peer && data.nextText && next?.startsWith(data.nextText));
  }
  if (!boundaryConfirmed)
    blocks.push({
      ...nextBase(),
      type: 'gap',
      reason: 'not_visible',
      detail:
        'The end of the section could not be independently confirmed against the next printed heading. Compare the captured range with the source.',
    });
  let kept = blocks,
    baseline = rawLines;
  if (scope.kind === 'custom') {
    if (!scope.reason.trim()) mismatch('Give a reason for the partial scope.');
    const include = new Set(scope.includeBlockIds);
    if (
      !include.has(blocks.find((b) => b.type === 'heading')!.id) ||
      [...include].some((id) => !blocks.some((b) => b.id === id))
    )
      mismatch('The selected block IDs do not identify this source range and its heading.');
    kept = [];
    baseline = [];
    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i]!,
        a = block.domRef!.index,
        b = blocks[i + 1]?.domRef?.index ?? rawLines.length;
      if (include.has(block.id) || block.type === 'gap') {
        kept.push(block);
        baseline.push(...rawLines.slice(a, b));
      } else
        kept.push({
          id: block.id,
          depth: block.depth,
          type: 'gap',
          reason: 'skipped_by_request',
          detail: scope.reason,
        });
    }
  }
  const hints = located
    ? [...new Set((data.signals ?? []).map((s) => s.replace(/:\d+$/, '')))].filter(
        (s) => s in reviewHints,
      )
    : ['user_selected_section_boundary'];
  const tree = validateTree({
    schemaVersion: 1,
    blocks: kept,
    meta: {
      codeTitle: data.title,
      headerLine: headerLine(data.title, data.chapter, data.article, source.chapter),
      chapterLabel: data.chapter,
      articleLabel: data.article,
      jurisdiction: source.jurisdiction,
      codeId: source.codeId,
      edition: target.edition,
      targetCanonical: canonical,
      scope,
      sourceUrl: source.sourceUrl,
      pulledAt: new Date().toISOString(),
      adoptionBannerRaw: data.adoption,
      extractorVersion,
      heuristicsUsed: hints,
    },
  });
  return {
    tree,
    rawLines: baseline,
    boundaryConfirmed,
    note: [note, editionNote].filter(Boolean).join(' ') || undefined,
    narrowedSection,
    outline: data.outline,
    adoptionTable,
    anchors,
  };
}
export type { VisibleLine };
