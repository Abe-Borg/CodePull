/**
 * Programs that run inside the site's page, in Chromium's isolated world. They read the rendered
 * DOM and never click, type, navigate or change it. Each exported function is serialized with
 * `toString()`, so it must be self-contained: no imports, no module-level references.
 *
 * Rules are structural (tags, roles, computed style, printed markers). Nothing here depends on a
 * site's class names.
 */
import type { Cell, Span } from '../document/tree';

/** Where a block sits on the page, so its region can be kept as a picture for review. */
export interface Anchor {
  path: string;
  tag: string;
  width: number;
  height: number;
}

export interface VisibleLine {
  kind: 'text';
  text: string;
  raw: string;
  spans: Span[];
  /** A heading element, or a short block printed entirely in bold. */
  heading: boolean;
  /** Characters at the start of the block that are printed in bold. */
  boldPrefix?: number;
  indent: boolean;
  listLevel: number;
  cssMarker?: string;
  /** How a marker drawn by CSS is printed: italic or bold, as the page draws it. */
  markerMarks?: Span['marks'];
  renderedMarkerPath?: string;
  markerMissing?: boolean;
  /** Only for blocks a check may flag: headings, bold run-ins and items whose marker is missing. */
  anchor?: Anchor;
}
export interface VisibleTable {
  kind: 'table';
  caption?: string;
  header: Cell[][];
  rows: Cell[][];
  raw: string[];
  anchor?: Anchor;
}
export interface VisibleGap {
  kind: 'gap';
  detail: string;
  figure: boolean;
  table?: boolean;
  /** A picture that had not finished loading when the page was read: it has no size to keep yet. */
  pending?: boolean;
  /** Where that picture is, so the main process can wait for it to arrive (`stillArriving`). */
  pendingPath?: string;
  /** A picture the main process may capture: where it is, its tag and its printed size. */
  capture?: { path: string; tag: string; width: number; height: number; equation: boolean };
  anchor?: Anchor;
  /** Filled in by the main process when the picture was captured. The gap becomes an image. */
  image?: {
    sha256: string;
    width: number;
    height: number;
    pixelWidth: number;
    pixelHeight: number;
  };
}
export interface OutlineEntry {
  marker: string;
  title: string;
  kind: 'section' | 'keyword';
}
export interface DomCapture {
  lines: (VisibleLine | VisibleTable | VisibleGap)[];
  /** What Chromium itself reports as the visible text of the same range. */
  selection: string;
  /** The reader's own account of that range, block by block, including text it set aside. */
  coverage: string[];
  /**
   * What each `coverage` entry was read from: text, table, icon, picture, equation or media. It
   * lets a failed comparison say where it failed without repeating any text.
   */
  coverageKinds?: CoverageKind[];
  title: string;
  chapter?: string;
  article?: string;
  adoption?: string;
  parentSection?: string;
  followingHeading?: string;
  nextText?: string;
  /** `selection`: the user highlighted the range. `located`: the reader found it by its heading. */
  mode?: 'selection' | 'located';
  /**
   * How the end of the unit was confirmed: by the next printed heading (`next`), or, for a whole
   * chapter, by the end of a page that was scrolled to its end and loaded nothing more (`pageEnd`).
   */
  boundary?: { confirmed: boolean; next?: string; pageEnd?: boolean };
  /** Subsection markers actually cut, when the page has no heading for a deeper marker. */
  narrowedPath?: string[];
  signals?: string[];
  outline?: OutlineEntry[];
}
export type CoverageKind = 'text' | 'table' | 'icon' | 'picture' | 'equation' | 'media';
export interface LocateSpec {
  /** Canonical section number such as 695.3, or the article or chapter designation. */
  section: string;
  /** Subsection markers below the section, e.g. ['(B)', '(2)']. */
  path: string[];
  scope: 'section' | 'subsection' | 'article' | 'chapter';
  /** URL fragment candidates. A matching element ID breaks ties between duplicate headings. */
  anchors: string[];
}
export interface PageError {
  error: 'section_not_found' | 'no_selection' | 'limit' | 'invalid';
  message: string;
  outline?: OutlineEntry[];
}

