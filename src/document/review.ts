import type { Check } from '../shared/bridge';
import { flattenBlock, type Block, type SectionTree } from './tree';
import { reviewHints } from './hints';
import type { VerifyReport } from './verify';

const names: Record<string, string> = {
  V1: 'Captured text matches the source',
  V2: 'PDF text and page numbers',
  V3: 'Word document text',
  V4: 'Section structure',
  V5: 'Requested code and edition',
  V6: 'Source and capture details',
  V7: 'Capture assumptions and omissions',
  V8: 'Site controls excluded',
  V9: 'Source pictures for review',
  heading_without_body: 'Heading without body text',
  marker_sequence: 'Heading numbering',
  boundary_unconfirmed: 'Section ending',
  heuristic: 'Source assumptions',
  reconstructed: 'Reconstructed formatting',
  skipped_by_request: 'Intentionally omitted material',
  not_visible: 'Section boundary or unavailable content',
  figure_not_captured: 'Missing figure',
  table_not_parsed: 'Missing table',
  extraction_unsupported_node: 'Unsupported source content',
};
const genericMissingMarker =
  'A displayed list marker was unavailable as DOM text or literal computed content. The item text follows.';

function excerpt(block?: Block) {
  if (!block) return '';
  const text = flattenBlock(block).join(' ').replace(/\s+/g, ' ').trim();
  return text.length > 90 ? text.slice(0, 89).trimEnd() + '…' : text;
}

/** Project current and historical reports into the human-readable viewer and bundle. */
export function describeVerification(tree: SectionTree, report: VerifyReport) {
  const pictures = report.stats.images ?? 0;
  const kept = pictures
    ? ` ${pictures} ${pictures === 1 ? 'figure or equation' : 'figures and equations'} printed as captured pictures.`
    : '';
  const checks: Check[] = Object.entries(report.checks).map(([id, check]) => {
    let detail = '';
    const pictures = id === 'V9' ? (check.details as { flagged?: number; kept?: number }) : undefined;
    if (id === 'V9' && pictures?.flagged)
      detail = pictures.kept
        ? `${pictures.kept} of ${pictures.flagged} flagged ${pictures.flagged === 1 ? 'block has' : 'blocks have'} a picture of the source beside it in the viewer.`
        : 'The account window did not draw the source, so no picture of it could be kept.';
    else if (check.skipped)
      detail = id === 'V9' ? 'No source screenshot was recorded.' : 'This document was not checked.';
    else if (!check.ok)
      detail = 'The recorded check failed. Compare the capture with the source before use.';
    else if (id === 'V1') detail = `${report.stats.rawLines} source lines compared.`;
    else if (id === 'V2')
      detail =
        `${report.stats.pdfPages} PDF ${report.stats.pdfPages === 1 ? 'page' : 'pages'} checked.` + kept;
    else if (id === 'V3' && report.stats.docxParagraphs !== undefined)
      detail = `${report.stats.docxParagraphs} paragraphs checked.` + kept;
    return {
      id,
      label: names[id] ?? id,
      status: check.skipped ? 'skipped' : check.ok ? 'pass' : 'fail',
      detail,
    };
  });
  const gaps: string[] = [];
  const groups = new Map<string, Check & { count: number; locations: string[] }>();
  const headings: string[] = [];
  const positions = new Map<string, { index: number; heading: string }>();
  tree.blocks.forEach((b, index) => {
    if (b.type === 'heading') {
      headings.length = Math.min(b.depth, headings.length);
      headings[b.depth] = b.marker;
    }
    positions.set(b.id, { index, heading: headings.join('') });
  });
  const gapDiagnostics = new Map<string, Set<string>>();
  function add(code: string, message: string, blockId?: string, gap = false) {
    const at = blockId ? positions.get(blockId) : undefined;
    const block = at ? tree.blocks[at.index] : undefined;
    const next = at ? tree.blocks[at.index + 1] : undefined;
    if (
      code === 'heading_without_body' &&
      block?.type === 'heading' &&
      next?.type === 'heading' &&
      next.depth > block.depth
    )
      return;
    const missingMarker = code === 'extraction_unsupported_node' && /list marker/i.test(message);
    const label = missingMarker
      ? 'Missing list numbers or bullets'
      : (names[code] ?? code.replace(/_/g, ' '));
    let detail = message;
    if (missingMarker) detail = 'Compare the printed label before each listed clause with the source.';
    if (code === 'heuristic' && reviewHints[message]) detail = reviewHints[message];
    const key = JSON.stringify([code, detail, gap]);
    let check = groups.get(key);
    if (!check) {
      check = {
        id: code + '-' + groups.size,
        label,
        status: 'warning',
        detail,
        count: 0,
        locations: [],
        gap,
      };
      groups.set(key, check);
    }
    check.count++;
    if (at) {
      // A marker gap precedes its clause in the capture. With consecutive gaps or
      // other omissions we have no evidence that a neighboring clause owns the gap.
      const clauseFollows =
        missingMarker &&
        next?.type === 'paragraph' &&
        tree.blocks[at.index - 1]?.type !== 'gap' &&
        (!block?.domRef || !next.domRef || block.domRef.index === next.domRef.index);
      const fragment = excerpt(gap ? (clauseFollows ? next : undefined) : block);
      const diagnostics = blockId ? [...(gapDiagnostics.get(blockId) ?? [])] : [];
      if (missingMarker && message !== genericMissingMarker) diagnostics.unshift(message);
      const location = [
        '§ ' + (at.heading || tree.meta.targetCanonical),
        fragment ? '“' + fragment + '”' : 'capture block ' + (at.index + 1),
        ...new Set(diagnostics.filter((d) => d !== detail && d !== genericMissingMarker)),
      ]
        .filter(Boolean)
        .join(' · ');
      check.locations.push(location);
      if (gap) gaps.push([label, location, detail].join(' — '));
    }
  }
  for (const warning of report.warnings) {
    const at = warning.blockId ? positions.get(warning.blockId) : undefined;
    if (at && tree.blocks[at.index]?.type === 'gap' && warning.blockId) {
      const messages = gapDiagnostics.get(warning.blockId) ?? new Set<string>();
      messages.add(warning.message);
      gapDiagnostics.set(warning.blockId, messages);
      continue;
    }
    add(warning.code, warning.message, warning.blockId);
  }
  for (const b of tree.blocks) {
    if (b.type === 'gap') {
      const savedMessage = gapDiagnostics.get(b.id)?.values().next().value;
      add(b.reason, b.detail || savedMessage || names[b.reason]!, b.id, true);
    }
  }
  checks.push(...groups.values());
  return { checks, gaps };
}
