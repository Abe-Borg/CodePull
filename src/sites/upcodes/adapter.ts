import { createHash } from 'node:crypto';
import { blockedByStatus } from '../../browser/policy';
import { findCrossReferences } from '../../document/references';
import { flaggedBlocks } from '../../document/verify';
import { buildCapture } from '../../extract/build-tree';
import {
  harvestLinks,
  readIdentity,
  readLocated,
  readSelection,
  renderProbe,
  type DomCapture,
  type LocateSpec,
  type PageError,
} from '../../extract/page';
import {
  BlockedError,
  NetworkError,
  NoSelection,
  SectionNotFound,
  type BlockedSignal,
  type CaptureTarget,
  type CodeInfo,
  type OpenedPage,
  type PageCtx,
  type PageMeta,
  type ResolvedUrl,
  type SiteAdapter,
  type SourceCapture,
  type TypeSaved,
  type TocChapter,
} from '../adapter';
import { inspectSession } from './session';
import { focusSignInField, openSignIn, signInState, submitSignIn } from './sign-in';
import {
  ADAPTER_VERSION,
  HOME,
  allowedHosts,
  anchorFor,
  codeRootUrl,
  codesIndexUrl,
  forbidden,
  isViewer,
  loginAllowedHosts,
  parseViewerURL,
  permittedAutomated,
  permittedNavigation,
  permittedSignIn,
  refusedDestination,
  resolveUrl,
  splitSection,
} from './urls';

const NAME = 'UpCodes';
const states =
  'Alabama,Alaska,Arizona,Arkansas,California,Colorado,Connecticut,Delaware,Florida,Georgia,Hawaii,Idaho,Illinois,Indiana,Iowa,Kansas,Kentucky,Louisiana,Maine,Maryland,Massachusetts,Michigan,Minnesota,Mississippi,Missouri,Montana,Nebraska,Nevada,New Hampshire,New Jersey,New Mexico,New York,North Carolina,North Dakota,Ohio,Oklahoma,Oregon,Pennsylvania,Rhode Island,South Carolina,South Dakota,Tennessee,Texas,Utah,Vermont,Virginia,Washington,West Virginia,Wisconsin,Wyoming'.split(
    ',',
  );
const adoptionLabel = (text: string) =>
  /^Adopts (?:With|Without) Amendments(?:$|[\s:,—–-])/i.test(text) && text.length <= 250;
const edition = (slug: string, label: string) =>
  (slug.match(/(?:19|20)\d{2}/g) ?? label.match(/(?:19|20)\d{2}/g) ?? []).at(-1) ?? '';
const titled = (slug: string) =>
  slug
    .split('-')
    .map((w) =>
      w.length <= 3 && !/\d/.test(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1),
    )
    .join(' ');
type Probe = ReturnType<typeof renderProbe>;

/**
 * Keep the figures, diagrams and equations the reader found as the pictures the page drew. Each
 * captured gap line gains its image; one that could not be captured stays a gap and says why.
 * Returns the pictures by sha256.
 */
async function captureFigures(ctx: PageCtx, data: DomCapture): Promise<Record<string, Buffer>> {
  const targets = data.lines.flatMap((line, index) =>
    line.kind === 'gap' && line.capture ? [{ key: String(index), ...line.capture }] : [],
  );
  if (!targets.length) return {};
  const shots = await ctx.driver.captureElements(ctx.accountId, targets, ctx.signal);
  const images: Record<string, Buffer> = {};
  for (const target of targets) {
    const line = data.lines[Number(target.key)]!;
    if (line.kind !== 'gap') continue;
    const shot = shots.get(target.key);
    if (!shot) {
      line.detail +=
        ' It could not be kept as an image: the account window did not draw it, it was blank, or it did not fit in the window.';
      continue;
    }
    const sha256 = createHash('sha256').update(shot.png).digest('hex');
    line.image = {
      sha256,
      width: Math.round(shot.width * 100) / 100,
      height: Math.round(shot.height * 100) / 100,
      pixelWidth: shot.pixelWidth,
      pixelHeight: shot.pixelHeight,
    };
    images[sha256] = shot.png;
  }
  return images;
}
const withImages = <T extends { tree: { blocks: { type: string }[] } }>(
  capture: T,
  images: Record<string, Buffer>,
): T & { images?: Record<string, Buffer> } =>
  Object.keys(images).length ? { ...capture, images } : capture;

