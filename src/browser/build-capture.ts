import {
  normalizeForCompare,
  sectionMarker,
  validateTree,
  type Block,
  type Span,
} from '../document/tree';
import type { DomCapture } from './dom';
import { ADAPTER_VERSION, BlockedError, parseViewerURL } from './policy';
import type { CaptureTarget, SourceCapture } from './adapter';
export type { CaptureTarget } from './adapter';
const markerPattern =
  /^(?<prefix>(?:\[[A-Za-z]+\]\s+)*)(?<marker>(?:(?:Section|Article|Chapter|§)\s+)?(?:[A-Za-z]*\d+[A-Za-z]?(?:[.-]\d+[A-Za-z]?)*(?:\([\w]+\))*|\([\w]+\)|[a-z]\.))(?=\s|$)\s*/i;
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
function after(spans: Span[], prefix: number) {
  return spans
    .filter((s) => s.end > prefix)
    .map((s) => ({ ...s, start: Math.max(0, s.start - prefix), end: s.end - prefix }));
}
function mismatch(message: string): never {
  throw new BlockedError('layout_changed', message);
}

export function buildCapture(url: string, target: CaptureTarget, data: DomCapture): SourceCapture {
  const source = parseViewerURL(url);
  if (!source || source.jurisdiction !== target.jurisdiction || source.codeId !== target.codeId)
    mismatch(
      'The open viewer belongs to a different code or jurisdiction. Open the source listed for this request.',
    );
  if (
    !target.edition.trim() ||
    !new RegExp(
      '(?:^|[^0-9])' + target.edition.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:$|[^0-9])',
    ).test(data.title)
  )
    mismatch('The displayed code title does not match the requested edition.');
  if (
    target.textBasis === 'model_via_unamended_page' &&
    !/^Adopts Without Amendments\b/i.test(data.adoption ?? '')
  )
    mismatch('The open page does not display the required unamended adoption banner.');
  if (normalizeForCompare(data.selection) !== normalizeForCompare(data.coverage.join(' ')))
    mismatch(
      'The visible selection and the DOM capture differ. Select the complete code section without surrounding controls.',
    );
  const scope = target.scope ?? { kind: 'section' };
  const canonical = sectionMarker(target.section);
  const blocks: Block[] = [];
  const rawLines: string[] = [];
  let depth = 0,
    firstMarker = '',
    firstTextSeen = false;
  const nextBase = () => ({
    id: 'b' + String(blocks.length + 1).padStart(4, '0'),
    depth,
    domRef: { index: rawLines.length },
  });
  for (const line of data.lines) {
    if (line.kind === 'gap') {
      blocks.push({
        ...nextBase(),
        type: 'gap',
        reason: line.figure ? 'figure_not_captured' : 'extraction_unsupported_node',
        detail: line.detail,
      });
      continue;
    }
    if (line.kind === 'table') {
      if (line.caption && /^Adopting Agenc(?:y|ies)\b/i.test(line.caption))
        mismatch(
          'The selected range includes the adopting-agency table. Select only the requested code body.',
        );
      blocks.push({
        ...nextBase(),
        type: 'table',
        caption: line.caption,
        header: line.header,
        rows: line.rows,
        provenance2: 'code_table',
      });
      rawLines.push(...line.raw);
      continue;
    }
    const text = line.text,
      spans = markSource(text, line.spans);
    const match = markerPattern.exec(text);
    const marker = match?.groups?.marker;
    const first = !firstTextSeen;
    firstTextSeen = true;
    if (first && !marker) mismatch('Start the selection with the printed section number and heading.');
    if (first && marker) {
      const scopedMarker =
        scope.kind === 'article'
          ? marker.replace(/^Article\s+/i, '')
          : scope.kind === 'chapter'
            ? marker.replace(/^Chapter\s+/i, '')
            : marker;
      if (scope.kind === 'article' && !/^Article\s+/i.test(marker))
        mismatch('Begin the selection at the printed article heading.');
      if (scope.kind === 'chapter' && !/^Chapter\s+/i.test(marker))
        mismatch('Begin the selection at the printed chapter heading.');
      firstMarker = sectionMarker(scopedMarker);
      const sub =
        scope.kind === 'subsection' &&
        firstMarker === sectionMarker(scope.marker) &&
        sectionMarker(data.parentSection ?? '') + firstMarker === canonical;
      if (firstMarker !== canonical && !sub)
        mismatch(
          'The selected heading does not identify the requested section. Include the printed number at the start.',
        );
    }
    if (marker && (first || line.heading) && !line.listLevel) {
      const current = sectionMarker(marker);
      if (
        !first &&
        (/^Chapter\s+/i.test(marker) || (scope.kind !== 'chapter' && /^Article\s+/i.test(marker)))
      )
        mismatch('The selection extends into the next article or chapter. End before its heading.');
      if (
        !first &&
        /^[A-Za-z]?\d+\./.test(current) &&
        !current.startsWith(canonical + '.') &&
        !current.startsWith(canonical + '(') &&
        scope.kind !== 'article' &&
        scope.kind !== 'chapter'
      )
        mismatch('The selection extends into another numbered section. End before its heading.');
      if (
        !first &&
        scope.kind === 'subsection' &&
        /^\([A-Z]\)$/.test(current) &&
        /^\([A-Z]\)$/.test(firstMarker)
      )
        mismatch('The selection includes another subsection.');
      if (!first) {
        const desired = /^\([A-Z]\)$/.test(marker)
          ? 1
          : /^\(\d+\)$/.test(marker)
            ? 2
            : /^\([a-z]\)$/.test(marker)
              ? 3
              : Math.max(1, current.split('.').length - canonical.split('.').length);
        depth = Math.min(desired, depth + 1);
      }
      blocks.push({
        ...nextBase(),
        type: 'heading',
        marker,
        prefixTags: match!.groups!.prefix?.trim().split(/\s+/).filter(Boolean),
        text: text.slice(match![0].length),
        spans: after(spans, match![0].length),
        provenance: { markerSource: 'dom_text' },
      });
      rawLines.push(line.raw);
    } else if (line.listLevel && (line.cssMarker || /^(\([\w]+\)|[\w]+[.)]|[•◦▪])\s+/.test(text))) {
      const prefix = line.cssMarker ? undefined : /^(\([\w]+\)|[\w]+[.)]|[•◦▪])\s+/.exec(text)!;
      const skip = prefix?.[0].length ?? 0;
      blocks.push({
        ...nextBase(),
        type: 'list_item',
        level: Math.min(3, line.listLevel) as 1 | 2 | 3,
        marker: line.cssMarker ?? prefix![1]!,
        text: text.slice(skip),
        spans: after(spans, skip),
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
    } else {
      if (line.markerMissing)
        blocks.push({
          ...nextBase(),
          type: 'gap',
          reason: 'extraction_unsupported_node',
          detail:
            'A displayed list marker was unavailable as DOM text or literal computed content. The item text follows.',
        });
      if (/^(?:Informational Note|Exception)\b/i.test(text))
        blocks.push({
          ...nextBase(),
          type: 'note',
          kind: /^Exception\b/i.test(text) ? 'exception' : 'informational_note',
          text,
          spans,
        });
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
  }
  if (!firstMarker || rawLines.length < 2)
    mismatch('The selection must include the complete heading and section body.');
  // The next peer must be both the next semantic heading and the first visible text after the selection.
  const next = data.followingHeading,
    nextMarker = next && markerPattern.exec(next)?.groups?.marker;
  const peer =
    nextMarker &&
    (scope.kind === 'chapter'
      ? /^Chapter\s+/i.test(nextMarker)
      : scope.kind === 'article'
        ? /^(?:Chapter|Article)\s+/i.test(nextMarker)
        : scope.kind === 'subsection' &&
            /^\([A-Z]\)$/.test(firstMarker) &&
            /^\([A-Z]\)$/.test(nextMarker)
          ? true
          : /^[A-Za-z]?\d+\./.test(nextMarker) &&
            !sectionMarker(nextMarker).startsWith(canonical + '.') &&
            !sectionMarker(nextMarker).startsWith(canonical + '('));
  const boundaryConfirmed = Boolean(peer && data.nextText && next?.startsWith(data.nextText));
  if (!boundaryConfirmed)
    blocks.push({
      ...nextBase(),
      type: 'gap',
      reason: 'not_visible',
      detail:
        'The end of the section could not be independently confirmed against the next printed heading. Compare the selected range with the source.',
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
  const tree = validateTree({
    schemaVersion: 1,
    blocks: kept,
    meta: {
      codeTitle: data.title,
      headerLine: [data.title, data.chapter, data.article].filter(Boolean).join(' · '),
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
      extractorVersion: ADAPTER_VERSION,
      heuristicsUsed: ['user_selected_section_boundary'],
    },
  });
  return { tree, rawLines: baseline, boundaryConfirmed };
}