/** The shared reader. Returns closures over one consistent set of caches for a single page state. */
export function domKit() {
  const HEADING_TAGS = 'h1,h2,h3,h4,h5,h6,[role=heading]';
  const SEMANTIC_BLOCKS = HEADING_TAGS + ',p,li,dt,dd,blockquote,pre,figcaption,caption,td,th';
  const HARD_CHROME =
    'script,style,noscript,template,nav,aside,footer,form,dialog,select,textarea,input,' +
    '[role=navigation],[role=toolbar],[role=dialog],[role=search],[role=menu],[role=menubar],' +
    '[role=tooltip],[role=tablist],[role=complementary],[role=banner],[role=contentinfo],' +
    '[role=marquee],[role=alertdialog],[role=feed],[aria-roledescription=carousel i],' +
    '[aria-roledescription=slide i]';
  const INTERACTIVE = 'button,[role=button],[role=tab],[role=menuitem]';
  const MEDIA = 'canvas,img,svg,video,audio,iframe,object,embed,math,picture,[role=math]';
  /** Pictures that can be kept as images: figures, diagrams and equations. */
  const PICTURE = 'canvas,img,svg,math,picture,[role=math]';
  const BLOCK_DISPLAY =
    /^(?:block|list-item|flex|grid|flow-root|table|table-cell|table-row|table-caption)$/;
  // Control labels observed on viewer pages. Matched only against a whole standalone label.
  const CHROME_LABEL =
    /^(?:UpCodes Diagrams?(?: \(\d+\))?|Diagram|Terms of Service|Privacy Policy|Start (?:your |a )?Free Trial|Code Compare|Copy link(?: to clipboard)?|Share this section|Add to project|Sign in to continue|Unlock premium features)$/i;
  const ICON_FONT = /icon|symbols|awesome|glyph/i;
  const LIST_PREFIX = /^(?:\([\w]+\)|[A-Za-z\d]+[.)]|[•◦▪])\s/u;
  // A numbered section: "903.2", "R301.2", "AJ102.1", "[F] 903.2", or a state code's number with
  // a word of two to four capitals in front, "SPS 381.01". The word is printed apart from the
  // number and the number has a dot, so "TABLE 1004.5" and "NFPA 13-22" are not section headings.
  const DOTTED =
    /^((?:\[[A-Za-z]+\]\s+)*)(?:(?:Section|§)\s*)?([A-Za-z]{0,2}\d+[A-Za-z]?(?:[.-]\d+[A-Za-z]?)+|[A-Z]{2,4}\s\d+[A-Za-z]?(?:\.\d+[A-Za-z]?)+)\*?(?=[\s.:]|$)/;
  // A chapter, appendix or annex: "Chapter 6", "Appendix A", "Part IV", and a state code's
  // "Chapter SPS 381" with the appendix the site lists beside it, "Chapter SPS 382 Appendix".
  const KEYWORD =
    /^(Chapter|Article|Part|Appendix|Annex|Section)\s+([A-Za-z]?\d+[A-Za-z]?|[IVXLC]+|[A-Z]{2,4}\s\d+[A-Za-z]?(?:\sAppendix)?|[A-Z])(?=[\s.:—–-]|$)/i;
  const PAREN = /^\(([A-Za-z]+|\d+)\)(?=\s|$)/;

  type Mark = Span['marks'][number];
  interface Piece {
    s: string;
    marks: Mark[];
    href?: string;
    bold: boolean;
    cls: 'keep' | 'interactive' | 'excluded';
    ctl?: Element;
    box: Element;
    selectable: boolean;
  }
  interface TextBlock {
    kind: 'text';
    el: Element;
    text: string;
    spans: Span[];
    heading: boolean;
    semantic: boolean;
    boldPrefix: number;
    indent: boolean;
    listLevel: number;
    cssMarker?: string;
    markerMarks?: Mark[];
    renderedMarkerPath?: string;
    markerMissing: boolean;
    /** Capture assumptions made for this block alone. */
    flags: string[];
    cov: number;
    first: Node;
    firstOffset: number;
    last: Node;
    lastOffset: number;
  }
  interface TableBlock {
    kind: 'table';
    el: Element;
    caption?: string;
    header: Cell[][];
    rows: Cell[][];
    raw: string[];
    cov: number;
    covEnd: number;
  }
  interface GapBlock {
    kind: 'gap';
    el: Element;
    detail: string;
    figure: boolean;
    table?: boolean;
    pending?: boolean;
    pendingPath?: string;
    capture?: VisibleGap['capture'];
    cov: number;
  }
  type Block = TextBlock | TableBlock | GapBlock;

  const styles = new Map<Element, CSSStyleDeclaration>();
  const cs = (el: Element) => {
    let s = styles.get(el);
    if (!s) {
      s = getComputedStyle(el);
      styles.set(el, s);
    }
    return s;
  };
  const norm = (s: string) => s.replace(/\s+/gu, ' ').trim();
  const inner = (el: Element) => (el as HTMLElement).innerText ?? el.textContent ?? '';
  /**
   * Characters that print nothing: a soft hyphen, zero-width spaces and joiners, a left-to-right
   * mark, a word joiner, the invisible operators of equation markup and a byte-order mark. They
   * are left out of every text that is kept, a table's cells and caption included: a soft hyphen
   * kept in a document prints as a hyphen wherever a line breaks at it. The same class as
   * `UNPRINTED` in `src/document/tree.ts`, repeated because a page program cannot import.
   */
  const UNPRINTED = /[\u00AD\u200B-\u200E\u2060-\u2064\uFEFF]/g;
  const strip = (s: string) => s.replace(UNPRINTED, '');

  const hardCache = new Map<Element, boolean>();
  function hard(el: Element): boolean {
    let v = hardCache.get(el);
    if (v === undefined) {
      v = !!el.closest(HARD_CHROME) || floating(el) || inChromeBox(el);
      hardCache.set(el, v);
    }
    return v;
  }
  // Site chrome placed inside a section's content: promotion boxes, product carousels, badges and
  // cards of related pages. Recognised by structure and computed style, never by class name, and
  // only where nothing printed as code could be inside.
  const COMMERCE =
    /(?:^|[^a-z])(?:pricing|check-?out|subscri\w*|upgrade\w*|trials?|sign-?ups?|register|purchase\w*|buy|cart|plans?)(?:$|[^a-z])/i;
  const boxCache = new Map<Element, boolean>();
  function inChromeBox(el: Element): boolean {
    for (let a: Element | null = el, depth = 0; a && depth < 12; a = a.parentElement, depth++) {
      if (a === document.body || a === document.documentElement) return false;
      let v = boxCache.get(a);
      if (v === undefined) {
        v = chromeBox(a);
        boxCache.set(a, v);
      }
      if (v) return true;
    }
    return false;
  }
  /** A link that leads out of the code text: another site, or a page of this site that is not a code. */
  function leaves(a: HTMLAnchorElement): 'commerce' | 'away' | undefined {
    let url: URL;
    try {
      url = new URL(a.href, location.href);
    } catch {
      return;
    }
    if (url.origin === location.origin && url.pathname === location.pathname) return;
    if (url.origin === location.origin && COMMERCE.test(url.pathname)) return 'commerce';
    if (url.origin === location.origin && url.pathname.startsWith('/viewer/')) return;
    // A link that only wraps a picture, such as a full-size figure, is part of the figure.
    if (!/[\p{L}]{3}/u.test(a.textContent ?? '') || /\.(?:png|jpe?g|gif|svg|webp)$/i.test(url.pathname))
      return;
    return 'away';
  }
  function boxed(style: CSSStyleDeclaration): boolean {
    const background = style.backgroundColor;
    const painted =
      !!background && background !== 'transparent' && !/rgba\([^)]*,\s*0\)$/.test(background);
    const sides = ['Top', 'Right', 'Bottom', 'Left'].filter(
      (side) =>
        parseFloat(style.getPropertyValue('border-' + side.toLowerCase() + '-width')) > 0 &&
        style.getPropertyValue('border-' + side.toLowerCase() + '-style') !== 'none',
    ).length;
    return painted || sides >= 2 || (!!style.boxShadow && style.boxShadow !== 'none');
  }
  /** Anything that holds a printed heading is code, however it is styled. */
  function holdsHeading(el: Element): boolean {
    for (const h of el.querySelectorAll(HEADING_TAGS + ',b,strong')) {
      const t = norm(h.textContent ?? '').slice(0, 60);
      if (DOTTED.test(t) || KEYWORD.test(t)) return true;
    }
    return false;
  }
  const leaving = (root: Element) =>
    Array.from(root.querySelectorAll<HTMLAnchorElement>('a[href]')).map(leaves);
  function chromeBox(el: Element): boolean {
    if (el.matches('table,thead,tbody,tr,td,th,caption,li,ol,ul,' + HEADING_TAGS)) return false;
    const style = cs(el);
    // A badge: a short pill of plain words beside the text, such as "New" or "Premium".
    if (/^inline-(?:block|flex)$/.test(style.display)) {
      // A defined term or a link styled as a chip is something to read, not a badge.
      if (el.closest('a[href],' + INTERACTIVE)) return false;
      if (!(parseFloat(style.borderTopLeftRadius) > 0) || !boxed(style)) return false;
      const text = norm(el.textContent ?? '');
      return (
        text.length > 0 &&
        text.length <= 24 &&
        /^[A-Za-z][A-Za-z ]*$/.test(text) &&
        !el.querySelector('*:not(svg):not(svg *):not(i):not(span)')
      );
    }
    if (!BLOCK_DISPLAY.test(style.display)) return false;
    const scroller = /auto|scroll/.test(style.overflowX) && /flex|grid/.test(style.display);
    const box = boxed(style);
    if (!scroller && !box) return false;
    if (el.querySelector('table') || holdsHeading(el)) return false;
    // A strip of picture cards that scrolls sideways and links elsewhere: a carousel.
    if (
      scroller &&
      Array.from(el.children).filter(
        (card) => card.querySelector('img,svg,picture') && leaving(card).some(Boolean),
      ).length >= 2
    )
      return true;
    if (!box) return false;
    const links = leaving(el);
    // A box that sells: a link to a purchase, trial or sign-up page, or a control labelled like one.
    if (
      links.includes('commerce') ||
      Array.from(el.querySelectorAll(INTERACTIVE + ',a')).some((c) =>
        /^(?:Start (?:your |a )?Free Trial|Upgrade(?: now| to [\w ]+)?|Subscribe|Unlock premium features|Sign up(?: free)?|Try [\w ]{1,30} free)$/i.test(
          norm(c.textContent ?? ''),
        ),
      )
    )
      return true;
    // A card of pictures that link elsewhere: related diagrams, products, articles.
    return links.includes('away') && !!el.querySelector('img,svg,picture,canvas');
  }

  const floatCache = new Map<Element, boolean>();
  /** Fixed overlays (chat bubbles, cookie bars, sticky toolbars) are never part of the text. */
  function floating(el: Element): boolean {
    const known = floatCache.get(el);
    if (known !== undefined) return known;
    let v = false;
    for (let a: Element | null = el, depth = 0; a && depth < 40; a = a.parentElement, depth++) {
      const hit = floatCache.get(a);
      if (hit !== undefined) {
        v = hit;
        break;
      }
      if (cs(a).position === 'fixed') {
        v = true;
        break;
      }
    }
    floatCache.set(el, v);
    return v;
  }
  const hiddenCache = new Map<Element, boolean>();
  /** In the layout, so Chromium counts it as text, yet not printed for a sighted reader. */
  function unseen(el: Element): boolean {
    const known = hiddenCache.get(el);
    if (known !== undefined) return known;
    let v = false;
    for (let a: Element | null = el, depth = 0; a && depth < 6 && !v; a = a.parentElement, depth++) {
      const s = cs(a);
      if (s.opacity === '0' || parseFloat(s.fontSize) === 0) v = true;
      else if (s.overflow !== 'visible' || s.clipPath !== 'none' || (s.clip && s.clip !== 'auto')) {
        const r = a.getBoundingClientRect();
        if (r.width <= 1.5 || r.height <= 1.5) v = true;
      }
      if (!v && (s.position === 'absolute' || s.position === 'fixed')) {
        const r = a.getBoundingClientRect();
        if (r.right + window.scrollX < -200 || r.bottom + window.scrollY < -200) v = true;
      }
      if (BLOCK_DISPLAY.test(s.display) && depth > 0) break;
    }
    hiddenCache.set(el, v);
    return v;
  }
  const ownerCache = new Map<Element, Element>();
  /** The block a run of text belongs to. A heading or paragraph owns all of its text. */
  function owner(el: Element): Element {
    const known = ownerCache.get(el);
    if (known) return known;
    let result: Element = el;
    const semantic = el.closest(HEADING_TAGS + ',p');
    if (semantic) result = semantic;
    else
      for (let a: Element | null = el; a; a = a.parentElement) {
        if (a.matches(SEMANTIC_BLOCKS) || BLOCK_DISPLAY.test(cs(a).display)) {
          result = a;
          break;
        }
      }
    ownerCache.set(el, result);
    return result;
  }
  /** The laid-out box inside the owner. Chromium breaks the line where one ends and the next begins. */
  function boxOf(el: Element, stop: Element): Element {
    for (let a: Element | null = el; a && a !== stop; a = a.parentElement)
      if (BLOCK_DISPLAY.test(cs(a).display)) return a;
    return stop;
  }
  function transform(s: string, mode: string): string {
    if (mode === 'uppercase') return s.toUpperCase();
    if (mode === 'lowercase') return s.toLowerCase();
    if (mode === 'capitalize')
      return s.replace(/(^|[\s([{"'“‘-])(\p{Ll})/gu, (_, a, b) => a + b.toUpperCase());
    return s;
  }
  /**
   * Raised or lowered text: a `sup` or `sub` element, or computed `vertical-align: super | sub`
   * on the text's own inline boxes, up to the block that owns it.
   */
  function shifted(el: Element, stop: Element): Mark | undefined {
    for (
      let a: Element | null = el, depth = 0;
      a && a !== stop && depth < 16;
      a = a.parentElement, depth++
    ) {
      if (a.localName === 'sup') return 'sup';
      if (a.localName === 'sub') return 'sub';
      const v = cs(a).verticalAlign;
      if (v === 'super') return 'sup';
      if (v === 'sub') return 'sub';
    }
    if (el.closest('sup')) return 'sup';
    if (el.closest('sub')) return 'sub';
    return undefined;
  }
  /** The formatting marks of text set in this element, as computed style prints it. */
  function formatting(el: Element, stop: Element): Mark[] {
    const style = cs(el);
    const marks: Mark[] = [];
    if (/italic|oblique/.test(style.fontStyle)) marks.push('i');
    if (parseInt(style.fontWeight, 10) >= 600 || style.fontWeight === 'bold') marks.push('b');
    const shift = shifted(el, stop);
    if (shift) marks.push(shift);
    return marks;
  }
  /** How a list marker drawn by a pseudo-element is printed. */
  function pseudoMarks(li: Element, pseudo: string): Mark[] | undefined {
    const style = getComputedStyle(li, pseudo);
    const marks: Mark[] = [];
    if (/italic|oblique/.test(style.fontStyle)) marks.push('i');
    if (parseInt(style.fontWeight, 10) >= 600 || style.fontWeight === 'bold') marks.push('b');
    return marks.length ? marks : undefined;
  }
  /**
   * Add a run of text with formatting marks to a span list. One mark set stays one span: across
   * element boundaries, and, for italic and bold, across the plain spaces between two styled
   * words, which print the same either way. Raised and lowered text is never widened.
   */
  function addSpan(spans: Span[], text: string, start: number, end: number, marks: Mark[]) {
    if (!marks.length || end <= start) return;
    const previous = spans[spans.length - 1];
    if (previous && !previous.href && previous.marks.join() === marks.join()) {
      const between = text.slice(previous.end, start);
      if (
        previous.end === start ||
        (/^ +$/.test(between) && marks.every((m) => m === 'i' || m === 'b'))
      ) {
        previous.end = end;
        return;
      }
    }
    spans.push({ start, end, marks });
  }
  /**
   * Where an element draws. For an equation that is the extent of its parts, plus a small margin
   * for overhanging glyphs: a block equation's own box spans the whole column.
   */
  function drawnBox(el: Element): { left: number; top: number; width: number; height: number } {
    const r = el.getBoundingClientRect();
    if (!el.matches('math,[role=math]') || !el.children.length) return r;
    let left = Infinity,
      top = Infinity,
      right = -Infinity,
      bottom = -Infinity;
    for (const child of el.children) {
      const b = child.getBoundingClientRect();
      if (!b.width && !b.height) continue;
      left = Math.min(left, b.left);
      top = Math.min(top, b.top);
      right = Math.max(right, b.right);
      bottom = Math.max(bottom, b.bottom);
    }
    if (!(left < right && top < bottom)) return r;
    left = Math.max(r.left, left - 3);
    top = Math.max(r.top, top - 3);
    right = Math.min(r.right, right + 3);
    bottom = Math.min(r.bottom, bottom + 3);
    return { left, top, width: right - left, height: bottom - top };
  }
  function anchorOf(el: Element): Anchor {
    const r = drawnBox(el);
    return {
      path: elementPath(el),
      tag: el.localName,
      width: Math.round(r.width * 100) / 100,
      height: Math.round(r.height * 100) / 100,
    };
  }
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
  function textRendered(node: Text): boolean {
    const parent = node.parentElement;
    if (!parent) return false;
    if (parent.getClientRects().length) return true;
    if (cs(parent).display !== 'contents') return false;
    const r = document.createRange();
    r.selectNodeContents(node);
    return r.getClientRects().length > 0;
  }
  function completeText(el: Element, part: Range) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      if (!node.data.trim() || !node.parentElement || !textRendered(node) || hard(node.parentElement))
        continue;
      if (!part.intersectsNode(node)) return false;
      if (part.startContainer === node && node.data.slice(0, part.startOffset).trim()) return false;
      if (part.endContainer === node && node.data.slice(part.endOffset).trim()) return false;
    }
    return true;
  }

  /**
   * Read every visible block under `root` in document order. With `range`, read only what the
   * range covers. `coverage` receives one entry per block: all text Chromium would select there,
   * including control labels and hidden helper text that are left out of the lines.
   */
  function collect(root: Element, range: Range | null) {
    const blocks: Block[] = [];
    const coverage: string[] = [];
    const kinds: CoverageKind[] = [];
    const cover = (kind: CoverageKind, ...texts: string[]) => {
      for (const t of texts) {
        coverage.push(t);
        kinds.push(kind);
      }
    };
    const markedItems = new WeakSet<Element>();
    let nodeCount = 0;
    let group: {
      el: Element;
      pieces: Piece[];
      first: Text;
      firstOffset: number;
      last: Text;
      lastOffset: number;
    } | null = null;

    function flush() {
      const g = group;
      group = null;
      if (!g) return;
      const solid = g.pieces.some((p) => p.cls === 'keep' && /\S/.test(p.s));
      const labels = new Map<Element, string>();
      for (const p of g.pieces)
        if (p.cls === 'interactive' && p.ctl) labels.set(p.ctl, (labels.get(p.ctl) ?? '') + p.s);
      const dropped = new Set<Element>();
      const flags: string[] = [];
      for (const [ctl, raw] of labels) {
        const label = norm(raw);
        if (!label) continue;
        // A control that stands alone is a control. One that reads like a heading or a sentence is text.
        const codeLike =
          label.length > 60 || DOTTED.test(label) || KEYWORD.test(label) || PAREN.test(label);
        if (CHROME_LABEL.test(label) || (!solid && !codeLike)) dropped.add(ctl);
        else flags.push('interactive_text_kept');
      }
      let text = '',
        full = '';
      // Formatting and links are separate runs, so a link inside an italic phrase leaves the
      // phrase one italic run.
      const spans: Span[] = [];
      const links: Span[] = [];
      let fullBox: Element | null = null,
        keptBox: Element | null = null;
      let chars = 0,
        boldChars = 0,
        lead = 0,
        leadOpen = true;
      for (const p of g.pieces) {
        if (p.selectable) {
          if (fullBox && fullBox !== p.box) full += ' ';
          full += p.s;
          fullBox = p.box;
        }
        const keep = p.cls === 'keep' || (p.cls === 'interactive' && !!p.ctl && !dropped.has(p.ctl));
        if (!keep) continue;
        let s = strip(p.s.normalize('NFC')).replace(/\s+/gu, ' ');
        if (keptBox && keptBox !== p.box && text && !text.endsWith(' ')) text += ' ';
        if (!text || text.endsWith(' ')) s = s.replace(/^ /, '');
        keptBox = p.box;
        if (!s) continue;
        const start = text.length;
        text += s;
        const solidChars = s.replace(/ /g, '').length;
        chars += solidChars;
        if (p.bold) boldChars += solidChars;
        if (leadOpen) {
          if (p.bold) lead = text.length;
          else if (solidChars) leadOpen = false;
        }
        addSpan(
          spans,
          text,
          start,
          text.length,
          p.marks.filter((m) => m !== 'xref_section'),
        );
        if (p.href) {
          const previous = links[links.length - 1];
          if (previous && previous.end === start && previous.href === p.href) previous.end = text.length;
          else
            links.push({
              start,
              end: text.length,
              marks: ['xref_section'],
              href: p.href,
            });
        }
      }
      text = text.replace(/ +$/, '');
      const cov = coverage.length;
      cover('text', full);
      if (!text || CHROME_LABEL.test(text)) return;
      for (const s of spans) s.end = Math.min(s.end, text.length);
      for (const s of links) s.end = Math.min(s.end, text.length);
      const kept = [...spans, ...links].filter((s) => s.end > s.start);
      const listOwner = g.el.closest('li');
      const li = listOwner && !markedItems.has(listOwner) && !hard(listOwner) ? listOwner : null;
      if (li) markedItems.add(li);
      let listLevel = 0;
      for (let el = li?.parentElement; el; el = el.parentElement) if (el.matches('ol,ul')) listLevel++;
      let cssMarker: string | undefined;
      let markerMarks: Mark[] | undefined;
      let renderedMarkerPath: string | undefined;
      const printed = LIST_PREFIX.test(text);
      // An item the page draws no marker for: no list style, and nothing generated before its text.
      let unmarked = false;
      if (li) {
        for (const pseudo of ['::marker', '::before']) {
          const content = getComputedStyle(li, pseudo).content;
          const literal = /^["']([^"'\\]{1,18})["']$/.exec(content)?.[1]?.trim();
          if (literal) {
            cssMarker = literal;
            markerMarks = pseudoMarks(li, pseudo);
            break;
          }
        }
        if (!cssMarker && !printed) {
          // Chromium resolves counters, reversed lists, explicit values and custom counter styles
          // during layout. CSSOM returns their expressions rather than the printed characters.
          const marker = getComputedStyle(li, '::marker');
          const before = getComputedStyle(li, '::before');
          const own = cs(li);
          const empty = /^(?:none|normal)$/;
          unmarked =
            empty.test(before.content) &&
            (!/list-item/.test(own.display) ||
              (own.listStyleType === 'none' &&
                own.listStyleImage === 'none' &&
                empty.test(marker.content)));
          // A label generated by an element inside the item, around its first text or before it
          // (an empty element included), is still a label that cannot be read.
          const inside = document.createTreeWalker(li, NodeFilter.SHOW_ELEMENT);
          while (unmarked && inside.nextNode()) {
            const el = inside.currentNode as Element;
            const holds = el.contains(g.first);
            if (!holds && !(el.compareDocumentPosition(g.first) & Node.DOCUMENT_POSITION_FOLLOWING))
              break;
            for (const pseudo of holds ? ['::before'] : ['::before', '::after'])
              if (!empty.test(getComputedStyle(el, pseudo).content)) unmarked = false;
          }
          if (unmarked) {
            // Nothing is printed before this item, so nothing is missing.
          } else if (
            cs(li).listStyleImage === 'none' &&
            ![marker, before].some((pseudo) => /url\(|\s\/\s/i.test(pseudo.content))
          ) {
            renderedMarkerPath = elementPath(li);
            // A counter drawn before the item is the one painted; otherwise the list marker.
            markerMarks = pseudoMarks(
              li,
              /^(?:none|normal)$/.test(before.content) ? '::marker' : '::before',
            );
          }
        }
      } else {
        // Generated words outside a list cannot be read back as text. Record them instead of guessing.
        for (const pseudo of ['::before', '::after']) {
          const content = getComputedStyle(g.el, pseudo).content;
          if (/^["'].*[\p{L}\p{N}].*["']$/u.test(content) || /counters?\(/.test(content)) {
            blocks.push({
              kind: 'gap',
              el: g.el,
              figure: false,
              detail:
                'The source prints generated CSS content here. Compare its visible labels with the captured text.',
              cov,
            });
            break;
          }
        }
      }
      const style = cs(g.el);
      const semantic = g.el.matches(HEADING_TAGS);
      blocks.push({
        kind: 'text',
        el: g.el,
        text,
        spans: kept,
        heading: semantic || (chars > 0 && boldChars >= chars - 1 && text.length < 250),
        semantic,
        boldPrefix: Math.min(lead, text.length),
        indent: parseFloat(style.textIndent) > 0,
        listLevel: Math.min(listLevel, 3),
        cssMarker,
        markerMarks,
        renderedMarkerPath,
        markerMissing: Boolean(li && !cssMarker && !printed && !unmarked),
        flags,
        cov,
        first: g.first,
        firstOffset: g.firstOffset,
        last: g.last,
        lastOffset: g.lastOffset,
      });
    }

    function media(el: Element) {
      const r = drawnBox(el);
      const svgText =
        el.localName === 'svg'
          ? Array.from(el.querySelectorAll('text'), (t) => t.textContent ?? '').join(' ')
          : '';
      // A picture that is still loading has no size of its own yet. Its box says nothing about
      // whether it is an icon, so it is never set aside for being small.
      const img =
        el.localName === 'img'
          ? (el as HTMLImageElement)
          : el.localName === 'picture'
            ? el.querySelector('img')
            : null;
      const loading =
        !!img &&
        (!img.complete || !img.naturalWidth) &&
        !!(img.currentSrc || img.getAttribute('src') || img.getAttribute('srcset'));
      const icon =
        hard(el) ||
        !!el.closest(INTERACTIVE + ',a') ||
        el.getAttribute('aria-hidden') === 'true' ||
        el.getAttribute('role') === 'presentation' ||
        (!loading && r.width <= 40 && r.height <= 40);
      // An equation's characters are selectable text: Chromium reports them, so the reader does too.
      // Only those it draws: the source an equation keeps in an annotation is never shown.
      const equation = el.matches('math,[role=math]');
      const own = equation ? selectableText(el) : svgText;
      const kind: CoverageKind = icon
        ? 'icon'
        : equation
          ? 'equation'
          : el.matches(PICTURE)
            ? 'picture'
            : 'media';
      if (icon) {
        if (own.trim()) {
          flush();
          cover(kind, own);
        }
        return;
      }
      flush();
      if (loading) {
        blocks.push({
          kind: 'gap',
          el,
          figure: true,
          pending: true,
          pendingPath: elementPath(el),
          detail:
            'A picture on the page had not finished loading when the section was read. Compare it with the source.',
          cov: coverage.length,
        });
        cover(kind, own);
        return;
      }
      const label = equation ? 'equation' : el.localName;
      const picture = el.matches(PICTURE);
      blocks.push({
        kind: 'gap',
        el,
        figure: picture,
        detail: 'A visible ' + label + ' element requires comparison with the source.',
        ...(picture && {
          capture: {
            path: elementPath(el),
            tag: el.localName,
            width: Math.round(r.width * 100) / 100,
            height: Math.round(r.height * 100) / 100,
            equation,
          },
        }),
        cov: coverage.length,
      });
      cover(kind, own);
    }

    /**
     * The text Chromium would select in `el`: what it draws, without text the page marks as not
     * selectable (`user-select: none`). A table keeps such text where the page prints it, but a
     * selection never holds it, so the comparison with Chromium's account must leave it out too.
     */
    function selectableText(el: Element): string {
      let text = '';
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode as Text;
        const parent = node.parentElement;
        if (!parent || parent.closest('script,style,template,noscript')) continue;
        const style = cs(parent);
        if (style.visibility !== 'visible' || style.userSelect === 'none' || !textRendered(node))
          continue;
        // What a page keeps but does not show: the body of a closed details element, and what
        // content-visibility: hidden skips. innerText leaves it out, and so does a selection.
        if (style.contentVisibility === 'hidden') continue;
        if (parent.localName === 'details' && !(parent as HTMLDetailsElement).open) continue;
        if (parent.getClientRects().length && parent.checkVisibility?.() === false) continue;
        text += ' ' + transform(node.data, style.textTransform);
      }
      return text;
    }

    /** A cell's text with its formatting runs: superscripts, subscripts, italic and bold. */
    function cellText(cell: Element): { text: string; spans: Span[] } {
      let text = '';
      const spans: Span[] = [];
      let box: Element | null = null;
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        if (node instanceof Element) {
          if (node.localName === 'br' && text && !text.endsWith(' ')) text += ' ';
          continue;
        }
        const el = node.parentElement;
        if (!el || el.closest('script,style,template,noscript')) continue;
        const style = cs(el);
        if (style.visibility !== 'visible' || !textRendered(node as Text)) continue;
        let value = strip(transform((node as Text).data, style.textTransform)).replace(/\s+/gu, ' ');
        const b = boxOf(el, cell);
        if (box && box !== b && text && !text.endsWith(' ')) text += ' ';
        box = b;
        if (!text || text.endsWith(' ')) value = value.replace(/^ /, '');
        if (!value) continue;
        const start = text.length;
        text += value;
        addSpan(spans, text, start, text.length, formatting(el, cell));
      }
      text = text.replace(/ +$/, '');
      for (const s of spans) s.end = Math.min(s.end, text.length);
      return { text, spans: spans.filter((s) => s.end > s.start) };
    }

    /**
     * How the page sets a cell's text across it: centred, to the right, or (undefined) from the
     * left. What applies is the alignment of the block that holds the text, inside the cell.
     */
    function alignOf(cell: Element): 'center' | 'right' | undefined {
      let host: Element = cell;
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode as Text;
        if (!node.data.trim() || !node.parentElement) continue;
        host = boxOf(node.parentElement, cell);
        break;
      }
      const style = cs(host);
      const value = style.textAlign;
      const rtl = style.direction === 'rtl';
      if (/center$/.test(value)) return 'center';
      if (/right$/.test(value) || (value === 'end' && !rtl) || (value === 'start' && rtl))
        return 'right';
      return undefined;
    }

    function table(el: HTMLTableElement) {
      flush();
      if (range && !completeText(el, range))
        throw new Error('Include the entire table in the selection.');
      const cov = coverage.length;
      const nested =
        !!el.querySelector('table') ||
        Array.from(el.querySelectorAll(MEDIA)).some((m) => {
          const r = m.getBoundingClientRect();
          return r.width > 40 || r.height > 40;
        });
      if (nested) {
        cover('table', selectableText(el));
        blocks.push({
          kind: 'gap',
          el,
          figure: false,
          table: true,
          detail:
            'A table with nested or graphical content was not captured. Compare it with the source.',
          cov,
        });
        return;
      }
      const block: TableBlock = {
        kind: 'table',
        el,
        header: [],
        rows: [],
        raw: [],
        cov,
        covEnd: cov,
      };
      const shown = (x: Element) => cs(x).display !== 'none' && cs(x).visibility === 'visible';
      // A table is held in one order and drawn in another. Chromium's selection reads its caption
      // and rows in the order the page holds them. The page draws its first shown header group on
      // top and its first shown footer group at the bottom, and every other group where it stands:
      // a second header group between two bodies, a footer placed before the body. The comparison
      // follows the first order, the rows kept follow the second. `table.rows` follows neither: it
      // puts every header group first and every footer group last.
      const held = Array.from(
        el.querySelectorAll(':scope > caption, :scope > tr, :scope > :is(thead, tbody, tfoot) > tr'),
      );
      const read = new Set(
        held.filter(
          (x): x is HTMLTableRowElement =>
            x instanceof HTMLTableRowElement &&
            shown(x) &&
            // A hidden group draws none of its rows. One that is only invisible still draws a row
            // that sets itself visible, and a selection holds it.
            (x.parentElement === el || cs(x.parentElement!).display !== 'none'),
        ),
      );
      const groups = Array.from(el.children).filter((x) => cs(x).display !== 'none');
      const head = groups.find((x) => x.localName === 'thead');
      const foot = groups.find((x) => x.localName === 'tfoot');
      const drawn = [
        ...[...read].filter((r) => r.parentElement === head),
        ...[...read].filter((r) => r.parentElement !== head && r.parentElement !== foot),
        ...[...read].filter((r) => r.parentElement === foot),
      ];
      // The caption's and the cells' selectable text, in the order the page holds them, for the
      // comparison with Chromium's own account. What is kept is `raw`, every character the cells
      // print, in the order the page draws them.
      const covered: string[] = [];
      let caption = '';
      if (el.caption && shown(el.caption)) {
        caption = norm(strip(inner(el.caption)));
        if (caption) {
          block.caption = caption;
          block.raw.push(caption);
        }
      }
      for (const x of held) {
        if (x === el.caption && caption) covered.push(selectableText(x));
        else if (read.has(x as HTMLTableRowElement))
          covered.push(
            Array.from((x as HTMLTableRowElement).cells)
              .filter(shown)
              .map(selectableText)
              .join(' '),
          );
      }
      for (const row of drawn) {
        const cells = Array.from(row.cells).filter(shown);
        const values = cells.map((c) => {
          const text = norm(strip(inner(c)));
          const rich = cellText(c);
          // Styling is kept only when the walk reads the very characters Chromium reports.
          const spans = rich.text === text && rich.spans.length ? rich.spans : undefined;
          const align = text ? alignOf(c) : undefined;
          return {
            text,
            colspan: c.colSpan || 1,
            rowspan: c.rowSpan || 1,
            ...(spans && { spans }),
            ...(align && { align }),
          };
        });
        // Only the group drawn on top is the header the documents repeat on each page. Another
        // header group stays among the rows, where the page draws it.
        (row.parentElement === head ? block.header : block.rows).push(values);
        block.raw.push(values.map((c) => c.text).join(' '));
      }
      cover('table', ...covered);
      block.covEnd = coverage.length;
      blocks.push(block);
    }

    function visit(node: Node) {
      if (++nodeCount > 600_000) throw new Error('The page exceeds the capture limit.');
      if (range && !range.intersectsNode(node)) return;
      if (node instanceof Element) {
        const style = cs(node);
        if (style.display === 'none' || (node as HTMLElement).hidden) return;
        if (node.matches('script,style,template,noscript')) return;
        if (node.matches(MEDIA)) return media(node);
        if (node instanceof HTMLTableElement && !hard(node)) return table(node);
        if (node.localName === 'br') {
          group?.pieces.push({
            s: ' ',
            marks: [],
            bold: false,
            cls: 'keep',
            box: group.pieces[group.pieces.length - 1]?.box ?? group.el,
            selectable: true,
          });
          return;
        }
        for (let child = node.firstChild; child; child = child.nextSibling) visit(child);
        return;
      }
      if (!(node instanceof Text)) return;
      const el = node.parentElement;
      if (!el) return;
      const style = cs(el);
      if (style.visibility !== 'visible' || !textRendered(node)) return;
      const start = range && range.startContainer === node ? range.startOffset : 0;
      const end = range && range.endContainer === node ? range.endOffset : node.length;
      const value = transform(node.data.slice(start, end), style.textTransform);
      if (!value) return;
      const block = owner(el);
      // Whitespace between blocks belongs to no block.
      if (!/\S/.test(value) && (!group || group.el !== block)) return;
      if (group && group.el !== block) flush();
      if (!group)
        group = {
          el: block,
          pieces: [],
          first: node,
          firstOffset: start,
          last: node,
          lastOffset: end,
        };
      group.last = node;
      group.lastOffset = end;
      const ctl = el.closest(INTERACTIVE);
      const excluded = hard(el) || unseen(el) || ICON_FONT.test(style.fontFamily);
      const marks = formatting(el, block);
      const bold = marks.includes('b');
      let href: string | undefined;
      const link = el.closest('a[href]') as HTMLAnchorElement | null;
      if (link) {
        try {
          const url = new URL(link.href, location.href);
          if (
            url.origin === location.origin &&
            url.pathname.startsWith('/viewer/') &&
            /^#\d/.test(url.hash)
          ) {
            marks.push('xref_section');
            href = url.origin + url.pathname + url.hash;
          }
        } catch {
          // An unparsable link is plain text.
        }
      }
      group.pieces.push({
        s: value,
        marks,
        href,
        bold,
        cls: excluded ? 'excluded' : ctl ? 'interactive' : 'keep',
        ctl: ctl ?? undefined,
        box: boxOf(el, block),
        selectable: style.userSelect !== 'none',
      });
    }
    visit(root);
    flush();
    return { blocks, coverage, kinds };
  }

  interface Heading {
    index: number;
    kind: 'dotted' | 'keyword' | 'paren';
    marker: string;
    keyword?: string;
    strong: boolean;
    title: string;
  }
  /** Classify a block as a printed heading. Run-in headings count only for numbered sections. */
  function headingOf(b: Block, index: number): Heading | undefined {
    if (b.kind !== 'text' || b.listLevel) return;
    const whole = b.heading;
    const dotted = DOTTED.exec(b.text);
    if (dotted) {
      const consumed = dotted[0].length;
      const runIn = !whole && b.boldPrefix >= consumed && b.boldPrefix < b.text.length;
      if (!whole && !runIn) return;
      return {
        index,
        kind: 'dotted',
        marker: dotted[2]!,
        strong: whole || /[.:]\s*$/.test(b.text.slice(0, b.boldPrefix)),
        title: b.text
          .slice(consumed, whole ? undefined : b.boldPrefix)
          .replace(/^[\s.:*]+/, '')
          .trim(),
      };
    }
    if (!whole) return;
    const keyword = KEYWORD.exec(b.text);
    if (keyword)
      return {
        index,
        kind: 'keyword',
        keyword: keyword[1]!.toLowerCase(),
        marker: keyword[2]!,
        strong: true,
        title: b.text
          .slice(keyword[0].length)
          .replace(/^[\s.:—–-]+/, '')
          .trim(),
      };
    const paren = PAREN.exec(b.text);
    if (paren)
      return {
        index,
        kind: 'paren',
        marker: '(' + paren[1] + ')',
        strong: true,
        title: b.text.slice(paren[0].length).trim(),
      };
    return;
  }
  const tuple = (marker: string) => (marker.match(/\d+/g) ?? []).map(Number);
  function after(a: string, b: string) {
    const x = tuple(a),
      y = tuple(b);
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      if ((x[i] ?? -1) !== (y[i] ?? -1)) return (x[i] ?? -1) > (y[i] ?? -1);
    }
    return false;
  }
  /**
   * A printed marker as the identifier it stands for, as `canonicalSection` makes one: "SPS
   * 381.01" is "SPS381.01", "SPS 382 Appendix" is "SPS382-APPENDIX". Repeated here because a page
   * program cannot import; `test/document.test.ts` checks that the two agree.
   */
  const unitKey = (marker: string) =>
    marker
      .replace(/\*$/, '')
      .toUpperCase()
      .replace(/^([A-Z]{2,4})\s+(?=\d)/, '$1')
      .replace(/^([A-Z]{2,4}\d+[A-Z]?)[\s-]+APPENDIX$/, '$1-APPENDIX');
  const same = (a: string, b: string) => unitKey(a) === unitKey(b);
  const within = (child: string, parent: string) => {
    const c = unitKey(child),
      p = unitKey(parent);
    return c.startsWith(p + '.') || c.startsWith(p + '(') || c.startsWith(p + '-');
  };
  function parenClass(marker: string) {
    const body = marker.slice(1, -1);
    return /^\d+$/.test(body) ? 'num' : body === body.toUpperCase() ? 'upper' : 'lower';
  }
  function ordinal(marker: string) {
    const body = marker.slice(1, -1);
    return /^\d+$/.test(body) ? Number(body) : body.toUpperCase().charCodeAt(0) - 64;
  }
  function outlineOf(headings: Heading[]): OutlineEntry[] {
    const out: OutlineEntry[] = [];
    for (const h of headings) {
      if (h.kind === 'paren' || out.length >= 1500) continue;
      out.push({
        marker:
          h.kind === 'keyword'
            ? h.keyword!.charAt(0).toUpperCase() + h.keyword!.slice(1) + ' ' + h.marker
            : h.marker,
        title: h.title.slice(0, 100),
        kind: h.kind === 'keyword' ? 'keyword' : 'section',
      });
    }
    return out;
  }

  /** Find the requested unit among the page's blocks. Returns block indices, never text. */
  function locate(blocks: Block[], spec: LocateSpec) {
    const headings: Heading[] = [];
    blocks.forEach((b, i) => {
      const h = headingOf(b, i);
      if (h) headings.push(h);
    });
    const found: string[] = [];
    const isBoundary = (h: Heading, base: string, scope: LocateSpec['scope']) => {
      if (h.kind === 'paren') return false;
      // A chapter, an appendix or an annex runs to the next of any of them.
      if (scope === 'chapter')
        return h.kind === 'keyword' && ['chapter', 'appendix', 'annex'].includes(h.keyword!);
      if (scope === 'article')
        return (
          h.kind === 'keyword' &&
          ['chapter', 'article', 'appendix', 'annex', 'section'].includes(h.keyword!)
        );
      if (h.kind === 'keyword') return true;
      return !same(h.marker, base) && !within(h.marker, base) && h.strong && after(h.marker, base);
    };
    const extent = (startAt: number, base: string, scope: LocateSpec['scope']) => {
      const next = headings.find((h) => h.index > startAt && isBoundary(h, base, scope));
      return { end: next ? next.index : blocks.length, next };
    };
    const starts = headings.filter((h) =>
      spec.scope === 'chapter'
        ? h.kind === 'keyword' &&
          ['chapter', 'appendix', 'annex'].includes(h.keyword!) &&
          same(h.marker, spec.section)
        : spec.scope === 'article'
          ? h.kind === 'keyword' &&
            ['article', 'section'].includes(h.keyword!) &&
            same(h.marker, spec.section)
          : h.kind === 'dotted' && same(h.marker, spec.section),
    );
    if (!starts.length) return { error: 'section_not_found' as const, headings };
    const anchors = spec.anchors.map((a) => a.toLowerCase());
    const anchored = (h: Heading) => {
      const el = blocks[h.index]!.el;
      for (let a: Element | null = el, depth = 0; a && depth < 4; a = a.parentElement, depth++)
        if (a.id && anchors.includes(a.id.toLowerCase())) return true;
      const before = el.previousElementSibling;
      return !!before && !!before.id && anchors.includes(before.id.toLowerCase());
    };
    const base = spec.scope === 'section' || spec.scope === 'subsection' ? spec.section : '';
    const ranked = starts
      .map((h) => {
        const span = extent(
          h.index,
          base || h.marker,
          spec.scope === 'subsection' ? 'section' : spec.scope,
        );
        const el = blocks[h.index]!.el;
        return {
          h,
          span,
          score:
            (span.end - h.index > 1 ? 4 : 0) +
            (anchored(h) ? 2 : 0) +
            (h.strong ? 1 : 0) +
            (el.closest('a[href]') ? -2 : 0),
          size: span.end - h.index,
        };
      })
      .sort((a, b) => b.score - a.score || b.size - a.size || a.h.index - b.h.index);
    const best = ranked[0]!;
    if (ranked.length > 1 && ranked[1]!.score === best.score && ranked[1]!.size > 1)
      found.push('multiple_heading_candidates');
    let start = best.h.index,
      end = best.span.end,
      next: Heading | undefined = best.span.next,
      confirmed = !!best.span.next;
    // Inside the unit, a numbered heading that is out of order is kept and reported.
    if (
      headings.some(
        (h) =>
          h.index > start &&
          h.index < end &&
          h.kind === 'dotted' &&
          !same(h.marker, base) &&
          !within(h.marker, base) &&
          base,
      )
    )
      found.push('out_of_order_heading');
    const narrowed: string[] = [];
    if (spec.scope === 'subsection') {
      for (const part of spec.path) {
        const cls = parenClass(part);
        const inside = headings.filter((h) => h.index > start && h.index < end && h.kind === 'paren');
        const hit = inside.find(
          (h) => h.marker.toUpperCase() === part.toUpperCase() && parenClass(h.marker) === cls,
        );
        if (!hit) break;
        const peer = inside.find(
          (h) =>
            h.index > hit.index &&
            parenClass(h.marker) === cls &&
            ordinal(h.marker) > ordinal(hit.marker),
        );
        start = hit.index;
        if (peer) {
          end = peer.index;
          next = peer;
          confirmed = true;
        }
        narrowed.push(part);
      }
      if (!narrowed.length) return { error: 'section_not_found' as const, headings };
    }
    // Trailing text set aside as chrome stays outside the unit.
    return { start, end, next, confirmed, narrowed, headings, signals: found };
  }

  function pageMeta(
    blocks: Block[],
    startIndex: number,
    inRange: (el: Element) => boolean,
    edition: string,
    confirmedBanner?: string,
  ) {
    const controls = Array.from(document.querySelectorAll('input[placeholder]')).filter(
      (el) => cs(el).display !== 'none' && cs(el).visibility === 'visible',
    );
    const headingTexts = Array.from(document.querySelectorAll(HEADING_TAGS))
      .filter((el) => !inRange(el) && cs(el).display !== 'none' && !hard(el))
      .slice(0, 400)
      .map((el) => norm(inner(el)));
    const own = [
      ...controls.map((el) => el.getAttribute('placeholder')?.replace(/^Search\s+/i, '') || ''),
      ...document.title.split(/\s+[|·–—]\s+|\s*\|\s*/),
    ].map(norm);
    const titles = [...own, ...headingTexts.map(norm)];
    const named = (t: string) =>
      t.length < 180 && /\b(code|standard|nfpa|ifc|irc|ibc|nec|asce|guidelines?)\b/i.test(t);
    // A code whose own name prints another year, or none at all, is named by its search box or its
    // window title, never by a heading. Another year may be the one a state adopted a model code in
    // (North Carolina's 2024 fire code is the 2021 IFC): the tree builder weighs it against the
    // code's address. A name with no year is taken only when no name of the code prints one.
    const year = /(?:^|\D)(?:19|20)\d{2}(?:\D|$)/;
    const name = (t: string) =>
      named(t) && !/^(?:Chapter|Appendix|Annex|Article|Part|Section)\s/i.test(t);
    const title =
      titles.find((t) => t.includes(edition) && named(t)) ??
      own.find((t) => name(t) && year.test(t)) ??
      (own.some((t) => named(t) && year.test(t)) ? undefined : own.find(name));
    let chapter: string | undefined, article: string | undefined;
    for (let i = Math.min(startIndex, blocks.length - 1); i >= 0 && (!chapter || !article); i--) {
      const b = blocks[i]!;
      if (b.kind !== 'text' || !b.heading || b.text.length >= 140) continue;
      if (!article && /^Article\s+[\w.-]+\b/i.test(b.text)) article = b.text;
      if (!chapter && /^(?:Chapter|Appendix|Annex)\s+[\w.-]+\b/i.test(b.text)) chapter = b.text;
    }
    if (!chapter)
      chapter = headingTexts.find(
        (t) => t.length < 140 && /^(?:Chapter|Appendix|Annex)\s+[\w.-]+\b/i.test(t),
      );
    // Read the short adoption label printed outside the code text. Never infer it from a jurisdiction.
    const labels = new Map<'with' | 'without', string>();
    for (const el of document.querySelectorAll('h1,h2,h3,h4,p,span,strong,b,dt,dd,div,a,li')) {
      if (
        el.childElementCount > 0 ||
        !/^\s*Adopts (?:With|Without) Amendments\b/i.test(el.textContent ?? '')
      )
        continue;
      if (
        inRange(el) ||
        cs(el).display === 'none' ||
        cs(el).visibility !== 'visible' ||
        !el.getClientRects().length
      )
        continue;
      if (el.closest('aside,nav,footer,dialog,[role=dialog],[role=tooltip]') || floating(el)) continue;
      const own = norm(inner(el));
      // The label is often printed beside the model code it adopts, e.g. "NFPA 70, 2020".
      const parent = el.parentElement;
      const context = parent ? norm(inner(parent)) : own;
      const beside = context.startsWith(own) ? context.slice(own.length) : '';
      const value =
        parent &&
        context.length <= 160 &&
        parent.childElementCount <= 4 &&
        !parent.querySelector(HEADING_TAGS) &&
        /\b(?:19|20)\d{2}\b/.test(beside)
          ? context
          : own;
      if (!/^Adopts (?:With|Without) Amendments(?:$|[\s:,—–-])/i.test(value) || value.length > 250)
        continue;
      const status = /^Adopts Without/i.test(value) ? 'without' : 'with';
      if (confirmedBanner ? value === confirmedBanner || own === confirmedBanner : true)
        if (!labels.has(status)) labels.set(status, value);
    }
    const adoption = labels.size === 1 ? [...labels.values()][0] : undefined;
    return { title, chapter, article, adoption };
  }

  function serialize(blocks: Block[]): DomCapture['lines'] {
    return blocks.map((b) =>
      b.kind === 'text'
        ? {
            // Paths cost room on a long chapter: only blocks a check may flag carry one.
            ...((b.heading || b.boldPrefix > 0 || b.markerMissing) && { anchor: anchorOf(b.el) }),
            kind: 'text' as const,
            text: b.text,
            raw: b.text,
            spans: b.spans,
            heading: b.heading,
            boldPrefix: b.boldPrefix,
            indent: b.indent,
            listLevel: b.listLevel,
            cssMarker: b.cssMarker,
            markerMarks: b.markerMarks,
            renderedMarkerPath: b.renderedMarkerPath,
            markerMissing: b.markerMissing || undefined,
          }
        : b.kind === 'table'
          ? {
              kind: 'table' as const,
              caption: b.caption,
              header: b.header,
              rows: b.rows,
              raw: b.raw,
              anchor: anchorOf(b.el),
            }
          : {
              kind: 'gap' as const,
              detail: b.detail,
              figure: b.figure,
              table: b.table,
              ...(b.pending && { pending: true, pendingPath: b.pendingPath }),
              capture: b.capture,
              anchor: anchorOf(b.el),
            },
    );
  }
  /** Ask Chromium for the visible text of a range without leaving a selection behind. */
  function visibleText(range: Range): string {
    const selection = window.getSelection();
    if (!selection) return range.toString();
    const saved: Range[] = [];
    for (let i = 0; i < selection.rangeCount; i++) saved.push(selection.getRangeAt(i));
    selection.removeAllRanges();
    selection.addRange(range);
    const text = selection.toString();
    selection.removeAllRanges();
    for (const r of saved) selection.addRange(r);
    return text;
  }
  function edge(range: Range, b: Block, start: boolean) {
    if (b.kind === 'text') {
      if (start) range.setStart(b.first, b.firstOffset);
      else range.setEnd(b.last, b.lastOffset);
    } else if (start) range.setStartBefore(b.el);
    else range.setEndAfter(b.el);
  }
  /** The assumptions made inside a run of blocks, each named once. */
  const listed = (part: Block[]) => [
    ...new Set(part.flatMap((b) => (b.kind === 'text' ? b.flags : []))),
  ];
  /** One entry of a code's contents: a list item, a row, a definition or a tree item. */
  const CONTENTS_ITEM = 'li,tr,dt,dd,[role=listitem],[role=treeitem],[role=row]';
  /** A label printed like a chapter in a code's contents: "Chapter 12", "Informative Annex C". */
  const CONTENTS_LABEL =
    /^(?:(?:Informative|Normative)\s+)?(?:Chapter|Appendix|Annex)\s+(?:[A-Z]?\d+[A-Z]?|[A-Z]{2,4}\s\d+[A-Z]?|[A-Z]{1,2})(?=[\s.:—–-]|$)/i;
  /**
   * Every letter or digit `el` prints is drawn with a line through it, as a site strikes out what a
   * jurisdiction deleted: a line-through decoration on the text's own element or on one around it,
   * up to and including `within`, or a del, s or strike element there. False when it prints none.
   */
  const struck = (el: Element, within: Element = el) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let printed = false;
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      if (!/[\p{L}\p{N}]/u.test(node.data)) continue;
      printed = true;
      let lined = false;
      for (
        let at: Element | null = node.parentElement, depth = 0;
        at && !lined && depth < 16;
        at = at === within ? null : at.parentElement, depth++
      )
        lined =
          at.matches('del,s,strike') ||
          /line-through/.test(cs(at).textDecorationLine || cs(at).textDecoration || '');
      if (!lined) return false;
    }
    return printed;
  };

  return {
    HEADING_TAGS,
    DOTTED,
    KEYWORD,
    CONTENTS_ITEM,
    CONTENTS_LABEL,
    struck,
    cs,
    norm,
    inner,
    hard,
    floating,
    drawnBox,
    collect,
    locate,
    headingOf,
    outlineOf,
    pageMeta,
    serialize,
    visibleText,
    edge,
    completeText,
    owner,
    listed,
  };
}
export type DomKit = ReturnType<typeof domKit>;