/**
 * For review: a picture of the source region of each block a check will flag, taken now, while the
 * page is open. An empty capture just means no picture. The page must not have changed meanwhile.
 */
async function cropFlagged(ctx: PageCtx, capture: SourceCapture, url: string): Promise<SourceCapture> {
  const { anchors, ...rest } = capture;
  const flagged = flaggedBlocks(capture.tree, capture.rawLines, capture.boundaryConfirmed);
  if (!flagged.length) return rest;
  const targets = flagged.flatMap((id) => (anchors?.[id] ? [{ key: id, ...anchors[id]! }] : []));
  const shots = targets.length
    ? await ctx.driver.captureElements(ctx.accountId, targets, ctx.signal).catch(() => new Map())
    : new Map();
  const crops: Record<string, Buffer> = {};
  if (ctx.driver.currentUrl(ctx.accountId) === url) for (const [id, shot] of shots) crops[id] = shot.png;
  return { ...rest, review: { flagged: flagged.length, crops } };
}
type Link = { path: string; label: string };

function locateSpec(target: CaptureTarget): LocateSpec {
  const kind = target.scope?.kind ?? 'section';
  const { base, path } = splitSection(target.section);
  const anchor = anchorFor(target);
  return {
    section: base,
    path,
    scope: kind === 'custom' ? 'section' : kind,
    anchors: [...new Set([base, anchor, 'section-' + base].filter(Boolean))],
  };
}
function pageFailure(error: PageError): never {
  if (error.error === 'section_not_found') throw new SectionNotFound(error.message, error.outline);
  throw new BlockedError(
    error.error === 'no_selection' || error.error === 'invalid'
      ? 'user_action_required'
      : 'layout_changed',
    error.message,
  );
}
async function settled(ctx: PageCtx, wholeChapter = false, timeoutMs = 30_000) {
  return ctx.driver.waitFor<Probe>(
    ctx.accountId,
    renderProbe,
    [1200],
    (p) => p.stable && (p.headings > 0 || (wholeChapter && p.chapters > 0) || p.quietFor > 6000),
    { timeoutMs, pollMs: 300, signal: ctx.signal },
  );
}
async function links(ctx: PageCtx, pattern: RegExp): Promise<Link[]> {
  const found = await ctx.driver.waitFor<Link[]>(
    ctx.accountId,
    harvestLinks,
    [4000],
    (all) => all.some((l) => pattern.test(l.path.split('#')[0]!)),
    { timeoutMs: 20_000, pollMs: 400, signal: ctx.signal },
  );
  return found ?? [];
}

