import type { Cell, Span } from '../document/tree';

export interface VisibleLine {
  kind: 'text';
  text: string;
  raw: string;
  spans: Span[];
  heading: boolean;
  indent: boolean;
  listLevel: number;
  cssMarker?: string;
  renderedMarkerPath?: string;
  markerMissing?: boolean;
}
interface VisibleTable {
  kind: 'table';
  caption?: string;
  header: Cell[][];
  rows: Cell[][];
  raw: string[];
}
interface VisibleGap {
  kind: 'gap';
  detail: string;
  figure: boolean;
}
export interface DomCapture {
  lines: (VisibleLine | VisibleTable | VisibleGap)[];
  selection: string;
  coverage: string[];
  title: string;
  chapter?: string;
  article?: string;
  adoption?: string;
  parentSection?: string;
  followingHeading?: string;
  nextText?: string;
}

/** A read-only program for Chromium's isolated world. Keep all runtime dependencies inside this function. */
export function readSelection(edition: string, confirmedBanner?: string): DomCapture {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount !== 1 || selection.isCollapsed)
    throw new Error(
      'In the account browser, select from the section heading through its final paragraph, then return to CodePull.',
    );
  const range = selection.getRangeAt(0);
  const selectedText = selection.toString();
  if (selectedText.length > 2_000_000)
    throw new Error('The selection is too large. Select a single section.');
  if (!selectedText.trim()) throw new Error('The selection contains no visible text.');
  const root =
    range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
      ? (range.commonAncestorContainer as Element)
      : range.commonAncestorContainer.parentElement!;
  if (root.closest('form,input,textarea,[contenteditable=true]'))
    throw new Error('Select the code text in the viewer.');
  const lines: DomCapture['lines'] = [];
  const coverage: string[] = [];
  const headings = 'h1,h2,h3,h4,h5,h6,[role=heading]';
  const chrome =
    'script,style,noscript,template,nav,aside,footer,form,button,[role=navigation],[role=toolbar],[role=dialog],dialog';
  const normalized = (s: string) => s.replace(/\s+/gu, ' ').trim();
  const visible = (el: Element) =>
    getComputedStyle(el).display !== 'none' &&
    getComputedStyle(el).visibility === 'visible' &&
    !(el as HTMLElement).hidden;
  function inner(el: Element): string {
    return (el as HTMLElement).innerText ?? el.textContent ?? '';
  }
  function exactLeafChrome(t: string) {
    return /^(?:UpCodes Diagrams?(?: \(\d+\))?|Diagram|Terms of Service|Privacy Policy|Start Free Trial|Code Compare)$/i.test(
      normalized(t),
    );
  }
  const hasText = (node: Node) => Boolean(node.textContent?.trim());
  function completeText(el: Element, part: Range) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      if (
        !hasText(node) ||
        !node.parentElement?.getClientRects().length ||
        node.parentElement.closest(chrome)
      )
        continue;
      if (!part.intersectsNode(node)) return false;
      if (part.startContainer === node && node.data.slice(0, part.startOffset).trim()) return false;
      if (part.endContainer === node && node.data.slice(part.endOffset).trim()) return false;
    }
    return true;
  }
  const sectionPrefix = /^(?:\[[A-Z]+\]\s*)*(?:(?:Section|§)\s*)?(\d+(?:\.\d+)+(?:\([^)]+\))*)\s/i;
  const firstNode =
    range.startContainer.nodeType === Node.ELEMENT_NODE
      ? (range.startContainer.childNodes[range.startOffset] ?? range.startContainer)
      : range.startContainer;
  const firstEl =
    firstNode.nodeType === Node.ELEMENT_NODE ? (firstNode as Element) : firstNode.parentElement!;
  const headingEls = Array.from(document.querySelectorAll(headings)).filter(
    (el) => visible(el) && !el.closest(chrome),
  );
  const parentSection = headingEls
    .filter((el) => (el.compareDocumentPosition(firstEl) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0)
    .map((el) => sectionPrefix.exec(normalized(inner(el)))?.[1])
    .filter(Boolean)
    .pop();
  const following = headingEls.find((el) => range.comparePoint(el, 0) > 0 && inner(el).trim());
  let group:
    | { el: Element; first: Text; start: number; last: Text; end: number; text: string; spans: Span[] }
    | undefined;
  let nodeCount = 0;
  let firstOwner: Element | undefined, lastOwner: Element | undefined;
  const markedItems = new WeakSet<Element>();
  function elementPath(element: Element) {
    const parts: string[] = [];
    for (let el: Element | null = element; el; el = el.parentElement) {
      const parent: Element | null = el.parentElement;
      parts.unshift(
        parent ? ':nth-child(' + (Array.prototype.indexOf.call(parent.children, el) + 1) + ')' : ':root',
      );
    }
    return parts.join(' > ');
  }
  function owner(el: Element) {
    for (let ancestor: Element | null = el; ancestor; ancestor = ancestor.parentElement) {
      if (ancestor.matches(headings + ',p,li,dd,dt,blockquote,pre')) return ancestor;
      if (
        /^(block|list-item|flex|grid|table-cell|table-row|flow-root|inline-block)$/.test(
          getComputedStyle(ancestor).display,
        )
      )
        return ancestor;
    }
    return el;
  }
  function flush() {
    if (!group) return;
    const g = group;
    group = undefined;
    if (!g.text.trim()) return;
    const part = document.createRange();
    part.setStart(g.first, g.start);
    part.setEnd(g.last, g.end);
    const copy = part.cloneContents();
    copy.querySelectorAll('br').forEach((br) => br.replaceWith(' '));
    copy.querySelectorAll(chrome + ',[hidden]').forEach((el) => el.remove());
    const raw = (copy.textContent ?? '').trim();
    coverage.push(raw);
    if (exactLeafChrome(raw)) return;
    firstOwner ??= g.el;
    lastOwner = g.el;
    const skipped = g.text.length - g.text.trimStart().length;
    const text = g.text.trim();
    const spans = g.spans
      .map((s) => ({
        ...s,
        start: Math.max(0, s.start - skipped),
        end: Math.min(text.length, s.end - skipped),
      }))
      .filter((s) => s.end > s.start);
    const listOwner = g.el.closest('li');
    const li = listOwner && !markedItems.has(listOwner) ? listOwner : null;
    if (li) markedItems.add(li);
    let listLevel = 0;
    for (let el = li?.parentElement; el; el = el.parentElement) if (el.matches('ol,ul')) listLevel++;
    let cssMarker: string | undefined;
    let renderedMarkerPath: string | undefined;
    if (li) {
      for (const pseudo of ['::marker', '::before']) {
        const content = getComputedStyle(li, pseudo).content;
        const literal = /^["']([^"'\\]{1,18})["']$/.exec(content)?.[1]?.trim();
        if (literal) {
          cssMarker = literal;
          break;
        }
      }
      if (!cssMarker && !/^(?:\([\w]+\)|[A-Za-z\d]+[.)]|[•◦▪])\s/u.test(text)) {
        // Chromium resolves counters, reversed lists, explicit values and custom counter styles
        // during layout. CSSOM returns their expressions rather than the printed characters.
        const marker = getComputedStyle(li, '::marker');
        const before = getComputedStyle(li, '::before');
        if (
          getComputedStyle(li).listStyleImage === 'none' &&
          ![marker, before].some((pseudo) => /url\(|\s\/\s/i.test(pseudo.content))
        )
          renderedMarkerPath = elementPath(li);
      }
    }
    const style = getComputedStyle(g.el);
    const fullBold =
      spans.filter((s) => s.marks.includes('b')).reduce((n, s) => n + s.end - s.start, 0) >=
      text.length - 1;
    lines.push({
      kind: 'text',
      text,
      raw,
      spans,
      heading: g.el.matches(headings) || (fullBold && text.length < 250),
      indent: parseFloat(style.textIndent) > 0,
      listLevel: Math.min(listLevel, 3),
      cssMarker,
      renderedMarkerPath,
      markerMissing: Boolean(li && !cssMarker && !/^(?:\([\w]+\)|[A-Za-z\d]+[.)]|[•◦▪])\s/u.test(text)),
    });
  }
  function visit(node: Node) {
    if (++nodeCount > 100_000 || lines.length > 20_000)
      throw new Error('The selected section exceeds the capture limit.');
    if (!range.intersectsNode(node)) return;
    if (node instanceof Element) {
      if (!visible(node)) return;
      if (node.matches(chrome)) {
        flush();
        if (!node.matches('script,style,template,noscript')) coverage.push(inner(node));
        return;
      }
      if (
        !node.matches('li,ol,ul') &&
        ['::before', '::after'].some((pseudo) => {
          const content = getComputedStyle(node, pseudo).content;
          return content && !['none', 'normal', '""', "''"].includes(content);
        })
      ) {
        flush();
        lines.push({
          kind: 'gap',
          figure: false,
          detail:
            'The source uses generated CSS content here. Compare its visible labels with the selected text.',
        });
      }
      if (node.matches('canvas,img,svg,video,iframe,object,embed,math')) {
        flush();
        const label = node.localName;
        lines.push({
          kind: 'gap',
          figure: ['svg', 'img', 'canvas', 'video'].includes(label),
          detail: 'A visible ' + label + ' element requires comparison with the source.',
        });
        coverage.push(inner(node));
        return;
      }
      if (node instanceof HTMLTableElement) {
        flush();
        if (!completeText(node, range)) throw new Error('Include the entire table in the selection.');
        if (node.querySelector('table,svg,img,canvas,math'))
          throw new Error(
            'This table contains nested or graphical content that requires a separate source capture.',
          );
        const table: VisibleTable = { kind: 'table', header: [], rows: [], raw: [] };
        if (node.caption && visible(node.caption)) {
          table.caption = inner(node.caption).trim();
          if (table.caption) table.raw.push(table.caption);
        }
        for (const row of Array.from(node.rows).filter(visible)) {
          const cells = Array.from(row.cells).filter(visible);
          const values = cells.map((c) => ({
            text: inner(c).trim(),
            colspan: c.colSpan || 1,
            rowspan: c.rowSpan || 1,
          }));
          (row.parentElement?.tagName === 'THEAD' ? table.header : table.rows).push(values);
          table.raw.push(cells.map((c) => inner(c)).join(' '));
        }
        coverage.push(...table.raw);
        lines.push(table);
        return;
      }
      if (node.matches('br')) {
        if (group) group.text += ' ';
        return;
      }
      node.childNodes.forEach(visit);
      return;
    }
    if (!(node instanceof Text) || !node.parentElement || !node.parentElement.getClientRects().length)
      return;
    const el = node.parentElement,
      block = owner(el);
    const start = range.startContainer === node ? range.startOffset : 0;
    const end = range.endContainer === node ? range.endOffset : node.length;
    const value = node.data.slice(start, end);
    if (!value) return;
    if (group?.el !== block) flush();
    if (!group) group = { el: block, first: node, start, last: node, end, text: '', spans: [] };
    const offset = group.text.length;
    group.text += value;
    group.last = node;
    group.end = end;
    const style = getComputedStyle(el),
      marks: Span['marks'] = [];
    if (/italic|oblique/.test(style.fontStyle)) marks.push('i');
    if (parseInt(style.fontWeight, 10) >= 600 || style.fontWeight === 'bold') marks.push('b');
    if (el.closest('sup')) marks.push('sup');
    if (el.closest('sub')) marks.push('sub');
    const link = el.closest('a[href]') as HTMLAnchorElement | null;
    let href: string | undefined;
    if (link) {
      const url = new URL(link.href, location.href);
      if (
        url.origin === location.origin &&
        url.pathname.startsWith('/viewer/') &&
        /^#\d/.test(url.hash)
      ) {
        marks.push('xref_section');
        href = url.origin + url.pathname + url.hash;
      }
    }
    if (marks.length) group.spans.push({ start: offset, end: offset + value.length, marks, href });
  }
  visit(root);
  flush();
  for (const el of [firstOwner, lastOwner]) {
    if (el?.matches(headings + ',p,li') && !completeText(el, range))
      throw new Error(
        'The selection cuts through a heading, paragraph, or list item. Include the complete block.',
      );
  }
  const controls = Array.from(document.querySelectorAll('input[placeholder]')).filter(visible);
  const metadata = headingEls
    .filter((el) => !range.intersectsNode(el))
    .map((el) => normalized(inner(el)));
  const titles = [
    ...controls.map((el) => el.getAttribute('placeholder')?.replace(/^Search\s+/i, '') || ''),
    ...document.title.split(/\s+[|·–—]\s+|\s*\|\s*/),
    ...metadata,
  ].map(normalized);
  const title = titles.find(
    (t) =>
      t.includes(edition) &&
      t.length < 180 &&
      /\b(code|standard|nfpa|ifc|irc|ibc|nec|asce|guidelines?)\b/i.test(t),
  );
  if (!title)
    throw new Error(
      'The viewer does not display a code title matching this edition. Check the edition and code page.',
    );
  const precedingLabels = headingEls
    .filter(
      (el) =>
        el.contains(firstEl) ||
        (el.compareDocumentPosition(firstEl) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
    )
    .map((el) => normalized(inner(el)))
    .filter((t) => t.length < 140);
  const chapter = precedingLabels.filter((t) => /^Chapter\s+[\w.-]+\b/i.test(t)).pop();
  const article = precedingLabels.filter((t) => /^Article\s+[\w.-]+\b/i.test(t)).pop();
  // Read a short, visible page label outside the body selection. Never infer adoption from a jurisdiction.
  const candidates = document.querySelectorAll('h1,h2,h3,p,span,strong,dt,dd,div,a');
  const adoptionLabels = new Set<string>();
  for (const el of candidates) {
    if (
      el.childElementCount > 0 ||
      range.intersectsNode(el) ||
      !/^Adopts (?:With|Without) Amendments\b/i.test(el.textContent?.trim() ?? '')
    )
      continue;
    if (visible(el) && el.getClientRects().length) {
      const value = normalized(inner(el));
      if (
        /^Adopts (?:With|Without) Amendments(?:$|\s+(?:NFPA|International|IBC|IFC|IRC)\b)/i.test(
          value,
        ) &&
        value.length < 250 &&
        !el.closest('aside,nav,footer,dialog') &&
        (el.closest('header,[role=banner]') || (confirmedBanner && value === confirmedBanner))
      )
        adoptionLabels.add(value);
    }
  }
  const adoption = adoptionLabels.size === 1 ? [...adoptionLabels][0] : undefined;
  // A nearby unrelated heading would be weak evidence. Use the next visible text after the end as an independent boundary check.
  let nextText: string | undefined;
  const tail = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  tail.currentNode = range.endContainer;
  if (range.endContainer instanceof Text)
    nextText = normalized(range.endContainer.data.slice(range.endOffset)) || undefined;
  if (!(range.endContainer instanceof Text) && range.endContainer.childNodes[range.endOffset]) {
    const next = range.endContainer.childNodes[range.endOffset]!;
    if (!next.parentElement?.closest(chrome))
      nextText = normalized(next.textContent ?? '').slice(0, 160) || undefined;
  }
  let steps = 0;
  while (!nextText && steps++ < 2000 && tail.nextNode()) {
    const node = tail.currentNode as Text;
    if (
      range.comparePoint(node, 0) <= 0 ||
      !node.parentElement?.getClientRects().length ||
      node.parentElement.closest(chrome)
    )
      continue;
    nextText = normalized(node.data).slice(0, 160) || undefined;
  }
  return {
    lines,
    selection: selectedText,
    coverage,
    title,
    chapter,
    article,
    adoption,
    parentSection,
    followingHeading: following ? normalized(inner(following)).slice(0, 180) : undefined,
    nextText,
  };
}