/**
 * Automated capture: find the unit by its printed heading and read it through to the next peer.
 * `pageComplete`: the page was scrolled to its end and loaded nothing more, so a whole chapter,
 * which is the whole of its page, ends where the page's code text ends.
 */
export function readLocated(
  kit: DomKit,
  spec: LocateSpec,
  edition: string,
  pageComplete = false,
): DomCapture | PageError {
  const root = document.body;
  const { blocks, coverage, kinds } = kit.collect(root, null);
  const place = kit.locate(blocks, spec);
  if ('error' in place)
    return {
      error: 'section_not_found',
      message: 'The requested heading is not printed on this page.',
      outline: kit.outlineOf(place.headings),
    };
  let end = place.end;
  let confirmed = place.confirmed;
  const signals = [...place.signals];
  // Stop at the end of the code itself when no later heading bounds the unit.
  if (!place.confirmed) {
    const numbered = place.headings.filter((h) => h.kind !== 'paren').map((h) => blocks[h.index]!.el);
    let container: Element | null = numbered[0] ?? null;
    for (const el of numbered)
      while (container && !container.contains(el)) container = container.parentElement;
    const within = (box: Element) => {
      let last = place.end;
      while (last > place.start + 1 && !box.contains(blocks[last - 1]!.el)) last--;
      return last;
    };
    if (container) end = within(container);
    // The box around the numbered headings is the box around the code, as long as it holds some
    // of the code's text. When it holds headings and nothing else, it says nothing about where
    // the text is: a chapter that lists standards under names instead of numbers has one numbered
    // heading, its own, and that heading's element would stand for the whole code, leaving out
    // everything printed after it. The unit is then what shares a box with its heading and the
    // text after it, and a person is asked to check where it ends.
    const opening = blocks[place.start]!;
    const follower = blocks[place.start + 1]?.el;
    const headingAlone = (b: (typeof blocks)[number]) => b.kind === 'text' && b.heading;
    if (
      container &&
      follower &&
      place.end > place.start + 1 &&
      end === place.start + 1 &&
      headingAlone(opening) &&
      // A heading that itself says "Reserved" has no text of its own to look for.
      !(opening.kind === 'text' && /(?:^|\s)[[(]?reserved[\])]?\.?$/i.test(opening.text.trim())) &&
      !blocks.some((b) => !headingAlone(b) && container!.contains(b.el))
    ) {
      let box: Element | null = opening.el;
      while (box && !box.contains(follower)) box = box.parentElement;
      if (box) {
        end = within(box);
        signals.push('end_without_numbered_headings');
      }
    }
    // Only a whole chapter is bounded by its page. A section that runs to the end of the page may
    // have a next heading the reader did not recognise, so it stays for a person to confirm.
    if (spec.scope === 'chapter' && pageComplete) confirmed = true;
  }
  const part = blocks.slice(place.start, end);
  // A whole chapter may hold many thousands of blocks; a section is far smaller.
  if (part.length > (spec.scope === 'chapter' ? 150_000 : 20_000))
    return {
      error: 'limit',
      message: 'The section exceeds the capture limit.',
    };
  const first = part[0]!,
    last = part[part.length - 1]!;
  const range = document.createRange();
  kit.edge(range, first, true);
  kit.edge(range, last, false);
  const covStart = first.cov;
  const covEnd = last.kind === 'table' ? last.covEnd : last.cov + 1;
  const inRange = (el: Element) => range.intersectsNode(el);
  const meta = kit.pageMeta(blocks, place.start, inRange, edition);
  if (!meta.title)
    return {
      error: 'invalid',
      message:
        'The viewer does not display a code title matching this edition. Check the edition and code page.',
    };
  const parent = [...place.headings]
    .reverse()
    .find((h) => h.kind === 'dotted' && h.index <= place.start);
  const nextBlock = place.next ? blocks[place.next.index] : undefined;
  return {
    lines: kit.serialize(part),
    selection: kit.visibleText(range),
    coverage: coverage.slice(covStart, covEnd),
    coverageKinds: kinds.slice(covStart, covEnd),
    title: meta.title,
    chapter: meta.chapter,
    article: meta.article,
    adoption: meta.adoption,
    parentSection: parent?.marker,
    followingHeading: nextBlock?.kind === 'text' ? nextBlock.text.slice(0, 180) : undefined,
    mode: 'located',
    boundary: {
      confirmed,
      next: place.next?.marker,
      ...(confirmed && !place.confirmed && { pageEnd: true }),
    },
    narrowedPath: spec.scope === 'subsection' ? place.narrowed : undefined,
    signals: [...signals, ...kit.listed(part)],
    outline: kit.outlineOf(place.headings),
  };
}