/** What the page itself shows: a sign-in form, a human check, an access notice, a slow-down notice. */
async function readStop(ctx: PageCtx): Promise<BlockedSignal | null> {
  let health: ReturnType<typeof inspectSession>;
  try {
    health = await ctx.driver.evaluate<ReturnType<typeof inspectSession>>(ctx.accountId, inspectSession);
  } catch {
    return null;
  }
  if ('blocked' in health && health.blocked) return { reason: health.blocked, detail: health.reason };
  if (health.state === 'signed_out') return { reason: 'session_expired', detail: health.reason };
  return null;
}
async function detectBlocked(ctx: PageCtx): Promise<BlockedSignal | null> {
  const status = ctx.driver.status(ctx.accountId);
  const byStatus = blockedByStatus(status, NAME);
  // A human check is often served with an error status. Read the page before believing the status,
  // because a check stops every account and a denied page stops one.
  const shown = byStatus || status >= 400 ? await readStop(ctx) : null;
  if (shown?.reason === 'challenge') return shown;
  if (byStatus) return { reason: byStatus.reason, detail: byStatus.message };
  return shown ?? (await readStop(ctx));
}
async function stopIfBlocked(ctx: PageCtx) {
  const blocked = await detectBlocked(ctx);
  if (blocked) throw new BlockedError(blocked.reason, blocked.detail);
}
/** Judge a page that has just loaded by what it shows and by its status. Throws on every stop. */
async function judgeLoad(ctx: PageCtx, status: number) {
  if (status >= 400) {
    const shown = await readStop(ctx);
    if (shown?.reason === 'challenge') throw new BlockedError('challenge', shown.detail);
  }
  const stop = blockedByStatus(status, NAME);
  if (stop) throw stop;
  // A server fault is the site's trouble, not the account's. It is retried later, a few times.
  if (status >= 500)
    throw new NetworkError(NAME + ' answered with a server error (' + status + '). Trying again later.');
}
/** Load an index or contents page. Throws on every stop state. */
type SignInView = ReturnType<typeof signInState>;
type Health = ReturnType<typeof inspectSession>;
const verificationAsked = () =>
  new BlockedError(
    'user_action_required',
    NAME + ' asked for a verification code. CodePull does not answer those. Sign in by hand.',
  );
/**
 * Sign in with the saved password on the site's own form, at the paced rate. A human check, a
 * verification code or a third-party provider ends it: CodePull attempts none of them.
 */
async function signIn(ctx: PageCtx, type: TypeSaved): Promise<void> {
  const { driver, accountId, signal } = ctx;
  const view = () => driver.evaluate<SignInView>(accountId, signInState).catch(() => undefined);
  const health = () => driver.evaluate<Health>(accountId, inspectSession).catch(() => undefined);
  const settled = (until: (v: SignInView) => boolean, timeoutMs = 20_000) =>
    driver.waitFor<SignInView>(accountId, signInState, [], until, { timeoutMs, pollMs: 400, signal });
  const stopIfBlocked = (h: Health | undefined) => {
    if (h && 'blocked' in h && h.blocked) throw new BlockedError(h.blocked, h.reason);
  };
  const fill = async (field: 'username' | 'password') => {
    if (!(await driver.evaluate<boolean>(accountId, focusSignInField, [field])))
      throw new BlockedError('session_expired', NAME + "'s sign-in form changed. Sign in by hand.");
    await type(field);
  };
  const submit = async () => {
    // Submitting loads a page: it waits its turn like any other load.
    await driver.pace(accountId, signal);
    if (!(await driver.evaluate<boolean>(accountId, submitSignIn)))
      throw new BlockedError('session_expired', NAME + "'s sign-in form has no sign-in button.");
  };

  let form = await view();
  if (!form?.password && !form?.username) {
    // Start from the site's home page and follow its own sign-in link.
    const loaded = await driver.openSignIn(accountId, HOME, { signal });
    await judgeLoad(ctx, loaded.status);
    const now = await health();
    stopIfBlocked(now);
    if (now?.state === 'signed_in') return;
    form = await view();
    if (!form?.password && !form?.username && !form?.code) {
      await driver.pace(accountId, signal);
      if (!(await driver.evaluate<boolean>(accountId, openSignIn)))
        throw new BlockedError(
          'session_expired',
          'CodePull could not find the sign-in link on ' + NAME + '. Sign in by hand.',
        );
      form = await settled((v) => v.password || v.username || v.code);
      stopIfBlocked(await health());
      if (!form)
        throw new BlockedError(
          'session_expired',
          NAME +
            ' did not show its own sign-in form. If this account signs in through Google, Microsoft or Apple, sign in by hand.',
        );
    }
  }
  if (form.code) throw verificationAsked();
  if (form.username) await fill('username');
  if (!form.password) {
    // The address first, then the password on the next step.
    await submit();
    form = await settled((v) => v.password || v.code);
    stopIfBlocked(await health());
    if (form?.code) throw verificationAsked();
    if (!form?.password)
      throw new BlockedError(
        'session_expired',
        NAME +
          ' did not ask for a password. If this account signs in through Google, Microsoft or Apple, sign in by hand.',
      );
  }
  await fill('password');
  await submit();
  // The site answers with a new page: no form (signed in), a code field, or the form again, empty.
  const answer = await settled((v) => v.code || !v.password || !v.passwordFilled, 30_000);
  if (answer?.code) throw verificationAsked();
  if (answer?.password) {
    // An empty form again. Give a slow page a moment before calling the password refused.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const again = await view();
    if (again?.code) throw verificationAsked();
    if (again?.password && !again.passwordFilled && (await health())?.state !== 'signed_in')
      throw new BlockedError(
        'session_expired',
        NAME + ' did not accept the saved password. Save it again in Accounts, or sign in by hand.',
      );
  }
  const outcome = await driver.waitFor<Health>(
    accountId,
    inspectSession,
    [],
    (h) => h.state === 'signed_in' || ('blocked' in h && !!h.blocked),
    { timeoutMs: 15_000, pollMs: 500, signal },
  );
  stopIfBlocked(outcome);
  if (outcome?.state === 'signed_in') return;
  throw new BlockedError(
    'session_expired',
    NAME + ' did not confirm the sign-in. Sign in by hand in the account window.',
  );
}

