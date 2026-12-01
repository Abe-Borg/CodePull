import type { Pacing } from '../browser/pacing';
import { scopeOf } from '../db/store';
import type { Library, Staged } from '../main/library';
import type { Target } from '../shared/bridge';
import {
  BlockedError,
  PageTimeout,
  ReservedChapter,
  SectionNotFound,
  TakenByUser,
  type CaptureTarget,
  type CodeInfo,
  type Log,
  type PageCtx,
  type PageMeta,
  type ResolvedUrl,
  type SiteAdapter,
  type SiteDriver,
  type SourceCapture,
  type TocChapter,
  type TypeSaved,
} from '../sites/adapter';
import { namedChapter, type Catalog } from '../sites/catalog';
import type { Scope, SectionTree } from '../document/tree';
import { reservedText } from '../shared/harvest';
import { unitName } from '../shared/units';
import { loggedAddress } from '../main/log';

/** The pacing limit will not let this account load a page for a while. Try the job again then. */
export class DeferError extends Error {
  constructor(public readonly until: number) {
    super('Waiting for the page-load limit to allow another page.');
    this.name = 'DeferError';
  }
}
export type PullStage = 'searching' | 'extracting' | 'checking';
export interface PullRequest {
  target: Target;
  accountId: string;
  accountLabel: string;
  /** A chapter address the user supplied for this target. Tried first. */
  sourceUrl?: string;
  includeAdoptionTable?: boolean;
  signal?: AbortSignal;
  onStage?: (stage: PullStage, detail: string) => void;
  /** The queued job this pull is for, so that every line it logs can be tied to that job. */
  jobId?: string;
}
export interface PullOutcome {
  staged: Staged;
  capture: SourceCapture;
  /** The unit actually captured. Differs from the request only when a deeper target was narrowed. */
  target: Target;
  note?: string;
  pageLoads: number;
}
export interface PullDeps {
  library: Library;
  catalog: Catalog;
  driver: SiteDriver;
  pacing: Pacing;
  adapter: (siteId: string) => SiteAdapter;
  log: (
    component: string,
    event: string,
    data?: Record<string, unknown>,
    refs?: { accountId?: string; jobId?: string },
    level?: 'info' | 'warn' | 'error',
  ) => void;
  /** True while the user has this account's window. App code keeps off its page until Done. */
  userBrowsing?: (accountId: string) => boolean;
  now?: () => number;
}
const MAX_CHAPTERS = 3;
const DEFER_AFTER_MS = 5 * 60_000;

/**
 * The page prints the chapter as reserved: its heading and nothing but "[Reserved]", in the
 * heading or on a line of its own. There is no text to pull.
 */
export function reservedChapter(tree: SectionTree): boolean {
  const [heading, ...rest] = tree.blocks.filter((b) => b.type !== 'gap');
  if (heading?.type !== 'heading') return false;
  const lines = rest.map((b) => (b.type === 'paragraph' ? b.text : null));
  if (lines.some((line) => line === null || !reservedText(line))) return false;
  return reservedText(heading.text) || lines.length > 0;
}

export function captureTarget(t: Target): CaptureTarget {
  return {
    jurisdiction: t.jurisdiction,
    codeId: t.codeId,
    edition: t.edition,
    section: t.section,
    scope: scopeOf(t) as Scope,
    textBasis: t.textBasis,
  };
}

/**
 * What a capture is saved as. A deep subsection the page prints no heading for is saved as the
 * enclosing unit that was read. Model text is only what the page's own banner says is adopted without
 * amendments (rule 8), but a page asked for as model text is pulled whatever its banner says: one
 * that does not say so is saved as that jurisdiction's adopted text, and the note says why.
 */
export function savedAs(t: Target, capture: SourceCapture): { target: Target; note?: string } {
  const section = capture.narrowedSection ?? t.section;
  const banner = (capture.tree.meta.adoptionBannerRaw ?? '').trim();
  if (t.textBasis !== 'model_via_unamended_page' || /^Adopts Without Amendments(?:\s|$)/i.test(banner))
    return { target: { ...t, section }, note: capture.note };
  const why = /^Adopts With Amendments\b/i.test(banner)
    ? 'the page’s banner says the code is adopted with amendments'
    : 'the page shows no banner saying the code is adopted without amendments';
  return {
    target: { ...t, section, textBasis: 'jurisdiction_adopted' },
    note: [
      capture.note,
      'Asked for model text, but ' +
        why +
        ', so this is saved as the jurisdiction’s adopted text, not as model text.',
    ]
      .filter(Boolean)
      .join(' '),
  };
}