/** Capture by hand: read exactly what the user highlighted. */
export function readSelection(
  kit: DomKit,
  edition: string,
  confirmedBanner?: string,
): DomCapture | PageError {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount !== 1 || selection.isCollapsed)
    return {
      error: 'no_selection',
      message:
        'In the account browser, select from the section heading through its final paragraph, then return to CodePull.',
    };
  const range = selection.getRangeAt(0);
  const selectedText = selection.toString();
  if (selectedText.length > 2_000_000)
    return {
      error: 'limit',
      message: 'The selection is too large. Select a single section.',
    };
  if (!selectedText.trim())
    return {
      error: 'invalid',
      message: 'The selection contains no visible text.',
    };
  const root =
    range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
      ? (range.commonAncestorContainer as Element)
      : range.commonAncestorContainer.parentElement!;
  if (root.closest('form,input,textarea,[contenteditable=true]'))
    return { error: 'invalid', message: 'Select the code text in the viewer.' };
  const { blocks, coverage, kinds } = kit.collect(root, range);
  const texts = blocks.filter((b) => b.kind === 'text');
  for (const b of [texts[0], texts[texts.length - 1]]) {
    if (
      b &&
      b.kind === 'text' &&
      b.el.matches(kit.HEADING_TAGS + ',p,li') &&
      !kit.completeText(b.el, range)
    )
      return {
        error: 'invalid',
        message:
          'The selection cuts through a heading, paragraph, or list item. Include the complete block.',
      };
  }
  const inRange = (el: Element) => range.intersectsNode(el);
  const meta = kit.pageMeta(blocks, 0, inRange, edition, confirmedBanner);
  if (!meta.title)
    return {
      error: 'invalid',
      message:
        'The viewer does not display a code title matching this edition. Check the edition and code page.',
    };
  const firstNode =
    range.startContainer.nodeType === Node.ELEMENT_NODE
      ? (range.startContainer.childNodes[range.startOffset] ?? range.startContainer)
      : range.startContainer;
  const firstEl =
    firstNode.nodeType === Node.ELEMENT_NODE ? (firstNode as Element) : firstNode.parentElement!;
  const headingEls = Array.from(document.querySelectorAll(kit.HEADING_TAGS)).filter(
    (el) => kit.cs(el).display !== 'none' && kit.cs(el).visibility === 'visible' && !kit.hard(el),
  );
  const preceding = headingEls.filter(
    (el) =>
      el.contains(firstEl) ||
      (el.compareDocumentPosition(firstEl) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
  );
  const labels = preceding.map((el) => kit.norm(kit.inner(el))).filter((t) => t.length < 140);
  const parentSection = preceding
    .filter((el) => !el.contains(firstEl))
    .map((el) => kit.DOTTED.exec(kit.norm(kit.inner(el)))?.[2])
    .filter(Boolean)
    .pop();
  const following = headingEls.find((el) => range.comparePoint(el, 0) > 0 && kit.inner(el).trim());
  // A nearby unrelated heading would be weak evidence. The next visible text after the end is an independent check.
  let nextText: string | undefined;
  const tail = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  tail.currentNode = range.endContainer;
  if (range.endContainer instanceof Text)
    nextText = kit.norm(range.endContainer.data.slice(range.endOffset)) || undefined;
  if (!(range.endContainer instanceof Text) && range.endContainer.childNodes[range.endOffset]) {
    const next = range.endContainer.childNodes[range.endOffset]!;
    if (!next.parentElement || !kit.hard(next.parentElement))
      nextText = kit.norm(next.textContent ?? '').slice(0, 160) || undefined;
  }
  let steps = 0;
  while (!nextText && steps++ < 2000 && tail.nextNode()) {
    const node = tail.currentNode as Text;
    if (
      range.comparePoint(node, 0) <= 0 ||
      !node.parentElement?.getClientRects().length ||
      kit.hard(node.parentElement)
    )
      continue;
    nextText = kit.norm(node.data).slice(0, 160) || undefined;
  }
  return {
    lines: kit.serialize(blocks),
    selection: selectedText,
    coverage,
    coverageKinds: kinds,
    title: meta.title,
    chapter:
      labels.filter((t) => /^(?:Chapter|Appendix|Annex)\s+[\w.-]+\b/i.test(t)).pop() ?? meta.chapter,
    article: labels.filter((t) => /^Article\s+[\w.-]+\b/i.test(t)).pop() ?? meta.article,
    adoption: meta.adoption,
    parentSection,
    followingHeading: following ? kit.norm(kit.inner(following)).slice(0, 180) : undefined,
    nextText,
    mode: 'selection',
    signals: kit.listed(blocks),
  };
}

