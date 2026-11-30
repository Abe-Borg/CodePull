import { readFileSync } from 'node:fs';
import {
  type Block,
  type Mark,
  type SectionTree,
  type Span,
  segments,
  exportBlocks,
  printed,
} from './tree';

export function escapeHtml(s: string): string {
  return s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
}
/**
 * Code text for the print page: escaped, without the characters that print nothing. A tree read
 * before the reader left them out may still hold a soft hyphen, which would print as a hyphen
 * at the end of a line.
 */
const shown = (s: string) => escapeHtml(printed(s));
/**
 * The tallest a picture prints, in CSS pixels: a little under the 9.2 inches between the top and
 * bottom margins of a Letter page. A taller one would be cut across two pages.
 */
export const PICTURE_MAX_HEIGHT = 860;
/**
 * How much smaller than on the page a picture prints so that all of it fits on one page: 1 for
 * any picture no taller than a page.
 */
export function pictureScale(height: number): number {
  return Math.min(1, PICTURE_MAX_HEIGHT / height);
}
const tags: Partial<Record<Mark, string>> = { i: 'i', b: 'b', sup: 'sup', sub: 'sub' };
const order: Mark[] = ['i', 'b', 'sup', 'sub'];
/** Wrap already escaped HTML in the tags for the formatting marks it carries. */
function wrap(html: string, marks: readonly Mark[] = []): string {
  return order
    .filter((m) => marks.includes(m))
    .reduce((out, m) => '<' + tags[m] + '>' + out + '</' + tags[m] + '>', html);
}
/**
 * The text as runs of printed formatting. Neighbouring runs that print the same, such as an
 * italic phrase that is partly a link, are one run.
 */
export function printedRuns(text: string, spans: Span[]): { text: string; marks: Mark[] }[] {
  const runs: { text: string; marks: Mark[] }[] = [];
  for (const s of segments(text, spans)) {
    const marks = order.filter((m) => s.marks.includes(m));
    const last = runs[runs.length - 1];
    if (last && last.marks.join() === marks.join()) last.text += s.text;
    else runs.push({ text: s.text, marks });
  }
  return runs;
}
function styled(text: string, spans: Span[]): string {
  return printedRuns(text, spans)
    .map((r) => wrap(shown(r.text), r.marks))
    .join('');
}

/** The pictures of a tree's image blocks, by sha256. */
export type TreeImages = Readonly<Record<string, Buffer>>;

function blockHtml(b: Block, images?: TreeImages): string {
  switch (b.type) {
    case 'heading': {
      const tag = 'h' + Math.min(4, b.depth + 2);
      const tagsBefore = b.prefixTags?.length ? shown(b.prefixTags.join(' ')) + ' ' : '';
      return (
        '<' +
        tag +
        '>' +
        tagsBefore +
        wrap(shown(b.marker), b.markerMarks) +
        ' ' +
        styled(b.text, b.spans) +
        '</' +
        tag +
        '>'
      );
    }
    case 'paragraph': {
      const prefix =
        b.variant === 'titled'
          ? wrap(shown(b.marker!), b.markerMarks) +
            ' <i>' +
            shown(b.title!) +
            (b.titleTerminatorItalic
              ? shown(b.titleTerminator!) + '</i>'
              : '</i>' + shown(b.titleTerminator!)) +
            ' '
          : '';
      return (
        '<p class="' +
        (b.variant === 'body' ? '' : 'lp') +
        '">' +
        prefix +
        styled(b.text, b.spans) +
        '</p>'
      );
    }
    case 'note':
      return (
        '<p class="' +
        (b.kind === 'informational_note' ? 'note' : 'exc') +
        '">' +
        styled(b.text, b.spans) +
        '</p>'
      );
    case 'list_item':
      return (
        '<div class="ol level-' +
        b.level +
        '"><div>' +
        wrap(shown(b.marker), b.markerMarks) +
        '</div><div>' +
        styled(b.text, b.spans) +
        '</div></div>'
      );
    case 'gap':
      return '<div class="gap">· · ·</div>';
    case 'figure':
      return b.caption ? '<p>' + shown(b.caption) + '</p>' : '';
    case 'image': {
      const bytes = images?.[b.sha256];
      // Without its picture the block prints as a gap, which the PDF check then refuses. A
      // picture is never dropped without trace.
      if (!bytes) return '<div class="gap">· · ·</div>';
      const scale = pictureScale(b.height);
      return (
        '<div class="img"><img alt="" src="data:image/png;base64,' +
        bytes.toString('base64') +
        '" style="width:' +
        // As wide as the page shows it, unless it is taller than a page: then all of it, smaller.
        (scale < 1 ? Math.round(b.width * scale * 100) / 100 : b.width) +
        'px"></div>'
      );
    }
    case 'table': {
      const rows = (r: typeof b.rows, tag: string) =>
        r
          .map(
            (row) =>
              '<tr>' +
              row
                .map(
                  (cell) =>
                    '<' +
                    tag +
                    ' colspan="' +
                    (cell.colspan ?? 1) +
                    '" rowspan="' +
                    (cell.rowspan ?? 1) +
                    // Set across the cell as the page sets it: centred or to the right.
                    (cell.align ? '" style="text-align:' + cell.align : '') +
                    '">' +
                    styled(cell.text, cell.spans ?? []) +
                    '</' +
                    tag +
                    '>',
                )
                .join('') +
              '</tr>',
          )
          .join('');
      // Header rows are a real table head: Chromium repeats it on every page the table spans.
      return (
        '<table data-table="' +
        escapeHtml(b.id) +
        '">' +
        (b.caption ? '<caption>' + shown(b.caption) + '</caption>' : '') +
        (b.header.length ? '<thead>' + rows(b.header, 'th') + '</thead>' : '') +
        '<tbody>' +
        rows(b.rows, 'td') +
        '</tbody></table>'
      );
    }
  }
}

