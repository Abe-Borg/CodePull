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
        ').',
    );
    this.name = 'VerificationError';
  }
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

function expectedDocument(tree: SectionTree, includeAdoptionTable: boolean): string {
  return normalizeForCompare(
    [
      tree.meta.headerLine,
      ...exportBlocks(tree, includeAdoptionTable).flatMap((b: Block) =>
        b.type === 'gap' ? ['· · ·'] : flattenBlock(b),
      ),
    ].join(' '),
  );
}
const pictures = (tree: SectionTree, includeAdoptionTable: boolean) =>
  exportBlocks(tree, includeAdoptionTable).filter((b) => b.type === 'image').length;
function checkText(actual: string, expected: string) {
  const normalized = normalizeForCompare(actual);
  if (normalized === expected) return { ok: true };
  let offset = 0;
  while (offset < normalized.length && normalized[offset] === expected[offset]) offset++;
  // Keep source text out of logs/reports. The mismatch points back into the source by offset.
  return {
    ok: false,
    details: {
      firstDifferentCharacter: offset,
      actualCharacters: normalized.length,
      expectedCharacters: expected.length,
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

export async function verifyPdf(bytes: Buffer, tree: SectionTree, includeAdoptionTable = false) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, verbosity: 0 });
  const pdf = await task.promise;
  const pages: string[][] = [];
  let footerOk = true,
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
      if (normalizeForCompare(footer) !== String(number)) footerOk = false;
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
    for (const [index, lines] of pages.entries()) {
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
    const result = checkText(actual, expected);
    const images = pictures(tree, includeAdoptionTable);
    const imagesOk = painted === images;
    return {
      ok: footerOk && result.ok && imagesOk,
      details: {
        ...result.details,
        footerOk,
        ...((images || !imagesOk) && { images, imagesPrinted: painted }),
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
  return {
    ok: text.ok && drawn === images,
    ...((!text.ok || drawn !== images) && {
      details: { ...text.details, ...((images || drawn) && { images, imagesPlaced: drawn }) },
    }),
    paragraphCount: paragraphs.length,
  };
}