/** Page identity and the printed outline, for confirming a page before anything is extracted. */
export function readIdentity(kit: DomKit, edition: string) {
  const { blocks } = kit.collect(document.body, null);
  const headings = blocks.map((b, i) => kit.headingOf(b, i)).filter((h) => !!h);
  const meta = kit.pageMeta(blocks, blocks.length - 1, () => false, edition);
  const first = blocks.find(
    (b) => b.kind === 'text' && b.heading && /^(?:Chapter|Appendix|Annex)\s+[\w.-]+\b/i.test(b.text),
  );
  return {
    title: meta.title,
    chapter: first?.kind === 'text' ? first.text.slice(0, 140) : meta.chapter,
    adoption: meta.adoption,
    outline: kit.outlineOf(headings),
  };
}

/**
 * Structure of the loaded page for diagnostics: tags, roles, classes, computed style facts and
 * text lengths. It carries marker tokens and never any other text.
 */
export function readOutline(kit: DomKit) {
  const { blocks } = kit.collect(document.body, null);
  const marker =
    /^(?:\[[A-Za-z]+\]\s+)*(?:(?:Section|Article|Chapter|Part|§)\s+)?(?:[A-Za-z]{0,2}\d+[A-Za-z]?(?:[.-]\d+[A-Za-z]?)*\*?|[A-Z]{2,4}\s\d+[A-Za-z]?(?:\.\d+[A-Za-z]?)*\*?|\([\w]+\)|[a-z]\.)(?=[\s.:]|$)/i;
  // A word in front of the number is a state code's own ("SPS 381.01") only in capitals. Any
  // other word is page text, and an outline carries none.
  const markerOf = (text: string) => {
    const found = marker.exec(text)?.[0]?.trim();
    const word = found && /(?:^|\s)([A-Za-z]{2,4})\s\d\S*$/.exec(found)?.[1];
    if (word && word !== word.toUpperCase() && !/^part$/i.test(word)) return undefined;
    return found?.slice(0, 24);
  };
  const pathOf = (start: Element) => {
    const path: string[] = [];
    for (let el: Element | null = start, depth = 0; el && depth < 5; el = el.parentElement, depth++)
      path.unshift(
        el.localName +
          (el.getAttribute('role') ? '[role=' + el.getAttribute('role') + ']' : '') +
          (el.id ? '#' : '') +
          Array.from(el.classList)
            .slice(0, 4)
            .map((c) => '.' + c.slice(0, 40))
            .join(''),
      );
    return path.join(' > ');
  };
  // Every adoption label the page prints, and each fact the reader's banner rules weigh (`pageMeta`),
  // so an outline shows why a banner was or was not read. Its kind is the only word it carries.
  const LABEL = /^\s*Adopts (?:With|Without) Amendments\b/i;
  const chapterHeading = blocks.find(
    (b) => b.kind === 'text' && b.heading && /^(?:Chapter|Appendix|Annex)\s+[\w.-]+\b/i.test(b.text),
  )?.el;
  const labels: Element[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (labels.length < 20 && walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (!/adopts/i.test(node.data)) continue;
    // The innermost element that holds the whole label, which may be split across elements.
    for (let el = node.parentElement, depth = 0; el && depth < 4; el = el.parentElement, depth++)
      if (LABEL.test(el.textContent ?? '')) {
        if (!labels.includes(el)) labels.push(el);
        break;
      }
  }
  const adoption = labels.map((el) => {
    const style = kit.cs(el);
    return {
      kind: /^\s*Adopts Without/i.test(el.textContent ?? '') ? 'without' : 'with',
      path: pathOf(el),
      leaf: el.childElementCount === 0,
      childTags: [...new Set(Array.from(el.children).map((c) => c.localName))].slice(0, 6),
      readableTag: el.matches('h1,h2,h3,h4,p,span,strong,b,dt,dd,div,a,li'),
      inChrome: !!el.closest('aside,nav,footer,dialog,[role=dialog],[role=tooltip]'),
      fixed: kit.floating(el),
      shown:
        style.display !== 'none' && style.visibility === 'visible' && el.getClientRects().length > 0,
      position: style.position,
      afterChapterHeading: chapterHeading
        ? !!(chapterHeading.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)
        : undefined,
      length: kit.norm(el.textContent ?? '').length,
      parentLength: el.parentElement ? kit.norm(kit.inner(el.parentElement)).length : 0,
    };
  });
  return {
    url: location.origin + location.pathname,
    elements: document.getElementsByTagName('*').length,
    adoption,
    blocks: blocks.slice(0, 6000).map((b) => {
      const style = kit.cs(b.el);
      const base = {
        kind: b.kind,
        path: pathOf(b.el),
        display: style.display,
        hasId: !!b.el.id,
      };
      if (b.kind !== 'text') return base;
      return {
        ...base,
        length: b.text.length,
        marker: markerOf(b.text),
        heading: b.heading,
        semantic: b.semantic,
        boldPrefix: b.boldPrefix,
        fontWeight: style.fontWeight,
        fontStyle: style.fontStyle,
        textIndent: style.textIndent,
        marginLeft: style.marginLeft,
        listLevel: b.listLevel,
        cssMarker: !!b.cssMarker,
        renderedMarker: !!b.renderedMarkerPath,
        marks: [...new Set(b.spans.flatMap((s) => s.marks))],
      };
    }),
  };
}

/** Readiness probe. Called repeatedly; keeps its previous observation in the isolated world. */
export function renderProbe(kit: DomKit, quietMs: number) {
  const scope = globalThis as unknown as {
    __codepullProbe?: { signature: string; since: number };
  };
  const body = document.body;
  const signature = body
    ? body.getElementsByTagName('*').length + ':' + (body.textContent ?? '').length
    : '';
  const state = (scope.__codepullProbe ??= {
    signature: '',
    since: Date.now(),
  });
  if (state.signature !== signature) {
    state.signature = signature;
    state.since = Date.now();
  }
  let headings = 0,
    chapters = 0;
  if (body) {
    for (const el of body.querySelectorAll(kit.HEADING_TAGS)) {
      const t = kit.norm(el.textContent ?? '').slice(0, 60);
      // A chapter heading alone is enough only for a whole chapter: a reserved one prints nothing else.
      if (/^(?:Chapter|Appendix|Annex)\s/i.test(t) && kit.KEYWORD.test(t)) chapters++;
      if (kit.DOTTED.test(t) && ++headings >= 3) break;
    }
    if (!headings) {
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
      for (let seen = 0; seen < 6000 && walker.nextNode(); seen++) {
        const node = walker.currentNode as Text;
        if (!kit.DOTTED.test(node.data.trimStart().slice(0, 40)) || !node.parentElement) continue;
        const weight = kit.cs(node.parentElement).fontWeight;
        if ((parseInt(weight, 10) >= 600 || weight === 'bold') && ++headings >= 3) break;
      }
    }
  }
  return {
    quietFor: Date.now() - state.since,
    stable: Date.now() - state.since >= quietMs,
    headings,
    chapters,
    complete: document.readyState === 'complete',
  };
}

/**
 * Move through the page's text and report how far it reaches, so that a page which loads its text
 * as it is read can be brought to hold all of it. `top` goes to the start, `next` moves down by most
 * of a screen, `restore` returns to `y`, `probe` only looks. Scrolling is the only thing it does to
 * the page; the page's own scripts may load more text as it moves. The text is scrolled where it
 * scrolls: the document, or the box that holds the code when the document itself does not scroll.
 */
export function scrollStep(kit: DomKit, action: 'top' | 'next' | 'restore' | 'probe', y = 0) {
  const scope = globalThis as unknown as {
    __codepullScroller?: Element;
    __codepullLandmarks?: string[];
    __codepullFrames?: { n: number; until: number; running: boolean };
  };
  // Frames drawn while scrolling. A window that draws no frames runs none of the page's scroll
  // handlers either, so a page that stays the same there proves nothing about its end.
  const frames = (scope.__codepullFrames ??= { n: 0, until: 0, running: false });
  frames.until = Date.now() + 2000;
  if (!frames.running) {
    frames.running = true;
    const tick = () => {
      frames.n++;
      if (Date.now() < frames.until) requestAnimationFrame(tick);
      else frames.running = false;
    };
    requestAnimationFrame(tick);
  }
  const doc = (document.scrollingElement ?? document.documentElement) as Element;
  const scrolls = (el: Element) =>
    /auto|scroll|overlay/.test(kit.cs(el).overflowY) && el.scrollHeight > el.clientHeight + 4;
  let scroller = scope.__codepullScroller;
  if (!scroller || !document.contains(scroller) || (scroller !== doc && !scrolls(scroller))) {
    scroller = undefined;
    if (doc.scrollHeight <= doc.clientHeight + 4) {
      // The document does not scroll: find the box around the printed headings that does.
      for (const h of Array.from(document.querySelectorAll(kit.HEADING_TAGS + ',b,strong')).slice(
        0,
        400,
      )) {
        const t = kit.norm(h.textContent ?? '').slice(0, 60);
        if (!kit.DOTTED.test(t) && !kit.KEYWORD.test(t)) continue;
        for (let a = h.parentElement; a && a !== document.body; a = a.parentElement)
          if (scrolls(a)) {
            scroller = a;
            break;
          }
        if (scroller) break;
      }
    }
    scroller ??= doc;
    scope.__codepullScroller = scroller;
  }
  const view = scroller === doc ? window.innerHeight : scroller.clientHeight;
  const go = (top: number) => scroller!.scrollTo({ top, behavior: 'instant' });
  if (action === 'top') go(0);
  else if (action === 'next') go(scroller.scrollTop + Math.max(200, Math.floor(view * 0.85)));
  else if (action === 'restore') go(y);
  const at = scroller.scrollTop;
  const height = scroller.scrollHeight;
  const body = document.body;
  const text = kit.norm(body?.textContent ?? '');
  // The first printed headings, noted at the top. A page that loses them while it is scrolled
  // down keeps only a window of itself, and can never be read whole.
  if (action === 'top' || !scope.__codepullLandmarks)
    scope.__codepullLandmarks = Array.from(document.querySelectorAll(kit.HEADING_TAGS))
      .map((h) => kit.norm(h.textContent ?? '').slice(0, 80))
      .filter((t) => kit.DOTTED.test(t) || kit.KEYWORD.test(t))
      .slice(0, 3);
  const lost = scope.__codepullLandmarks.some((t) => !text.includes(t));
  let loading = 0;
  for (const img of Array.from(document.images))
    if (!img.complete && (img.currentSrc || img.getAttribute('src')) && kit.cs(img).display !== 'none')
      loading++;
  // A control at the end of the text that offers the rest of it: the page would not load it by
  // being scrolled. Looked for only when asked, because a long page holds many links.
  const MORE = /^(?:(?:load|show|see|view|read)\s+(?:more|all|the rest)|continue reading|next page)\b/i;
  const more =
    action === 'probe' &&
    Array.from(document.querySelectorAll('button,[role=button],a')).some(
      (c) =>
        MORE.test(kit.norm(c.textContent ?? '')) &&
        c.getClientRects().length > 0 &&
        kit.cs(c).visibility === 'visible' &&
        !kit.hard(c),
    );
  return {
    y: at,
    height,
    view,
    atEnd: at + view >= height - 2,
    letters: text.length,
    elements: body ? body.getElementsByTagName('*').length : 0,
    loading,
    more,
    lost,
    frames: frames.n,
  };
}
export type ScrollReport = ReturnType<typeof scrollStep>;

/**
 * Bring one element into view and report where it is drawn, for a capture of exactly that
 * rectangle. Scrolling is the only thing it does to the page. Null when the element is gone.
 * `ready` is false while a picture is still loading: what is drawn then is not the picture yet.
 * `covered` is true when something that is not part of the element's own block is drawn over it,
 * such as a fixed bar, a chat button or a tooltip: a picture of the rectangle would show it.
 */
export function elementBox(kit: DomKit, path: string, block: 'center' | 'start' | 'end' = 'center') {
  const el = document.querySelector(path);
  if (!el) return null;
  el.scrollIntoView({ block, inline: 'nearest', behavior: 'instant' });
  const r = kit.drawnBox(el);
  const img =
    el.localName === 'img'
      ? (el as HTMLImageElement)
      : el.localName === 'picture'
        ? el.querySelector('img')
        : null;
  // What sits on top at points across the rectangle. Something laid out with the element, inside
  // its own block, such as a label over a figure, is part of what the page shows there. Something
  // fixed or stuck to the window, a tooltip or a dialog, or anything placed elsewhere in the page
  // and drawn over it, is not.
  const home = el.parentElement?.parentElement ?? el.parentElement;
  const foreign = (top: Element) => {
    if (top === el || el.contains(top) || top.contains(el)) return false;
    if (top.closest('[role=tooltip],[role=dialog],[role=alertdialog]')) return true;
    for (let a: Element | null = top; a && a !== document.body; a = a.parentElement)
      if (/^(?:fixed|sticky)$/.test(kit.cs(a).position)) return true;
    return !home || !home.contains(top);
  };
  let covered = false;
  for (let i = 0; i < 5 && !covered; i++)
    for (let j = 0; j < 5 && !covered; j++) {
      const x = r.left + ((i + 0.5) * r.width) / 5;
      const y = r.top + ((j + 0.5) * r.height) / 5;
      if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) continue;
      const top = document.elementFromPoint(x, y);
      if (top && foreign(top)) covered = true;
    }
  return {
    tag: el.localName,
    x: r.left,
    y: r.top,
    width: r.width,
    height: r.height,
    viewWidth: document.documentElement.clientWidth,
    viewHeight: document.documentElement.clientHeight,
    ready: !img || (img.complete && img.naturalWidth > 0),
    covered,
  };
}

