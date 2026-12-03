import type { Block, Scope, SectionTree } from '../document/tree';
import type { CrossReference } from '../document/references';
import type { OutlineEntry } from '../extract/page';
import type { BlockReason, TextBasis } from '../shared/bridge';

export interface CaptureTarget {
  jurisdiction: string;
  codeId: string;
  edition: string;
  section: string;
  scope?: Scope;
  textBasis?: TextBasis;
}
export interface SourceCapture {
  tree: SectionTree;
  rawLines: string[];
  boundaryConfirmed: boolean;
  /** A visible remark for the job and viewer. Never rendered into a document. */
  note?: string;
  /** The canonical unit actually captured when a deeper request had no heading of its own. */
  narrowedSection?: string;
  /** Markers and short titles printed on the page, for the local catalog. */
  outline?: OutlineEntry[];
  adoptionTable?: Extract<Block, { type: 'table' }>;
  /** The pictures of the tree's image blocks, by sha256. Kept beside the tree, never in it. */
  images?: Record<string, Buffer>;
  /** Where flaggable blocks sit on the page, by block ID. Used at capture time only. */
  anchors?: Record<string, import('../extract/page').Anchor>;
  /**
   * For review: the blocks a check flags, and a picture of the source region of each that could
   * be taken, by block ID. Kept in the local library only: never in a document, a bundle or
   * anything sent to Claude.
   */
  review?: { flagged: number; crops: Record<string, Buffer> };
}
/** One element of the page to keep as a picture: where it is and how big the reader saw it. */
export interface CaptureRequest {
  key: string;
  /** The element's position in the document, as the reader recorded it. */
  path: string;
  tag: string;
  width: number;
  height: number;
}
export interface CapturedImage {
  png: Buffer;
  /** The size it is drawn at on the page, in CSS pixels. */
  width: number;
  height: number;
  pixelWidth: number;
  pixelHeight: number;
}
/** What scrolling through an open page found. */
export interface WholePage {
  /** The end was reached and stayed the end: nothing more loaded there, and nothing offers more. */
  complete: boolean;
  /** The page loaded more text while it was scrolled. */
  grew: boolean;
  /** The page took text away while it was scrolled: it holds only part of itself at a time. */
  shrank: boolean;
  /** A control at the end offers text that scrolling did not load. */
  more: boolean;
  steps: number;
  ms: number;
  /** This page was already scrolled through since it loaded: this is what that found. */
  again?: boolean;
  /** For the log: the page's height and the window's, steps that waited for more, the time allowed. */
  height?: number;
  view?: number;
  waited?: number;
  budgetMs?: number;
  /** The time allowed ran out before the end of the page was reached. */
  outOfTime?: boolean;
}
export interface ViewerIdentity {
  jurisdiction: string;
  codeId: string;
  chapter?: string;
  chapterSlug?: string;
  anchor: string;
  sourceUrl: string;
  /** The chapter page without its fragment. Jobs that share it can reuse one page load. */
  chapterUrl: string;
}
export interface SessionState {
  state: 'signed_in' | 'signed_out' | 'unknown';
  reason: string;
}
export interface BlockedSignal {
  reason: BlockReason;
  detail: string;
}
/** A state in which the app must stop: never retried automatically, never moved to another account. */
export class BlockedError extends Error {
  constructor(
    public readonly reason: BlockReason,
    message: string,
  ) {
    super(message);
    this.name = 'BlockedError';
  }
}
/**
 * The page's text as Chromium reports it and as the reader read it differ. `where` says where they
 * first differ, by position, the kind of content and the kind of character only, never the text.
 */
