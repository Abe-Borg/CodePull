/**
 * Page programs for the screenshot fallback. Each runs in the page's isolated world and is
 * serialized, so it closes over nothing; the first argument is the shared DOM reader.
 *
 * They number what Claude may point to on the visible part of the page, scroll, and turn two
 * pointed-to blocks into a selection. The section's text is then read by `readSelection`, exactly
 * as for a capture by hand. Nothing here returns page text.
 */
import type { DomKit } from './page';

export interface PageMark {
  n: number;
  kind: 'link' | 'block';
  /** For a link: its absolute address, checked by the main process before anything is opened. */
  href?: string;
}

/** Draw numbered marks over visible links and text blocks. Returns what each number points to. */
export function drawMarks(kit: DomKit, max: number): PageMark[] {
  const OLD = document.getElementById('codepull-marks');
  OLD?.remove();
  for (const el of Array.from(document.querySelectorAll('[data-codepull-mark]')))
    el.removeAttribute('data-codepull-mark');
  const height = window.innerHeight,
    width = window.innerWidth;
  const onScreen = (r: DOMRect) =>
    r.width > 2 && r.height > 2 && r.bottom > 0 && r.top < height && r.right > 0 && r.left < width;
  const visible = (el: Element) => {
    const style = kit.cs(el);
    return style.display !== 'none' && style.visibility === 'visible' && Number(style.opacity) > 0;
  };
  const ownText = (el: Element) =>
    Array.from(el.childNodes).some(
      (n) => n.nodeType === Node.TEXT_NODE && /\S/.test(n.textContent ?? ''),
    );
  // Whole blocks only: a selection that starts or ends inside a paragraph is refused by the reader.
  const blockSelector =
    'h1,h2,h3,h4,h5,h6,[role=heading],p,li,dt,dd,blockquote,pre,caption,figcaption,td,th,div';
  const marks: PageMark[] = [];
  const picked: { el: Element; rect: DOMRect }[] = [];
  const links = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href]')).filter((a) => {
    const r = a.getBoundingClientRect();
    return onScreen(r) && visible(a) && !kit.hard(a.parentElement ?? a);
  });
  for (const a of links) {
    if (marks.length >= max) break;
    picked.push({ el: a, rect: a.getBoundingClientRect() });
    marks.push({ n: marks.length + 1, kind: 'link', href: a.href });
  }
  const blocks = Array.from(document.querySelectorAll(blockSelector)).filter((el) => {
    if (el.closest('a[href]') || kit.hard(el) || !ownText(el) || !visible(el)) return false;
    const r = el.getBoundingClientRect();
    if (!onScreen(r)) return false;
    // A block inside an already-picked block of the same line is the same thing to point at.
    return !picked.some((p) => p.el.contains(el) && Math.abs(p.rect.top - r.top) < 4);
  });
  for (const el of blocks) {
    if (marks.length >= max) break;
    picked.push({ el, rect: el.getBoundingClientRect() });
    marks.push({ n: marks.length + 1, kind: 'block' });
  }
  const layer = document.createElement('div');
  layer.id = 'codepull-marks';
  layer.setAttribute(
    'style',
    'position:fixed;inset:0;pointer-events:none;z-index:2147483647;contain:strict',
  );
  const shadow = layer.attachShadow({ mode: 'closed' });
  picked.forEach(({ el, rect }, i) => {
    el.setAttribute('data-codepull-mark', String(i + 1));
    const badge = document.createElement('span');
    badge.textContent = String(i + 1);
    const link = marks[i]!.kind === 'link';
    // In the margin to the left when there is room, else just above: never over the first
    // characters, which are often the section number Claude has to read.
    const wide = String(i + 1).length * 7 + 8;
    const left = rect.left >= wide + 3 ? rect.left - wide - 3 : Math.max(0, rect.left);
    const top = rect.left >= wide + 3 ? rect.top : Math.max(0, rect.top - 13);
    badge.setAttribute(
      'style',
      `position:fixed;left:${left}px;top:${top}px;` +
        `background:${link ? '#0050c8' : '#c80000'};color:#fff;font:bold 11px/12px monospace;` +
        'padding:0 3px;border-radius:3px;opacity:.9',
    );
    shadow.append(badge);
  });
  document.documentElement.append(layer);
  return marks;
}

/** Remove the drawn marks. The numbers on elements stay until the next drawing. */
export function clearMarks(_kit: DomKit) {
  document.getElementById('codepull-marks')?.remove();
  return true;
}

/** Scroll the page's main reading area by most of a screen. */
export function scrollPage(_kit: DomKit, direction: 'down' | 'up') {
  const candidates = [document.scrollingElement, ...Array.from(document.querySelectorAll('*'))]
    .filter((el): el is Element => !!el)
    .filter((el) => {
      if (el === document.scrollingElement) return el.scrollHeight > el.clientHeight + 4;
      const overflow = getComputedStyle(el).overflowY;
      return (overflow === 'auto' || overflow === 'scroll') && el.scrollHeight > el.clientHeight + 4;
    });
  const area = (el: Element) => el.clientWidth * el.clientHeight;
  const target = candidates.sort((a, b) => area(b) - area(a))[0];
  if (!target) return { moved: false };
  const before = target.scrollTop;
  const step = Math.round(target.clientHeight * 0.8) * (direction === 'down' ? 1 : -1);
  target.scrollTop = before + step;
  return { moved: target.scrollTop !== before };
}

/** Remember the block where the section starts. */
export function pinStart(_kit: DomKit, mark: number) {
  for (const el of Array.from(document.querySelectorAll('[data-codepull-start]')))
    el.removeAttribute('data-codepull-start');
  const el = document.querySelector(`[data-codepull-mark="${Number(mark)}"]`);
  if (!el || el.closest('a[href]')) return false;
  el.setAttribute('data-codepull-start', '');
  return true;
}

/**
 * Select from the start block to the end block: through it when `include`, else up to it. The
 * selection is then read exactly as one the user made by hand.
 */
export function selectToMark(_kit: DomKit, mark: number, include: boolean) {
  const start = document.querySelector('[data-codepull-start]');
  const end = document.querySelector(`[data-codepull-mark="${Number(mark)}"]`);
  if (!start || !end || (start === end && !include)) return { ok: false, why: 'missing' };
  if (start !== end && !(start.compareDocumentPosition(end) & Node.DOCUMENT_POSITION_FOLLOWING))
    return { ok: false, why: 'order' };
  const range = document.createRange();
  range.setStartBefore(start);
  if (include) range.setEndAfter(end);
  else range.setEndBefore(end);
  const selection = window.getSelection();
  if (!selection) return { ok: false, why: 'selection' };
  selection.removeAllRanges();
  selection.addRange(range);
  return { ok: !selection.isCollapsed, why: '' };
}
