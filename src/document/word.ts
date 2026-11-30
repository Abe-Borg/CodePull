import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  ImageRun,
  Packer,
  PageNumber,
  PageOrientation,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  type IRunOptions,
} from 'docx';
import { type Block, type Mark, type SectionTree, type Span, exportBlocks, printed } from './tree';
import { keepsWithNext, pictureScale, printedRuns, type TreeImages } from './html';
import type { DocumentLayout } from './verify';
import { stableDocx } from './stable';

const color = '2B2F36';
/** A run of code text, without the characters that print nothing (see `UNPRINTED`). */
function run(text: string, style: IRunOptions = {}): TextRun {
  return new TextRun({ text: printed(text), ...style });
}
/** Run options for formatting marks, on top of the block's own style. */
function marked(marks: readonly Mark[] = [], style: IRunOptions = {}): IRunOptions {
  return {
    ...style,
    bold: style.bold || marks.includes('b'),
    italics: style.italics || marks.includes('i'),
    superScript: marks.includes('sup'),
    subScript: marks.includes('sub'),
  };
}
function rich(text: string, spans: Span[], style: IRunOptions = {}): TextRun[] {
  return printedRuns(text, spans).map((r) => run(r.text, marked(r.marks, style)));
}
function wordBlock(
  b: Block,
  layout?: DocumentLayout,
  images?: TreeImages,
  next?: Block,
): (Paragraph | Table)[] {
  const left = b.depth * 270;
  const indent = { left };
  // A lead-in such as "Exceptions:" stays on the page of what follows it, and an equation with
  // its "For SI:" form and its "where".
  const keepNext = keepsWithNext(b, next);
  switch (b.type) {
    case 'heading': {
      const style = { bold: true, size: b.depth === 0 ? 25 : b.depth === 1 ? 22 : 21 };
      return [
        new Paragraph({
          children: [
            ...(b.prefixTags?.length ? [run(b.prefixTags.join(' ') + ' ', style)] : []),
            run(b.marker, marked(b.markerMarks, style)),
            run(' ', style),
            ...rich(b.text, b.spans, style),
          ],
          indent: { left: Math.max(0, left - 270) },
          keepNext: true,
          keepLines: true,
          spacing: {
            before: b.depth === 0 ? 390 : b.depth === 1 ? 270 : 240,
            after: b.depth === 0 ? 120 : 90,
          },
          outlineLevel: Math.min(b.depth, 8),
        }),
      ];
    }
    case 'paragraph': {
      const children =
        b.variant === 'titled'
          ? [
              run(b.marker!, marked(b.markerMarks)),
              run(' '),
              ...(b.titleTerminatorItalic
                ? [run(b.title! + b.titleTerminator!, { italics: true }), run(' ')]
                : [run(b.title!, { italics: true }), run(b.titleTerminator! + ' ')]),
            ]
          : [];
      return [
        new Paragraph({
          indent: { left, firstLine: b.variant === 'body' ? 0 : 210 },
          keepNext,
          children: [...children, ...rich(b.text, b.spans)],
        }),
      ];
    }
    case 'note': {
      if (b.kind !== 'informational_note')
        return [
          new Paragraph({
            indent,
            keepNext,
            children: rich(b.text, b.spans),
            spacing: { before: 60, after: 150 },
          }),
        ];
      return [
        new Paragraph({
          indent: { left: left + 150, right: 150 },
          keepNext,
          shading: { fill: 'F5F7F9' },
          spacing: { before: 90, after: 90 },
          children: rich(b.text, b.spans, { size: 18, color: '5B6470' }),
        }),
      ];
    }
    case 'list_item': {
      const hanging = b.level === 1 ? 450 : 300;
      const start = left + (b.level === 1 ? 90 : b.level === 2 ? 660 : 960) + hanging;
      return [
        new Paragraph({
          indent: { left: start, hanging },
          keepNext,
          tabStops: [{ type: 'left', position: start }],
          spacing: { before: 30, after: 105 },
          children: [
            run(b.marker, marked(b.markerMarks)),
            new TextRun({ children: ['\t'] }),
            ...rich(b.text, b.spans),
          ],
        }),
      ];
    }
    case 'gap':
      return [
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { before: 270, after: 270 },
          children: [run('· · ·', { color: 'B5BCC4' })],
        }),
      ];
    case 'figure':
      return b.caption ? [new Paragraph({ indent, children: [run(b.caption)] })] : [];
    case 'image': {
      const bytes = images?.[b.sha256];
      // As in the PDF: without its picture the block prints as a gap and the Word check refuses it.
      if (!bytes)
        return wordBlock({ id: b.id, depth: b.depth, type: 'gap', reason: 'figure_not_captured' });
      // Printed at the size the page shows it, made smaller only to fit between the margins and,
      // like the PDF, on one page.
      const room = 624 - left / 15;
      const scale = Math.min(1, room / b.width, pictureScale(b.height));
      return [
        new Paragraph({
          indent,
          keepLines: true,
          keepNext,
          spacing: { before: 90, after: 180 },
          children: [
            new ImageRun({
              type: 'png',
              data: bytes,
              transformation: {
                width: Math.round(b.width * scale),
                height: Math.round(b.height * scale),
              },
            }),
          ],
        }),
      ];
    }
    case 'table': {
      // A table the PDF had to set smaller is set at the same scale here (sizes in half-points).
      const fit = layout?.tables[b.id];
      const size = fit && fit.scale < 1 ? Math.max(4, Math.round(20 * fit.scale)) : undefined;
      const rowCount = b.header.length + b.rows.length;
      let rowIndex = 0;
      const row = (cells: (typeof b.rows)[number], header: boolean) => {
        // A short table stays on one page, as in the PDF: each row keeps with the next.
        const keepNext = !!fit?.whole && ++rowIndex < rowCount;
        return new TableRow({
          // Word repeats header rows at the top of every page the table spans.
          tableHeader: header,
          cantSplit: true,
          children: cells.map(
            (c) =>
              new TableCell({
                columnSpan: c.colspan,
                rowSpan: c.rowspan,
                shading: header ? { fill: 'EFF1F4' } : undefined,
                children: [
                  new Paragraph({
                    spacing: { after: 60 },
                    keepNext,
                    // Set across the cell as the page sets it: centred or to the right.
                    alignment:
                      c.align === 'center'
                        ? AlignmentType.CENTER
                        : c.align === 'right'
                          ? AlignmentType.RIGHT
                          : undefined,
                    children: rich(c.text, c.spans ?? [], { bold: header, size }),
                  }),
                ],
              }),
          ),
        });
      };
      const border = { style: BorderStyle.SINGLE, size: 4, color: 'C1C7CC' };
      return [
        ...(b.caption
          ? [new Paragraph({ children: [run(b.caption, { bold: true })], keepNext: true })]
          : []),
        new Table({
          width: { type: WidthType.PERCENTAGE, size: 100 },
          indent: { type: WidthType.DXA, size: left },
          borders: {
            top: border,
            right: border,
            bottom: border,
            left: border,
            insideHorizontal: border,
            insideVertical: border,
          },
          rows: [...b.header.map((c) => row(c, true)), ...b.rows.map((c) => row(c, false))],
        }),
      ];
    }
  }
}