/**
 * How many of the pictures at `paths` the page is still fetching as part of its own load. A lazy
 * picture waits to be seen and a broken one will not arrive, so neither is counted; nor is one that
 * is no longer there. Reads only.
 */
export function stillArriving(_kit: DomKit, paths: string[]) {
  let arriving = 0;
  for (const path of paths.slice(0, 200)) {
    const el = document.querySelector(path);
    const img =
      el?.localName === 'img'
        ? (el as HTMLImageElement)
        : el?.localName === 'picture'
          ? el.querySelector('img')
          : null;
    if (img && !img.complete && img.loading !== 'lazy' && (img.currentSrc || img.getAttribute('src')))
      arriving++;
  }
  return arriving;
}

/**
 * A code's contents in their printed order: each chapter link (`pattern` matches a chapter page's
 * path), and each entry printed like a chapter ("Chapter 12", "Appendix B", "Informative Annex C")
 * that has no link, as a chapter the site lists but does not host. Such an entry is a list item, a
 * row or a definition of its own, anywhere in the page, or a label beside the chapter links in the
 * box that holds them. Labels and paths only.
 */
export function contentsEntries(kit: DomKit, pattern: string) {
  const chapterPath = new RegExp(pattern, 'i');
  const LABEL = kit.CONTENTS_LABEL;
  const ITEM = kit.CONTENTS_ITEM;
  const address = (el: Element) => {
    if (el.localName !== 'a' || !el.hasAttribute('href')) return;
    try {
      const url = new URL((el as HTMLAnchorElement).href, location.href);
      if (url.origin === location.origin && chapterPath.test(url.pathname))
        return url.pathname + url.hash;
    } catch {
      // An unparsable link is not a chapter.
    }
    return;
  };
  const links = Array.from(document.querySelectorAll('a[href]')).filter((a) => address(a));
  if (!links.length) return [];
  // The box that holds every chapter link. Beside them, an entry needs no list item of its own.
  // When they are spread over the whole page, there is no such box.
  let box: Element | null = links[0]!.parentElement;
  while (box && !links.every((a) => box!.contains(a))) box = box.parentElement;
  if (box === document.body || box === document.documentElement) box = null;
  const shown = (el: Element) => kit.cs(el).visibility === 'visible' && el.getClientRects().length > 0;
  /** An item's own text, and whether it holds a link of its own, leaving out the items inside it. */
  const own = (item: Element) => {
    let text = '';
    const walker = document.createTreeWalker(item, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      if (node.parentElement?.closest(ITEM) === item) text += node.data;
    }
    const linked =
      !!item.closest('a[href]') ||
      Array.from(item.querySelectorAll('a[href]')).some((a) => a.closest(ITEM) === item);
    return { text: kit.norm(text), linked };
  };
  /** An element that prints one entry's label and holds no link. */
  const unlinked = (el: Element) => {
    if (el.closest('a[href]') || el.querySelector('a[href]')) return false;
    const text = kit.norm(el.textContent ?? '');
    return text.length <= 160 && LABEL.test(text);
  };
  const out: { path?: string; label: string; struck?: true }[] = [];
  /** `taken`: the item already kept as an entry, whose own parts are not entries again. */
  const visit = (el: Element, taken?: Element) => {
    if (out.length >= 1200 || el.matches('script,style,template,noscript')) return;
    if (kit.cs(el).display === 'none') return;
    const path = address(el);
    if (path) {
      out.push({
        path,
        label: kit.norm(el.textContent ?? '').slice(0, 160),
        // Struck through, as a site marks a chapter the jurisdiction deleted. Never its text.
        ...(kit.struck(el, el.closest(ITEM) ?? el) && { struck: true as const }),
      });
      return;
    }
    if (el.matches(ITEM)) {
      const { text, linked } = own(el);
      if (!linked && text.length <= 160 && LABEL.test(text) && shown(el)) {
        out.push({ label: text });
        taken = el;
      }
    } else if (
      box &&
      el !== box &&
      box.contains(el) &&
      (!taken || el.closest(ITEM) !== taken) &&
      unlinked(el) &&
      // The whole entry, as printed, unless it groups several entries: then each of them.
      Array.from(el.children).filter(unlinked).length < 2
    ) {
      // Printed in the same entry as a chapter link, it is that link's own number.
      if (shown(el) && !el.closest(ITEM)?.querySelector('a[href]'))
        out.push({ label: kit.norm(el.textContent ?? '') });
      return;
    }
    for (const child of Array.from(el.children)) visit(child, taken);
  };
  if (document.body) visit(document.body);
  return out;
}

