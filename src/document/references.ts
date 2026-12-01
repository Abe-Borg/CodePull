import { type SectionTree, type Span, sectionMarker } from './tree';

export interface CrossReference {
  raw: string;
  kind: 'section' | 'extract' | 'external';
  canonical?: string;
  sameCode: boolean;
  blockId: string;
  offset: number;
  context: string;
}

/** Include appendix and nested paragraph designations without folding the case of lower-level markers. */
const numbered = '(?:[A-Z]\\.)?[A-Z]?\\d+(?:\\.\\d+[A-Z]?)+(?:\\([a-z0-9]+\\))*';
const citations = new RegExp(
  '(?:\\b(?:Sections?|§)\\s+)?(?<number>' +
    numbered +
    ')(?:\\s+(?:through|to)\\s+(?:' +
    numbered +
    '|\\([a-z0-9]+\\)))?',
  'gi',
);
const standards = /\b(?:NFPA|ASTM|ANSI|IEEE|ASHRAE|UL|ASME|ISO)\s+[A-Z]?\d+(?:[.-]\d+)*\b/gi;
/**
 * A federal regulation, such as 29 CFR 1910.1000 or 49 C.F.R. Part 172.101, and the bare numbers
 * listed after it ("29 CFR 1910.1000 and 1910.1200"). Its numbers are never sections of the code.
 */
const regulations =
  /\b\d+\s*C\.?F\.?R\.?\s*(?:(?:Parts?|Subparts?|Sections?)\s+|§+\s*)?\d+(?:\.\d+)*(?:\([a-z0-9]+\))*(?:\s*(?:,|,?\s*and|,?\s*or|through|to)\s+\d+(?:\.\d+)+(?:\([a-z0-9]+\))*)*/gi;

function linkInSameBook(href: string | undefined, source: string): boolean {
  if (!href) return false;
  try {
    const base = new URL(source),
      link = new URL(href, base);
    return (
      base.protocol === 'https:' &&
      base.origin === link.origin &&
      link.pathname.split('/').slice(0, 4).join('/') === base.pathname.split('/').slice(0, 4).join('/')
    );
  } catch {
    return false;
  }
}

export function findCrossReferences(tree: SectionTree): CrossReference[] {
  const refs: CrossReference[] = [];
  for (const b of tree.blocks) {
    const fragments = b.type === 'table' ? [...b.header, ...b.rows].flat() : 'text' in b ? [b] : [];
    let base = 0;
    for (const part of fragments) {
      const text = part.text;
      const occupied: { start: number; end: number }[] = [];
      const add = (
        start: number,
        end: number,
        kind: CrossReference['kind'],
        sameCode: boolean,
        canonical?: string,
      ) => {
        if (occupied.some((range) => start < range.end && end > range.start)) return;
        occupied.push({ start, end });
        if (sameCode && canonical === tree.meta.targetCanonical) return;
        refs.push({
          raw: text.slice(start, end),
          kind,
          canonical,
          sameCode,
          blockId: b.id,
          offset: base + start,
          context: text.slice(Math.max(0, start - 80), Math.min(text.length, end + 80)),
        });
      };
      for (const m of text.matchAll(/\[\d+:[^\]\n]+\]/g))
        add(m.index, m.index + m[0].length, 'extract', false);
      for (const m of text.matchAll(standards)) add(m.index, m.index + m[0].length, 'external', false);
      for (const m of text.matchAll(regulations)) add(m.index, m.index + m[0].length, 'external', false);
      for (const s of part.spans ?? ([] as Span[])) {
        if (!s.marks.includes('xref_section')) continue;
        const raw = text.slice(s.start, s.end).trim();
        const target = new RegExp('^(?:Section\\s+|§\\s*)?(' + numbered + ')$', 'i').exec(raw)?.[1];
        if (target)
          add(
            s.start,
            s.end,
            'section',
            linkInSameBook(s.href, tree.meta.sourceUrl),
            sectionMarker(target),
          );
      }
      for (const m of text.matchAll(citations)) {
        const section = m.groups!.number!;
        const end = m.index + m[0].length;
        if (/[\w.]/.test(text.charAt(m.index - 1)) || /[a-z0-9]/i.test(text.charAt(end))) continue;
        const left = text.slice(0, m.index);
        const right = text.slice(end);
        const sentenceEnd = right.search(/[.!?](?:\s|$)/);
        const attribution = sentenceEnd === -1 ? right : right.slice(0, sentenceEnd);
        const external =
          /\b(?:from|of|in|per)\s+(?:the\s+)?(?:NFPA|ASTM|ANSI|IEEE|ASHRAE|UL|ASME|ISO)\b/i.test(
            attribution,
          ) ||
          /\b(?:NFPA|ASTM|ANSI|IEEE|ASHRAE|UL|ASME|ISO)\s+[A-Z]?\d+(?:[.-]\d+)*\s*[,;:]?\s*(?:sections?\s*)?$/i.test(
            left,
          );
        // Unlabelled decimal quantities (e.g. 4.25 in.) are not actionable same-book citations.
        if (
          !/\(|\bsection|§/i.test(m[0]) &&
          !/^\d{3,}\./.test(section) &&
          !/^(?:[A-Z]\.)?\d+(?:\.\d+){2,}/i.test(section)
        )
          continue;
        if (/^\s*(?:%|°|in(?:ches)?\.?\b|mm\b|ft\b|feet\b|kW\b|volts?\b|amperes?\b)/i.test(right))
          continue;
        add(m.index, end, 'section', !external, sectionMarker(section));
      }
      for (const m of text.matchAll(/\bArticle\s+(\d+[A-Z]?)\b/gi))
        add(m.index, m.index + m[0].length, 'section', true, m[1]);
      base += text.length + 1;
    }
  }
  return refs.sort((a, b) => (a.blockId === b.blockId ? a.offset - b.offset : 0));
}