/**
 * A label that must not end a page alone: an "Exception(s):" line or any other lead-in that ends
 * with a colon, such as a list item that introduces the items below it. It moves with what follows.
 * An equation stays on the page of its "For SI:" form and of the "where" that explains its terms,
 * and a bare "where" stays with the first term. Only a lower-case "where" counts, as codes print
 * it there; a sentence that begins "Where" is ordinary text.
 */
export function keepsWithNext(b: Block, next?: Block): boolean {
  const text = b.type === 'note' || b.type === 'list_item' || b.type === 'paragraph' ? b.text : '';
  if (/:\s*$/.test(text)) return true;
  if (!next) return false;
  if (/^where$/.test(text.trim())) return true;
  const following =
    next.type === 'note' || next.type === 'list_item' || next.type === 'paragraph' ? next.text : '';
  return /^(?:where\b|For SI\b)/.test(following.trimStart());
}

let bundledFonts: string | undefined;
/** The fonts every CodePull document embeds, as CSS. */
export function documentFonts(): string {
  return fonts();
}
function fonts(): string {
  if (bundledFonts !== undefined) return bundledFonts;
  const rules: string[] = [];
  for (const weight of [400, 700])
    for (const style of ['normal', 'italic']) {
      const font = readFileSync(
        require.resolve(
          '@fontsource/open-sans/files/open-sans-latin-' + weight + '-' + style + '.woff2',
        ),
      );
      rules.push(
        "@font-face{font-family:'Open Sans';font-weight:" +
          weight +
          ';font-style:' +
          style +
          ';src:url(data:font/woff2;base64,' +
          font.toString('base64') +
          ") format('woff2')}",
      );
    }
  const fallback = readFileSync(require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf'));
  rules.push(
    "@font-face{font-family:'DejaVu Sans';src:url(data:font/ttf;base64," +
      fallback.toString('base64') +
      ") format('truetype')}",
  );
  return (bundledFonts = rules.join('\n'));
}

const printStyle = `
@page { size:Letter; margin:0.9in 1in; @bottom-center{content:counter(page);font:8.5pt "DejaVu Sans",sans-serif;color:#9aa} }
html{-webkit-print-color-adjust:exact;print-color-adjust:exact}
body{font:10pt/1.6 "Open Sans","DejaVu Sans",sans-serif;color:#2b2f36;hyphens:manual;overflow-wrap:break-word}
.hdr{font-size:8.5pt;color:#7a838d;border-bottom:1px solid #e3e7eb;padding-bottom:8px;margin-bottom:6px}
h2,h3,h4{break-after:avoid} h2{font-size:12.5pt;font-weight:700;margin:26px 0 8px;color:#1b1f24}
h3{font-size:10.8pt;font-weight:700;margin:18px 0 6px} h4{font-size:10.3pt;font-weight:700;margin:16px 0 6px}
p{margin:0 0 9px;orphans:2;widows:2}.lp{text-indent:14px}
sup,sub{line-height:0}
.note{font-size:9pt;color:#5b6470;background:#f5f7f9;padding:6px 10px;border-radius:4px}
.exc{margin:4px 0 10px}.ol{display:grid;grid-template-columns:minmax(30px,max-content) 1fr;margin:2px 0 6px 6px}.ol>div{padding-bottom:7px}
.ol>div:first-child{white-space:nowrap;padding-right:4px}
.level-2,.level-3{grid-template-columns:minmax(20px,max-content) 1fr;margin:0 0 4px 44px}.level-3{margin-left:64px}
.gap{color:#b5bcc4;text-align:center;letter-spacing:4px;margin:18px 0}
table{width:100%;border-collapse:collapse;margin:6px 0 12px}caption{text-align:left;font-weight:bold;break-after:avoid}
th,td{border:1px solid #bbc2c9;padding:.225em .375em;vertical-align:top;text-align:left}th{background:#eff1f4}tr{break-inside:avoid}
thead{break-after:avoid}tbody>tr:first-child{break-before:avoid}.kn{break-after:avoid}.whole{break-inside:avoid}
caption{font-size:10pt}@page wide{size:Letter landscape}.wide{page:wide}
.img{margin:6px 0 12px;break-inside:avoid}.img img{display:block;max-width:100%;height:auto}
@media screen{body{max-width:6.5in;margin:32px auto;padding:0 24px}}
`;

export function treeToHtml(
  tree: SectionTree,
  opts: {
    viewer?: boolean;
    includeAdoptionTable?: boolean;
    embedFonts?: boolean;
    images?: TreeImages;
    /** Viewer only: pictures of flagged blocks' source regions, shown beside each block. */
    crops?: Readonly<Record<string, Buffer>>;
  } = {},
): string {
  const blocks = exportBlocks(tree, opts.includeAdoptionTable);
  const body = blocks.map((b, i) => {
    const indent = (b.type === 'heading' ? Math.max(0, b.depth - 1) : b.depth) * 18;
    const attr = opts.viewer ? ' data-block-id="' + escapeHtml(b.id) + '"' : '';
    const keep = i < blocks.length - 1 && keepsWithNext(b, blocks[i + 1]) ? ' class="kn"' : '';
    const html =
      '<div' +
      attr +
      keep +
      ' style="margin-left:' +
      indent +
      'px">' +
      blockHtml(b, opts.images) +
      '</div>';
    // In the viewer a flagged block sits beside a picture of the page it came from.
    const crop = opts.viewer ? opts.crops?.[b.id] : undefined;
    return crop
      ? '<div class="review"><div class="mine">' +
          html +
          '</div><figure class="source"><img alt="The source page at this block" src="data:image/png;base64,' +
          crop.toString('base64') +
          '"><figcaption>On the source page</figcaption></figure></div>'
      : html;
  });
  const reviewStyle =
    opts.viewer && opts.crops && Object.keys(opts.crops).length
      ? '@media screen{body{max-width:10in}}.review{display:flex;gap:14px;align-items:flex-start;' +
        'border-left:3px solid #d8a13a;padding-left:8px;margin:4px 0}.review .mine{flex:1;min-width:0}' +
        '.source{flex:0 0 42%;margin:0;border:1px dashed #c9b27c;padding:4px;background:#fffdf6}' +
        '.source img{display:block;max-width:100%;height:auto}.source figcaption{font-size:8pt;color:#7a6a3c}'
      : '';
  const css = (opts.embedFonts === false ? '' : fonts()) + printStyle + reviewStyle;
  return (
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; font-src data:; img-src data:"><title>' +
    escapeHtml(tree.meta.headerLine) +
    '</title><style>' +
    css +
    '</style></head><body><div class="hdr">' +
    shown(tree.meta.headerLine) +
    '</div>' +
    body.join('') +
    '</body></html>'
  );
}