export async function renderDocx(
  tree: SectionTree,
  includeAdoptionTable = false,
  layout?: DocumentLayout,
  images?: TreeImages,
): Promise<Buffer> {
  const header = new Paragraph({
    children: [run(tree.meta.headerLine, { size: 17, color: '7A838D' })],
    border: { bottom: { style: BorderStyle.SINGLE, color: 'E3E7EB', size: 4, space: 6 } },
    spacing: { after: 90 },
  });
  // A table the PDF set on a landscape page gets a landscape section of its own here.
  const groups: { landscape: boolean; children: (Paragraph | Table)[] }[] = [
    { landscape: false, children: [header] },
  ];
  const blocks = exportBlocks(tree, includeAdoptionTable);
  for (const [i, b] of blocks.entries()) {
    const landscape = b.type === 'table' && !!layout?.tables[b.id]?.landscape;
    const last = groups[groups.length - 1]!;
    const made = wordBlock(b, layout, images, blocks[i + 1]);
    if (last.landscape === landscape) last.children.push(...made);
    else groups.push({ landscape, children: made });
  }
  const doc = new Document({
    title: tree.meta.headerLine,
    creator: 'CodePull',
    styles: {
      default: {
        document: {
          run: { font: 'Open Sans', size: 20, color },
          paragraph: { spacing: { line: 384, after: 135 } },
        },
      },
    },
    sections: groups.map((group) => ({
      properties: {
        page: {
          size: {
            width: 12240,
            height: 15840,
            orientation: group.landscape ? PageOrientation.LANDSCAPE : PageOrientation.PORTRAIT,
          },
          margin: { left: 1440, right: 1440, top: 1296, bottom: 1296, footer: 520 },
        },
      },
      footers: {
        default: new Footer({
          children: [
            new Paragraph({
              alignment: AlignmentType.CENTER,
              children: [new TextRun({ children: [PageNumber.CURRENT], size: 17, color: '99AAAA' })],
            }),
          ],
        }),
      },
      children: group.children,
    })),
  });
  // The same tree gives the same bytes: the file's own times are removed.
  return stableDocx(await Packer.toBuffer(doc));
}