/**
 * Target → page → DOM → tree → verified documents. No model is involved. One operation at a time
 * per account, every page load paced, and a stop state always surfaces as BlockedError.
 */
export class PullService {
  private chains = new Map<string, Promise<void>>();
  /** Aborts the operation in flight for an account when the user takes its window. */
  private gates = new Map<string, AbortController>();
  constructor(private deps: PullDeps) {}
  private now() {
    return (this.deps.now ?? Date.now)();
  }
  /** Run `work` when the account's browser is free. Jobs and Claude tools share this queue. */
  async exclusive<T>(accountId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.chains.get(accountId) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((resolve) => (release = resolve));
    const tail = previous.then(() => mine);
    this.chains.set(accountId, tail);
    await previous;
    try {
      return await work();
    } finally {
      release();
      if (this.chains.get(accountId) === tail) this.chains.delete(accountId);
    }
  }
  private ctx(accountId: string, signal?: AbortSignal, jobId?: string): PageCtx {
    const log: Log = (event, data) => this.deps.log('site', event, data, { accountId, jobId });
    return { driver: this.deps.driver, accountId, signal, log };
  }
  /**
   * Run an operation on an account's page: one at a time, never while the user has the account's
   * window, and stopped at once if they open it. `work` receives a context whose signal ends on
   * either the caller's cancellation or the user taking the window.
   */
  private guarded<T>(
    accountId: string,
    signal: AbortSignal | undefined,
    work: (ctx: PageCtx) => Promise<T>,
    jobId?: string,
  ): Promise<T> {
    return this.exclusive(accountId, async () => {
      if (this.deps.userBrowsing?.(accountId)) throw new TakenByUser();
      const gate = new AbortController();
      this.gates.set(accountId, gate);
      try {
        return await work(
          this.ctx(accountId, signal ? AbortSignal.any([signal, gate.signal]) : gate.signal, jobId),
        );
      } catch (error) {
        if (gate.signal.aborted && !signal?.aborted) throw new TakenByUser();
        throw error;
      } finally {
        if (this.gates.get(accountId) === gate) this.gates.delete(accountId);
      }
    });
  }
  /**
   * Sign the account in with its saved password, on the same terms as any other work on its page:
   * paced, stopped by a pause, and given up the moment the user opens the account's window.
   */
  signIn(accountId: string, signal: AbortSignal | undefined, type: TypeSaved, siteId = 'upcodes') {
    const adapter = this.deps.adapter(siteId);
    return this.guarded(accountId, signal, (ctx) => adapter.signIn(ctx, type));
  }
  /**
   * Work on an account's page outside a normal pull, such as the screenshot fallback: one at a
   * time, paced, stopped by a pause, and given up when the user opens the account's window.
   */
  onPage<T>(accountId: string, signal: AbortSignal | undefined, work: (ctx: PageCtx) => Promise<T>) {
    return this.guarded(accountId, signal, work);
  }
  /** The user opened this account's window: stop whatever app code is doing with its page. */
  interrupt(accountId: string) {
    this.gates.get(accountId)?.abort();
  }
  /** A long wait for the page-load limit is handed back to the caller instead of being slept through. */
  private deferIfThrottled(accountId: string) {
    const at = this.deps.pacing.nextAllowedAt(accountId);
    if (at - this.now() > DEFER_AFTER_MS) throw new DeferError(at);
  }
  /** Remember which sections a chapter page prints, so the next request goes straight to it. */
  learn(
    siteId: string,
    adapter: SiteAdapter,
    pageUrl: string,
    capture: Pick<SourceCapture, 'outline'>,
    label?: string,
  ) {
    const id = adapter.parseViewerURL(pageUrl);
    if (!id?.chapter || !id.chapterSlug || !capture.outline?.length) return;
    const known = this.deps.catalog
      .facts(siteId, id.jurisdiction, id.codeId)
      ?.chapters.find((c) => c.n === id.chapter && c.slug === id.chapterSlug);
    const chapter: TocChapter = known ?? {
      n: id.chapter,
      slug: id.chapterSlug,
      title: label ?? 'Chapter ' + id.chapter,
    };
    this.deps.catalog.saveOutline(siteId, id.jurisdiction, id.codeId, chapter, capture.outline);
  }
  /**
   * A whole chapter is pulled under the designation the contents print for it. One named by a
   * section in it, as a plan may name Chapter 1 "101", is that chapter: the reader finds a chapter
   * by its printed heading, and the library keeps it as that chapter. Anything else is unchanged.
   */
  private asChapter(siteId: string, t: Target): Target {
    if (t.scope !== 'chapter') return t;
    const named = namedChapter(t.section, this.deps.catalog.view(siteId, t.jurisdiction, t.codeId));
    return named?.bySection ? { ...t, section: named.designation } : t;
  }
  /** The site's codes for a jurisdiction: from the cache, or one page load when stale or asked. */
  async listCodes(
    accountId: string | undefined,
    jurisdiction: string,
    refresh = false,
    signal?: AbortSignal,
    siteId = 'upcodes',
  ): Promise<{ codes: CodeInfo[]; fetchedAt?: string; fromCache: boolean; browsed: boolean }> {
    const cached = this.deps.catalog.codes(siteId, jurisdiction);
    if (cached && !refresh && !cached.stale) return { ...cached, fromCache: true, browsed: false };
    if (!accountId)
      return {
        codes: cached?.codes ?? [],
        fetchedAt: cached?.fetchedAt,
        fromCache: true,
        browsed: false,
      };
    const adapter = this.deps.adapter(siteId);
    return this.guarded(accountId, signal, async (ctx) => {
      this.deferIfThrottled(accountId);
      const codes = await adapter.listCodes(ctx, jurisdiction);
      if (codes.length) this.deps.catalog.saveCodes(siteId, jurisdiction, codes);
      return { codes, fetchedAt: new Date(this.now()).toISOString(), fromCache: false, browsed: true };
    });
  }
  private async contents(ctx: PageCtx, adapter: SiteAdapter, siteId: string, t: Target) {
    const chapters = await adapter.readToc(ctx, { jurisdiction: t.jurisdiction, codeId: t.codeId });
    if (chapters.length) this.deps.catalog.saveToc(siteId, t.jurisdiction, t.codeId, chapters);
    return chapters.length;
  }
  /** Read a code's chapter list from the site. One page load, cached for a week. */
  async readContents(
    accountId: string,
    jurisdiction: string,
    codeId: string,
    signal?: AbortSignal,
    siteId = 'upcodes',
  ) {
    const adapter = this.deps.adapter(siteId);
    return this.guarded(accountId, signal, async (ctx) => {
      this.deferIfThrottled(accountId);
      const chapters = await adapter.readToc(ctx, { jurisdiction, codeId });
      if (chapters.length) this.deps.catalog.saveToc(siteId, jurisdiction, codeId, chapters);
      return chapters;
    });
  }
  private candidates(
    adapter: SiteAdapter,
    siteId: string,
    t: Target,
    sourceUrl?: string,
  ): ResolvedUrl[] {
    const target = captureTarget(t);
    const out: ResolvedUrl[] = [];
    const given = sourceUrl ? adapter.parseViewerURL(sourceUrl) : null;
    // A whole chapter whose page was given is that page, however the page address names it.
    if (
      given?.chapter &&
      t.scope === 'chapter' &&
      given.jurisdiction === t.jurisdiction &&
      given.codeId === t.codeId
    )
      out.push({ url: given.chapterUrl, chapterUrl: given.chapterUrl, confidence: 'exact_pattern' });
    else if (given?.chapter && given.jurisdiction === t.jurisdiction && given.codeId === t.codeId) {
      const resolved = adapter.resolveUrl(target, {
        chapters: [],
        outlines: [
          {
            chapter: { n: given.chapter, slug: given.chapterSlug ?? '', title: '' },
            sections: [
              {
                marker:
                  target.scope?.kind === 'article'
                    ? 'Article ' + t.section
                    : t.section.replace(/\(.*$/, ''),
                title: '',
                kind: target.scope?.kind === 'article' ? 'keyword' : 'section',
              },
            ],
          },
        ],
      })[0];
      if (resolved) out.push({ ...resolved, confidence: 'exact_pattern' });
    }
    for (const c of adapter.resolveUrl(target, this.deps.catalog.view(siteId, t.jurisdiction, t.codeId)))
      if (!out.some((o) => o.chapterUrl === c.chapterUrl)) out.push(c);
    return out;
  }
  /** Load a candidate page and report what it is, without extracting anything. One page load. */
  async identify(
    accountId: string,
    t: Target,
    opts: { sourceUrl?: string; signal?: AbortSignal; siteId?: string } = {},
  ): Promise<PageMeta & { sectionFound: boolean }> {
    const siteId = opts.siteId ?? 'upcodes';
    const adapter = this.deps.adapter(siteId);
    return this.guarded(accountId, opts.signal, async (ctx) => {
      t = this.asChapter(siteId, t);
      let candidates = this.candidates(adapter, siteId, t, opts.sourceUrl);
      if (!candidates.length && !this.deps.catalog.facts(siteId, t.jurisdiction, t.codeId)?.complete) {
        this.deferIfThrottled(accountId);
        await this.contents(ctx, adapter, siteId, t);
        t = this.asChapter(siteId, t);
        candidates = this.candidates(adapter, siteId, t, opts.sourceUrl);
      }
      const first = candidates[0];
      if (!first)
        throw new BlockedError(
          'not_found',
          'CodePull could not tell which chapter holds § ' +
            t.section +
            '. Add the viewer address of its chapter.',
        );
      // A chapter that is already loaded costs no page load, so the limit does not apply to it.
      if (!adapter.isLoaded(ctx, first)) this.deferIfThrottled(accountId);
      const opened = await adapter.openSection(ctx, first, {
        reuseLoadedChapter: true,
        wholeChapter: t.scope === 'chapter',
      });
      const base = t.section.replace(/\(.*$/, '').toUpperCase();
      const printed = (outline: PageMeta['outline']) =>
        outline.some((o) =>
          t.scope === 'article' || t.scope === 'chapter'
            ? o.kind === 'keyword' && o.marker.toUpperCase().endsWith(' ' + base)
            : o.marker.toUpperCase() === base,
        );
      let meta = await adapter.extractPageMeta(ctx, opened, t.edition);
      // The section may be further down a page that loads its text as it is read.
      if (!printed(meta.outline) && adapter.loadWholePage) {
        await adapter.loadWholePage(ctx, t.scope === 'chapter' ? 'chapter' : 'section');
        meta = await adapter.extractPageMeta(ctx, opened, t.edition);
      }
      this.learn(siteId, adapter, opened.finalUrl, meta, meta.chapterLabel);
      this.deps.catalog.saveIdentity(siteId, meta.jurisdiction, meta.codeId, {
        title: meta.title,
        adoption: {
          status: meta.adoptionStatus,
          raw: meta.adoptionBannerRaw,
          at: new Date(this.now()).toISOString(),
        },
      });
      return { ...meta, sectionFound: printed(meta.outline) };
    });
  }
  /** Pull one target with one account. The result is verified and staged, not yet in the library. */
  async pull(req: PullRequest, siteId = 'upcodes'): Promise<PullOutcome> {
    const adapter = this.deps.adapter(siteId);
    let t = req.target;
    if (t.scope === 'custom')
      throw new BlockedError(
        'user_action_required',
        'Capture the complete section before choosing a custom scope.',
      );
    return this.guarded(
      req.accountId,
      req.signal,
      async (ctx) => {
        t = this.asChapter(siteId, t);
        let target = captureTarget(t);
        const tried = new Set<string>();
        let pageLoads = 0,
          readContents = false;
        req.onStage?.('searching', 'Finding the page for § ' + t.section + '.');
        for (let round = 0; round < 2; round++) {
          let candidates = this.candidates(adapter, siteId, t, req.sourceUrl).filter(
            (c) => !tried.has(c.chapterUrl),
          );
          if (!candidates.length && !readContents) {
            // One page load to learn the code's chapters. Cached for a week.
            this.deferIfThrottled(req.accountId);
            req.onStage?.('searching', 'Reading the contents of ' + t.codeId + '.');
            readContents = true;
            pageLoads++;
            await this.contents(ctx, adapter, siteId, t);
            t = this.asChapter(siteId, t);
            target = captureTarget(t);
            candidates = this.candidates(adapter, siteId, t, req.sourceUrl).filter(
              (c) => !tried.has(c.chapterUrl),
            );
          }
          // Which chapter pages the catalog, the numbering convention or the given address point
          // to, and how sure each is: why a pull opened the pages it did.
          this.deps.log(
            'pull',
            'candidates',
            {
              round,
              readContents,
              tried: tried.size,
              pages: candidates.slice(0, 6).map((c) => ({
                address: loggedAddress(c.chapterUrl),
                confidence: c.confidence,
              })),
            },
            { accountId: req.accountId, jobId: req.jobId },
          );
          for (const candidate of candidates) {
            if (tried.size >= MAX_CHAPTERS) break;
            tried.add(candidate.chapterUrl);
            // A chapter that is already loaded costs no page load, so the limit does not apply to it.
            if (!adapter.isLoaded(ctx, candidate)) this.deferIfThrottled(req.accountId);
            req.onStage?.('searching', 'Opening the chapter for § ' + t.section + '.');
            const opened = await adapter.openSection(ctx, candidate, {
              reuseLoadedChapter: true,
              wholeChapter: t.scope === 'chapter',
            });
            if (!opened.reused) pageLoads++;
            req.onStage?.('extracting', 'Reading § ' + t.section + ' from the page.');
            let capture: SourceCapture;
            try {
              capture = await adapter.extractSection(ctx, opened, target);
            } catch (error) {
              if (!(error instanceof SectionNotFound)) throw error;
              // Remember what this chapter does print, so the next request goes straight to the right one.
              this.learn(siteId, adapter, opened.finalUrl, { outline: error.outline });
              this.deps.log(
                'pull',
                'section_not_on_page',
                {
                  confidence: candidate.confidence,
                  address: loggedAddress(opened.finalUrl),
                  reused: !!opened.reused,
                  headings: error.outline.length,
                },
                { accountId: req.accountId, jobId: req.jobId },
                'warn',
              );
              continue;
            }
            this.learn(siteId, adapter, opened.finalUrl, capture, capture.tree.meta.chapterLabel);
            this.deps.catalog.saveIdentity(siteId, t.jurisdiction, t.codeId, {
              title: capture.tree.meta.codeTitle,
              adoption: {
                status: !capture.tree.meta.adoptionBannerRaw
                  ? 'unknown'
                  : /^Adopts Without Amendments/i.test(capture.tree.meta.adoptionBannerRaw)
                    ? 'without_amendments'
                    : 'with_amendments',
                raw: capture.tree.meta.adoptionBannerRaw,
                at: new Date(this.now()).toISOString(),
              },
            });
            if (t.scope === 'chapter' && reservedChapter(capture.tree))
              throw new ReservedChapter(
                'Reserved: the page prints this chapter as reserved, with no text. No document was made.',
              );
            req.onStage?.('checking', 'Verifying the source, PDF and Word document.');
            const saved = savedAs(t, capture);
            const effective = saved.target;
            // Named by a section in it: say which chapter that was, beside the pull, never in it.
            const renamed =
              t.section !== req.target.section
                ? 'Asked for “' +
                  req.target.section +
                  '” as a whole chapter. That is a section number, so ' +
                  unitName(t) +
                  ', the chapter that holds it, was pulled.'
                : undefined;
            capture = { ...capture, note: [renamed, saved.note].filter(Boolean).join(' ') || undefined };
            const staged = await this.deps.library.stage(
              capture,
              effective,
              req.accountId,
              req.accountLabel,
              false,
              { adapterVersion: adapter.version, includeAdoptionTable: req.includeAdoptionTable },
            );
            return { staged, capture, target: effective, note: capture.note, pageLoads };
          }
          // The first round may have used a stale or guessed chapter. Read the contents once and look again.
          if (readContents || tried.size >= MAX_CHAPTERS) break;
          if (this.deps.catalog.facts(siteId, t.jurisdiction, t.codeId)?.complete && round === 0) {
            const again = this.candidates(adapter, siteId, t, req.sourceUrl).filter(
              (c) => !tried.has(c.chapterUrl),
            );
            if (!again.length) break;
          }
        }
        throw new BlockedError(
          'not_found',
          tried.size
            ? '§ ' +
                t.section +
                ' is not printed on the ' +
                (tried.size === 1 ? 'chapter page' : tried.size + ' chapter pages') +
                ' CodePull opened. Check the section number, or add the viewer address of its chapter to the request.'
            : 'CodePull could not tell which chapter holds § ' +
                t.section +
                '. Add the viewer address of its chapter to the request.',
        );
      },
      req.jobId,
    )
      .catch((error) => {
        // A page that does not answer is not read again as it is: the next pull loads it afresh.
        if (error instanceof PageTimeout) this.deps.driver.invalidate(req.accountId);
        throw error;
      })
      .finally(() => this.logFailedRequests(req.accountId, req.jobId));
  }
  /**
   * Whatever a pull came to, record what its pages asked for and did not get, by host. A refused
   * certificate or a picture that never arrived is otherwise seen only in a terminal.
   */
  private logFailedRequests(accountId: string, jobId?: string) {
    const requests = this.deps.driver.requestFailures?.(accountId) ?? [];
    if (requests.length)
      this.deps.log('site', 'page.requests_failed', { requests }, { accountId, jobId }, 'warn');
  }
}