/**
 * The page's own contents strike this chapter through, as a site marks a chapter the jurisdiction
 * deleted from the code it adopted: every link on the page to the chapter's address whose label
 * reads as a contents entry ("Chapter 20 …") prints that label struck through, and there is at
 * least one. One such link printed plainly, and the chapter is not taken as deleted.
 */
export function chapterStruck(kit: DomKit, chapterPath: string) {
  const want = chapterPath.replace(/\/$/, '').toLowerCase();
  let entries = 0;
  for (const a of Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href]'))) {
    let url: URL;
    try {
      url = new URL(a.href, location.href);
    } catch {
      continue;
    }
    if (url.origin !== location.origin || url.pathname.replace(/\/$/, '').toLowerCase() !== want)
      continue;
    if (!kit.CONTENTS_LABEL.test(kit.norm(a.textContent ?? ''))) continue;
    if (!kit.struck(a, a.closest(kit.CONTENTS_ITEM) ?? a)) return false;
    entries++;
  }
  return entries > 0;
}

/** Viewer links on an index or contents page: addresses and their short printed labels. */
export function harvestLinks(_kit: DomKit, limit: number) {
  const seen = new Map<string, string>();
  for (const a of document.querySelectorAll<HTMLAnchorElement>('a[href]')) {
    let url: URL;
    try {
      url = new URL(a.href, location.href);
    } catch {
      continue;
    }
    if (url.origin !== location.origin || !url.pathname.startsWith('/viewer/')) continue;
    const key = url.pathname + url.hash;
    const label = (a.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 160);
    if (!seen.has(key) || (label.length > (seen.get(key) ?? '').length && label.length <= 160))
      seen.set(key, label);
    if (seen.size >= limit) break;
  }
  return [...seen].map(([path, label]) => ({ path, label }));
}