async function openPlain(ctx: PageCtx, url: string) {
  const result = await ctx.driver.open(ctx.accountId, url, { signal: ctx.signal });
  await judgeLoad(ctx, result.status);
  return result;
}

export const upcodes: SiteAdapter = Object.freeze({
  id: 'upcodes',
  displayName: NAME,
  version: ADAPTER_VERSION,
  enabled: true,
  allowedHosts,
  loginAllowedHosts,
  forbiddenUrlPatterns: Object.freeze([forbidden]),
  // The sign-in address has not been confirmed. The user starts from the home page.
  loginUrl: HOME,
  homeUrl: HOME,
  permittedNavigation,
  permittedAutomated,
  permittedSignIn,
  refusedDestination,
  parseViewerURL,
  isViewer,
  adoptionLabel,
  findCrossReferences,
  resolveUrl,
  listJurisdictions: () => [
    ...states.map((name) => ({ slug: name.toLowerCase().replace(/ /g, '-'), name })),
    { slug: 'nfpa', name: 'NFPA model codes' },
  ],

  async listCodes(ctx: PageCtx, jurisdiction: string): Promise<CodeInfo[]> {
    await openPlain(ctx, codesIndexUrl(jurisdiction));
    const root = /^\/viewer\/[\w-]+\/[\w-]+\/?$/;
    const all = await links(ctx, root);
    await stopIfBlocked(ctx);
    const codes = new Map<string, CodeInfo>();
    for (const link of all) {
      const match = /^\/viewer\/([\w-]+)\/([\w-]+)(?:\/|$)/.exec(link.path.split('#')[0]!);
      if (!match) continue;
      const key = match[1] + '/' + match[2];
      const exact = root.test(link.path.split('#')[0]!);
      const known = codes.get(key);
      if (known && !(exact && link.label)) continue;
      codes.set(key, {
        jurisdiction: match[1]!.toLowerCase(),
        codeId: match[2]!.toLowerCase(),
        title: (exact && link.label) || known?.title || titled(match[2]!),
        edition: edition(match[2]!, link.label),
      });
    }
    return [...codes.values()];
  },

  async readToc(ctx: PageCtx, code: { jurisdiction: string; codeId: string }): Promise<TocChapter[]> {
    // codeRootUrl refuses anything that is not a short name, so the pattern below holds no
    // character with a meaning of its own.
    await openPlain(ctx, codeRootUrl(code.jurisdiction, code.codeId));
    const pattern = new RegExp(
      '^/viewer/' + code.jurisdiction + '/' + code.codeId + '/chapter/([\\w.-]+)/([\\w%-]+)/?$',
      'i',
    );
    const all = await links(ctx, pattern);
    await stopIfBlocked(ctx);
    const chapters = new Map<string, TocChapter>();
    for (const link of all) {
      const match = pattern.exec(link.path.split('#')[0]!);
      if (!match) continue;
      const key = match[1] + '/' + match[2];
      const known = chapters.get(key);
      // Prefer the label of the chapter link itself over a section link inside the chapter.
      if (!known || (!link.path.includes('#') && link.label.length > known.title.length))
        chapters.set(key, {
          n: match[1]!,
          slug: match[2]!,
          title: known?.title || link.label || titled(match[2]!),
        });
    }
    return [...chapters.values()];
  },

  async checkSession(ctx: PageCtx) {
    const blocked = blockedByStatus(ctx.driver.status(ctx.accountId), NAME);
    if (blocked)
      return {
        state: blocked.reason === 'session_expired' ? ('signed_out' as const) : ('unknown' as const),
        reason: blocked.message,
      };
    try {
      const { state, reason } = await ctx.driver.evaluate<ReturnType<typeof inspectSession>>(
        ctx.accountId,
        inspectSession,
      );
      return { state, reason };
    } catch {
      return { state: 'unknown' as const, reason: 'The account page is still loading.' };
    }
  },
  detectBlocked,
  signIn,

  isLoaded(ctx: PageCtx, resolved: ResolvedUrl): boolean {
    const { driver, accountId } = ctx;
    const status = driver.status(accountId);
    return (
      parseViewerURL(driver.currentUrl(accountId))?.chapterUrl === resolved.chapterUrl &&
      status >= 200 &&
      status < 400 &&
      !driver.isLoading(accountId) &&
      driver.pageAge(accountId) < 10 * 60_000
    );
  },

  async openSection(ctx: PageCtx, resolved, opts = {}): Promise<OpenedPage> {
    const { driver, accountId } = ctx;
    const reused = !!opts.reuseLoadedChapter && upcodes.isLoaded(ctx, resolved);
    if (reused) await driver.settle(accountId, ctx.signal);
    try {
      if (!reused) {
        const result = await driver.open(accountId, resolved.url, { signal: ctx.signal });
        await judgeLoad(ctx, result.status);
      }
      const probe = await settled(ctx, !!opts.wholeChapter);
      await stopIfBlocked(ctx);
      const finalUrl = driver.currentUrl(accountId);
      const identity = parseViewerURL(finalUrl);
      const wanted = parseViewerURL(resolved.chapterUrl);
      // Sent somewhere that is not a code page at all: the home page, an account page, a notice.
      // That is not "this section does not exist", so no search is started for it.
      if (!identity || !wanted)
        throw new BlockedError(
          'layout_changed',
          NAME +
            ' showed a different kind of page instead of the code. Open the account window to see what it says.',
        );
      if (identity.jurisdiction !== wanted.jurisdiction || identity.codeId !== wanted.codeId)
        throw new BlockedError(
          'not_found',
          NAME + ' opened a different code than the one requested. Check the code and jurisdiction.',
        );
      // A whole chapter may print only its heading, as a reserved chapter does.
      if (!probe || !(probe.headings || (opts.wholeChapter && probe.chapters)))
        throw new BlockedError(
          'layout_changed',
          'The page finished loading without any numbered section headings. It may need sign-in, or its layout has changed.',
        );
      return { finalUrl, chapterUrl: identity.chapterUrl, loadedAt: new Date().toISOString(), reused };
    } catch (error) {
      // What is showing is a stop page or an unreadable one, even if it sits at the chapter's
      // address. The next pull must load the chapter afresh, not read this again.
      if (error instanceof BlockedError) driver.invalidate(accountId);
      throw error;
    }
  },

  async extractPageMeta(ctx: PageCtx, opened: OpenedPage, wantedEdition: string): Promise<PageMeta> {
    const identity = parseViewerURL(opened.finalUrl);
    if (!identity) throw new BlockedError('layout_changed', 'The open page is not a code viewer page.');
    const page = await ctx.driver.evaluate<ReturnType<typeof readIdentity>>(
      ctx.accountId,
      readIdentity,
      [wantedEdition],
    );
    const banner = page.adoption;
    return {
      jurisdiction: identity.jurisdiction,
      codeId: identity.codeId,
      edition: edition(identity.codeId, page.title ?? ''),
      title: page.title,
      chapterLabel: page.chapter,
      adoptionBannerRaw: banner,
      adoptionStatus: !banner
        ? 'unknown'
        : /^Adopts Without Amendments/i.test(banner)
          ? 'without_amendments'
          : 'with_amendments',
      outline: page.outline,
      sourceUrl: identity.chapterUrl,
    };
  },

  async extractSection(ctx: PageCtx, opened: OpenedPage, target: CaptureTarget) {
    const { driver, accountId } = ctx;
    const url = driver.currentUrl(accountId);
    const identity = parseViewerURL(url);
    // A whole chapter can be long. Reading it may take longer than a section, and its capture is
    // larger; the comparison with Chromium's own reading is the same.
    const whole = target.scope?.kind === 'chapter';
    const data = await driver.evaluate<DomCapture | PageError>(
      accountId,
      readLocated,
      [locateSpec(target), target.edition],
      whole ? { timeoutMs: 90_000 } : undefined,
    );
    if ('error' in data) pageFailure(data);
    await driver.renderedMarkers(accountId, data);
    const images = await captureFigures(ctx, data);
    if (driver.currentUrl(accountId) !== url || driver.isLoading(accountId))
      throw new BlockedError('layout_changed', 'The page changed during capture. The pull was stopped.');
    if (Buffer.byteLength(JSON.stringify(data)) > (whole ? 60_000_000 : 5_000_000))
      throw new BlockedError('layout_changed', 'The section exceeds the capture size limit.');
    // Provenance names the section itself, whichever fragment the reused chapter page was opened with.
    const anchor = anchorFor(target);
    const source = identity && {
      ...identity,
      anchor,
      sourceUrl: identity.chapterUrl + (anchor ? '#' + encodeURI(anchor) : ''),
    };
    ctx.log('extract.section', {
      lines: data.lines.length,
      signals: data.signals,
      reused: opened.reused,
    });
    return cropFlagged(
      ctx,
      withImages(buildCapture(source, target, data, ADAPTER_VERSION), images),
      url,
    );
  },

  async captureSelection(ctx: PageCtx, target: CaptureTarget, confirmedBanner?: string) {
    const { driver, accountId } = ctx;
    const url = driver.currentUrl(accountId);
    const stop = blockedByStatus(driver.status(accountId), NAME);
    if (stop) throw stop;
    await stopIfBlocked(ctx);
    if (!parseViewerURL(url))
      throw new BlockedError(
        'user_action_required',
        'Open the codebook viewer and select the requested section.',
      );
    if (driver.isLoading(accountId))
      throw new BlockedError(
        'user_action_required',
        'Wait for the selected viewer page to finish loading.',
      );
    let data: DomCapture | PageError;
    try {
      data = await driver.evaluate<DomCapture | PageError>(accountId, readSelection, [
        target.edition,
        confirmedBanner,
      ]);
    } catch (error) {
      throw new BlockedError(
        'user_action_required',
        error instanceof Error ? error.message : 'The viewer could not read the selection.',
      );
    }
    if ('error' in data) {
      if (data.error === 'no_selection') throw new NoSelection(data.message);
      throw new BlockedError('user_action_required', data.message);
    }
    await driver.renderedMarkers(accountId, data);
    const images = await captureFigures(ctx, data);
    if (driver.currentUrl(accountId) !== url || driver.isLoading(accountId))
      throw new BlockedError(
        'layout_changed',
        'The page changed during capture. Select the section again.',
      );
    if (Buffer.byteLength(JSON.stringify(data)) > 5_000_000)
      throw new BlockedError('layout_changed', 'The selected section exceeds the capture size limit.');
    return cropFlagged(
      ctx,
      withImages(buildCapture(parseViewerURL(url), target, data, ADAPTER_VERSION), images),
      url,
    );
  },
} satisfies SiteAdapter & { isViewer(url: string): boolean; adoptionLabel(text: string): boolean });