export interface TextDifference {
  /** The part of the unit the difference falls in, counted from 1, and how many parts there are. */
  part: number;
  parts: number;
  /** What that part was read from: text, table, icon, picture, equation or media. */
  kind: string;
  /** Letters and digits into the unit (spaces are not counted) where the two first differ. */
  at: number;
  /** The character there in Chromium's account and in the reader's: letter, digit, U+… or end. */
  page: string;
  reader: string;
  /** How many characters, spaces left out, each account holds. */
  pageCharacters: number;
  readerCharacters: number;
}
export class TextDiffers extends BlockedError {
  constructor(
    message: string,
    public readonly where: TextDifference,
  ) {
    super('layout_changed', message);
    this.name = 'TextDiffers';
  }
}
/** Capture by hand found nothing highlighted. The caller may read the section from the open page instead. */
export class NoSelection extends BlockedError {
  constructor(message: string) {
    super('user_action_required', message);
    this.name = 'NoSelection';
  }
}
/** The requested heading is not printed on the loaded page. The caller may try another address. */
export class SectionNotFound extends Error {
  constructor(
    message: string,
    public readonly outline: OutlineEntry[] = [],
  ) {
    super(message);
    this.name = 'SectionNotFound';
  }
}
/**
 * Automated browsing is stopped: the queue is paused, the site asked for a pause, or automation
 * is off. Nothing was loaded. The work waits; it is not a fault and not a block on the account.
 */
export class Halted extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'Halted';
  }
}
/** The user opened this account's window while app code was using its page. The work waits. */
export class TakenByUser extends Error {
  constructor() {
    super('The account window is open. Choose Done in it to let CodePull continue.');
    this.name = 'TakenByUser';
  }
}
/**
 * The chapter is reserved: the contents or the page print "[Reserved]" and no text. There is
 * nothing to pull, so no document is made. Not a fault and not a stop.
 */
export class ReservedChapter extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReservedChapter';
  }
}
/**
 * The chapter is deleted from the code this jurisdiction adopted: the site's own contents strike it
 * through, and its page shows no code text. There is nothing to pull, so no document is made. Not
 * a fault and not a stop.
 */
export class DeletedChapter extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DeletedChapter';
  }
}
/** A transient transport failure. The queue retries these with a delay. */
export class NetworkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NetworkError';
  }
}
/**
 * The page did not answer a page program in time: its own scripts are busy, it hangs, or it never
 * finished being read in. The connection is not at fault, so the queue does not try again by
 * itself; the page is loaded afresh the next time.
 */
export class PageTimeout extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PageTimeout';
  }
}
/**
 * How many pictures one pull keeps. Each is scrolled into view and captured in turn, so the number
 * bounds the time a pull holds the account window. A whole chapter may hold many equations.
 */
export const PICTURE_LIMIT = { section: 60, chapter: 600 } as const;

export interface JurisdictionInfo {
  slug: string;
  name: string;
}
export interface CodeInfo {
  jurisdiction: string;
  codeId: string;
  title: string;
  edition: string;
}
export interface TocChapter {
  /** The chapter designation in the address, e.g. `6`. */
  n: string;
  slug: string;
  title: string;
  /**
   * Listed in the contents with no page link, as a chapter the site does not host. It has no page:
   * nothing ever loads it, and it is kept only so that a whole code can record it as a gap.
   */
  unlinked?: boolean;
  /**
   * The contents strike it through: the site marks it deleted from the code this jurisdiction
   * adopted. It has a page, but a whole code gives it no document and never loads it.
   */
  deleted?: boolean;
}
export interface ChapterOutline {
  chapter: TocChapter;
  sections: OutlineEntry[];
}
/** What is already known locally about a code. Resolving an address never loads a page. */
export interface CatalogView {
  chapters: TocChapter[];
  outlines: ChapterOutline[];
}
export interface ResolvedUrl {
  url: string;
  chapterUrl: string;
  /** `exact_pattern`: supplied address. `catalog`: the section was seen on this chapter. `guess`: by numbering convention. */
  confidence: 'exact_pattern' | 'catalog' | 'guess';
}
export interface OpenedPage {
  finalUrl: string;
  chapterUrl: string;
  loadedAt: string;
  /** The chapter was already loaded and no page load was spent. */
  reused: boolean;
}
export interface PageMeta {
  jurisdiction: string;
  codeId: string;
  edition: string;
  title?: string;
  chapterLabel?: string;
  adoptionBannerRaw?: string;
  adoptionStatus: 'with_amendments' | 'without_amendments' | 'unknown';
  outline: OutlineEntry[];
  sourceUrl: string;
}
export interface SearchHit {
  kind: 'code' | 'chapter' | 'section';
  jurisdiction: string;
  codeId: string;
  section?: string;
  title: string;
  chapter?: TocChapter;
}
export interface Log {
  (event: string, data?: Record<string, unknown>): void;
}

/** The slice of the browser a site module may use. Every page load passes through pacing first. */
export interface SiteDriver {
  open(
    accountId: string,
    url: string,
    opts?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<{ status: number; url: string }>;
  currentUrl(accountId: string): string;
  status(accountId: string): number;
  /** Milliseconds since the account's page loaded, or Infinity when no page is open. */
  pageAge(accountId: string): number;
  /**
   * True until the page and everything it asked for while loading, such as its pictures, have
   * arrived. A page still loading can be read: page programs run in it at once.
   */
  isLoading(accountId: string): boolean;
  /**
   * Which page is open: its load and its address without the fragment. Equal keys are the same page,
   * whatever its pictures are doing. A new load, or another page shown by a route inside it, gives
   * another key.
   */
  pageKey(accountId: string): string;
  /** The open page is read in and no other page is on its way. Its pictures may still be arriving. */
  pageReady(accountId: string): boolean;
  /**
   * Run an app-owned function in the page's isolated world with the shared DOM reader. It must
   * answer within 20 seconds, or `timeoutMs` (at most two minutes) for reading a whole chapter. A
   * page that is read in runs it at once, even while its pictures are still arriving; while another
   * page is on its way in, it waits for that page. With `afterLoad` it waits, within the same limit,
   * until the page has finished loading, as before a saved password is typed.
   */
  evaluate<T>(
    accountId: string,
    main: Function,
    args?: unknown[],
    opts?: { timeoutMs?: number; afterLoad?: boolean },
  ): Promise<T>;
  waitFor<T>(
    accountId: string,
    main: Function,
    args: unknown[],
    until: (value: T) => boolean,
    opts: { timeoutMs: number; pollMs?: number; signal?: AbortSignal },
  ): Promise<T | undefined>;
  /** Resolve list markers that only exist once the page is laid out. */
  renderedMarkers(accountId: string, capture: import('../extract/page').DomCapture): Promise<void>;
  /**
   * Keep elements of the loaded page as pictures. Each is scrolled into view and the rectangle it
   * is drawn in is captured; nothing is loaded. An element that moved or changed size, a window
   * that paints nothing and a blank picture give no image for that key.
   */
  captureElements(
    accountId: string,
    targets: CaptureRequest[],
    signal?: AbortSignal,
  ): Promise<Map<string, CapturedImage>>;
  /**
   * True when the open page was scrolled to its end, with nothing more loading, since it loaded, and
   * no other page is on its way.
   */
  pageComplete(accountId: string): boolean;
  /**
   * Scroll through the open page, a step at a time, so that a page which loads its text as it is
   * read holds all of it. Loads no page itself. Stopped by a pause or a site-wide stop like any
   * automated browsing, and at once by `signal`. Gives up after `budgetMs`.
   */
  loadWholePage(
    accountId: string,
    opts: {
      signal?: AbortSignal;
      /** The time any page gets. */
      budgetMs: number;
      /** A long page gets more, by its height, up to this. */
      maxBudgetMs?: number;
    },
  ): Promise<WholePage>;
  /** A short settle between two extractions from the same loaded page. */
  settle(accountId: string, signal?: AbortSignal): Promise<void>;
  /** What is showing is not a readable page. The next read of it must load it afresh. */
  invalidate(accountId: string): void;
  /** Paced load of the site's home or sign-in page, to sign in with the saved password. */
  openSignIn(
    accountId: string,
    url: string,
    opts?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<{ status: number; url: string }>;
  /** Wait as for a page load, before an action on the page that loads one, such as submitting. */
  pace(accountId: string, signal?: AbortSignal): Promise<void>;
  /**
   * A navigation the open page tried by itself, after it had loaded, to a purchase, sign-up or
   * sign-in address, and that was refused. The page that is left is not the code any more: it is a
   * stop, like the same page reached by a load. Cleared by the next page load.
   */
  refused?(accountId: string): BlockedError | undefined;
  /**
   * The requests this account's pages made that failed since this was last asked, by host, error
   * and kind of resource, and forgets them. For the log only: hosts, never paths.
   */
  requestFailures?(accountId: string): { host: string; error: string; type: string; count: number }[];
}
/** Puts the saved username or password into the field that holds the focus. Main process only. */
export type TypeSaved = (field: 'username' | 'password') => Promise<void>;
export interface PageCtx {
  driver: SiteDriver;
  accountId: string;
  signal?: AbortSignal;
  log: Log;
}

/** Main-process contract for a site module. Every read stays pinned to the supplied account. */
export interface SiteAdapter {
  readonly id: string;
  readonly displayName: string;
  /** Bump on any change to observable extraction behaviour. Stored with every pull. */
  readonly version: string;
  /** Release switch. A disabled adapter is never offered or driven. */
  readonly enabled: boolean;
  readonly allowedHosts: readonly string[];
  /** Extra hosts allowed only while the user is signing in by hand. */
  readonly loginAllowedHosts: readonly string[];
  /** Purchase, trial and sign-up addresses. Never loaded, in any mode. */
  readonly forbiddenUrlPatterns: readonly RegExp[];
  readonly loginUrl: string;
  readonly homeUrl: string;

  permittedNavigation(url: string, interactive?: boolean): boolean;
  /** The pages app code may load by itself: codes, chapters and code lists. Nothing else. */
  permittedAutomated(url: string): boolean;
  /** Where a sign-in with the saved password may start. */
  permittedSignIn(url: string): boolean;
  /** Why the site sent an automated load to an address that was refused. */
  refusedDestination(url: string): BlockReason;
  parseViewerURL(url: string): ViewerIdentity | null;
  listJurisdictions(): JurisdictionInfo[];
  /**
   * Pure. A place the site does not list, written as its addresses write a place's name. Used only
   * when a name matches nothing `listJurisdictions` returns.
   */
  placeSlug(name: string): string;
  /** Pure. Ordered candidates; the first is preferred. */
  resolveUrl(target: CaptureTarget, known: CatalogView): ResolvedUrl[];

  /** One page load: the site's list of codes for a jurisdiction. */
  listCodes(ctx: PageCtx, jurisdiction: string): Promise<CodeInfo[]>;
  /** One page load: the chapters of a code. */
  readToc(ctx: PageCtx, code: { jurisdiction: string; codeId: string }): Promise<TocChapter[]>;
  /** Read-only. Never submits a form. */
  checkSession(ctx: PageCtx): Promise<SessionState>;
  /**
   * Sign in with the saved password, on the site's own form. The adapter never holds either value:
   * it focuses a field and `type` fills it from the main process. Every page load is paced.
   * Resolves once the site shows a signed-in session. Throws BlockedError when it does not, and on
   * a human check, a verification code or a third-party sign-in, none of which it attempts.
   */
  signIn(ctx: PageCtx, type: TypeSaved): Promise<void>;
  detectBlocked(ctx: PageCtx): Promise<BlockedSignal | null>;
  /** True when this chapter is loaded in the account's view and fresh enough to read as it is. */
  isLoaded(ctx: PageCtx, url: ResolvedUrl): boolean;
  /** Navigate and wait for the page to render. Throws BlockedError on a stop state. */
  openSection(
    ctx: PageCtx,
    url: ResolvedUrl,
    /** `wholeChapter`: a page that prints only a chapter heading is readable, as a reserved one does. */
    opts?: { reuseLoadedChapter?: boolean; wholeChapter?: boolean },
  ): Promise<OpenedPage>;
  extractPageMeta(ctx: PageCtx, opened: OpenedPage, edition: string): Promise<PageMeta>;
  /**
   * Bring the open page to hold all of its text, for a page that loads more as it is read. Returns
   * whether it now does. Optional: a site whose pages arrive whole needs none.
   */
  loadWholePage?(ctx: PageCtx, scope: 'chapter' | 'section'): Promise<boolean>;
  /** DOM to verified-ready tree. Throws SectionNotFound when the heading is not on the page. */
  extractSection(ctx: PageCtx, opened: OpenedPage, target: CaptureTarget): Promise<SourceCapture>;
  /** Capture by hand: read what the user highlighted in the visible account window. */
  captureSelection(
    ctx: PageCtx,
    target: CaptureTarget,
    confirmedBanner?: string,
  ): Promise<SourceCapture>;
  findCrossReferences(tree: SectionTree): CrossReference[];
}
