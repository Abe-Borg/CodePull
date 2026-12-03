import path from 'node:path';
import { BrowserWindow, WebContentsView, session, type Event, type WebContents } from 'electron';
import { readRenderedMarkers } from '../extract/rendered-markers';
import {
  elementBox,
  renderProbe,
  scrollStep,
  type DomCapture,
  type ScrollReport,
} from '../extract/page';
import {
  BlockedError,
  Halted,
  NetworkError,
  PageTimeout,
  PICTURE_LIMIT,
  type CaptureRequest,
  type CapturedImage,
  type SiteDriver,
  type WholePage,
} from '../sites/adapter';
import { loggedAddress } from '../main/log';
import { focusedField } from '../sites/upcodes/sign-in';
import { PAGE_ANSWER, PAGE_PROGRAM, isolated, pageScript, unwrap } from './isolated';
import { scrollBudget, type Pacing } from './pacing';
import { partitionFor } from './policy';

/** The part of a site module the browser needs: where an account may go, and where it starts. */
export interface SitePolicy {
  readonly displayName: string;
  readonly homeUrl: string;
  readonly loginUrl: string;
  readonly allowedHosts: readonly string[];
  permittedNavigation(url: string, interactive?: boolean): boolean;
  /** The pages app code may load by itself. */
  permittedAutomated(url: string): boolean;
  /** Where a sign-in with the saved password may start. */
  permittedSignIn(url: string): boolean;
  /** Why the site sent an automated load to an address that was refused. */
  refusedDestination(url: string): BlockedError['reason'];
  /** Whether `text` is the complete printed adoption label of a viewer page. */
  adoptionLabel?(text: string): boolean;
  isViewer?(url: string): boolean;
}

const secure = {
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  webSecurity: true,
  allowRunningInsecureContent: false,
  webviewTag: false,
  spellcheck: false,
  devTools: false,
};
const toolbarHeight = 88;
/** The account view's preload: it runs page programs while a page is still loading its pictures. */
const PAGE_RELAY = path.join(__dirname, 'page-relay.js');
const IDLE_MS = 10 * 60_000;
const EVALUATE_MS = 20_000;
/** At most this many pictures are captured from one page read, whoever asks. */
const MAX_CAPTURES = PICTURE_LIMIT.chapter;
/** Scrolling through a page: the wait after each step, and the most steps one page may take. */
const SCROLL_STEP_MS = 120;
const MAX_SCROLL_STEPS = 4000;
/** A page whose text shrinks below this share of the most it held removes text as it scrolls. */
const SHRINK_RATIO = 0.8;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** A picture of one flat colour holds nothing to compare: the view drew no content there. */
function blank(image: Electron.NativeImage): boolean {
  const bitmap = image.toBitmap();
  if (bitmap.length < 4) return true;
  const [b, g, r] = [bitmap[0]!, bitmap[1]!, bitmap[2]!];
  for (let i = 4; i + 2 < bitmap.length; i += 4)
    if (
      Math.abs(bitmap[i]! - b) > 6 ||
      Math.abs(bitmap[i + 1]! - g) > 6 ||
      Math.abs(bitmap[i + 2]! - r) > 6
    )
      return false;
  return true;
}
const toolbar = (site: string) =>
  `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action https://controls.invalid"><title>CodePull account browser</title>
<style>*{box-sizing:border-box}body{margin:0;background:#f7f8f5;color:#243930;font:14px system-ui}nav{display:flex;align-items:center;gap:8px;padding:10px 14px 5px}a,button{border:1px solid #c6d2c9;border-radius:5px;padding:6px 10px;background:white;text-decoration:none;color:#243930;white-space:nowrap;font:inherit}a.primary{background:#00794c;border-color:#00794c;color:white}form{display:flex;gap:5px;flex:1}input{flex:1;min-width:80px;border:1px solid #c6d2c9;border-radius:5px;padding:6px 9px;font:inherit}p{margin:3px 14px;color:#3d5349;font-size:12px}a:focus-visible,input:focus-visible,button:focus-visible{outline:2px solid #00794c}</style>
<nav aria-label="Account browser"><a href="https://controls.invalid/back" aria-label="Back">←</a><a href="https://controls.invalid/forward" aria-label="Forward">→</a><form action="https://controls.invalid/go"><input type="url" id="address" name="address" aria-label="${site} address" placeholder="https://" required><button>Open</button></form><a href="https://controls.invalid/banner" title="Identify the selected adoption label for a model-text request">Use selected banner</a><a class="primary" href="https://controls.invalid/return">Done</a></nav>
<p id="status" role="status">Sign in to ${site} with your own account, then choose Done. CodePull never sees your password.</p>`;

interface AccountView {
  accountId: string;
  site: SitePolicy;
  host: BrowserWindow;
  view: WebContentsView;
  status: number;
  lastUsed: number;
  /** When the main document last loaded. */
  loadedAt: number;
  /**
   * The page showing has been read in whole (its DOM is ready). Its pictures and other parts may
   * still be arriving. Cleared when another document takes its place or the load fails.
   */
  parsed: boolean;
  /**
   * Another document is on its way in place of the one showing: a navigation has started and has
   * not yet replaced it, failed or been cancelled.
   */
  leaving: boolean;
  /** Page programs sent through the preload, waiting for their answers, by number. */
  asked: Map<number, (answer: unknown) => void>;
  /** The preload failed in this view: page programs go the usual way, which waits for the load. */
  noRelay?: boolean;
  busy: number;
  navigationError?: BlockedError;
  /**
   * A navigation the page tried by itself, while app code had it, to a purchase, sign-up or
   * sign-in address, and that was refused. No load was waiting to be told, so it is kept for
   * whoever reads the page next. Cleared when a page loads.
   */
  refused?: BlockedError;
  /** Rejects the navigation in flight when the guard stops it. */
  abortNavigation?: (error: Error) => void;
  banner?: { url: string; text: string };
  closing?: boolean;
  /** Shown, without focus, only so that a screenshot could be taken. Hidden again afterwards. */
  shownToLook?: boolean;
  /** Shown to the user, minimized or not. Only `reveal` and `hide` set it. */
  shown?: boolean;
  /** Minimized by the user when app code put it on screen to draw: put back down afterwards. */
  lowerAfter?: boolean;
  /** How the last main-frame load that failed failed: Chromium's error code and name. */
  failed?: { code: number; error: string };
  /** When the page stopped answering, while it does not. */
  unresponsiveAt?: number;
  /**
   * What the last scroll through the open page found, so the same page is not scrolled twice. A
   * page is its load and its address: a route change inside the page shows another page.
   */
  scrolled?: { loadedAt: number; url: string; result: WholePage };
}
function publicAddress(value: string) {
  try {
    const u = new URL(value);
    return u.origin + u.pathname + (/^#[\w.()_-]{1,100}$/.test(u.hash) ? u.hash : '');
  } catch {
    return '';
  }
}
const withoutHash = (value: string) => value.split('#')[0];
let question = 0;

export interface DriverEvents {
  /** The user chose Done or closed the account window. */
  done(accountId: string): void;
  /** A window was shown or hidden. */
  changed(): void;
  /** True unless the user opened this account's window themselves. App code drives it, they watch. */
  controlled(accountId: string): boolean;
  /**
   * Something happened to an account's page that a diagnostics export should show: a load, a
   * failed load, a refused address, a page that stopped answering or whose renderer went away.
   * Hosts, paths, codes and times only.
   */
  logged(
    accountId: string,
    event: string,
    data: Record<string, unknown>,
    level?: 'info' | 'warn' | 'error',
  ): void;
}

/**
 * One WebContentsView per active account, each in its own persistent partition. Views load only
 * what the site policy permits, run with Chromium's sandbox, and deny every permission and download.
 */
/** A request a page made that did not arrive: which host, how it failed, what it was for. */
export interface RequestFailure {
  host: string;
  error: string;
  type: string;
  count: number;
}

export class ElectronViewDriver {
  private views = new Map<string, AccountView>();
  private configured = new WeakMap<Electron.Session, { accountId: string }>();
  /** Requests each account's pages made that failed, counted by host, error and kind. */
  private failures = new Map<string, Map<string, RequestFailure>>();
  /**
   * Note a failed request. Only the host is kept, never a path or a query. A request the app or
   * the page itself called off says nothing about the network, so it is left out.
   */
  private noteFailure(accountId: string, url: string, error: string, type: string) {
    if (/ERR_ABORTED|ERR_BLOCKED_BY_CLIENT|ERR_CACHE_MISS/.test(error)) return;
    let host: string;
    try {
      host = new URL(url).hostname;
    } catch {
      return;
    }
    if (!host) return;
    const seen = this.failures.get(accountId) ?? new Map<string, RequestFailure>();
    this.failures.set(accountId, seen);
    const key = host + ' ' + error + ' ' + type;
    const known = seen.get(key);
    if (known) known.count++;
    else if (seen.size < 200) seen.set(key, { host, error, type, count: 1 });
  }
  /**
   * The requests this account's pages made that failed since this was last asked, the most
   * frequent first, and forgets them. A certificate the machine does not trust shows here as
   * `net::ERR_CERT_AUTHORITY_INVALID` with the host that presented it.
   */
  requestFailures(accountId: string): RequestFailure[] {
    const seen = this.failures.get(accountId);
    this.failures.delete(accountId);
    return seen ? [...seen.values()].sort((a, b) => b.count - a.count).slice(0, 20) : [];
  }
  private events: DriverEvents = {
    done() {},
    changed() {},
    controlled: () => false,
    logged() {},
  };
  /** Record something about an account's page in the app's log. Never throws. */
  note(
    accountId: string,
    event: string,
    data: Record<string, unknown>,
    level?: 'info' | 'warn' | 'error',
  ) {
    try {
      this.events.logged(accountId, event, data, level);
    } catch {
      // Logging must never break the work it describes.
    }
  }
  /** How the last failed main-frame load of this account's page failed, if the last load did. */
  loadFailure(accountId: string): { code: number; error: string } | undefined {
    return this.views.get(accountId)?.failed;
  }
  /** Set when the app is quitting, so account windows close instead of hiding. */
  quitting = false;
  constructor(private siteFor: (accountId: string) => SitePolicy) {}
  on(events: Partial<DriverEvents>) {
    this.events = { ...this.events, ...events };
  }
  private async setToolbar(a: AccountView, text?: string) {
    if (a.host.isDestroyed()) return;
    const address = publicAddress(a.view.webContents.getURL());
    await isolated(
      a.host.webContents,
      (url: string, message?: string) => {
        const input = document.getElementById('address') as HTMLInputElement | null;
        if (input && document.activeElement !== input) input.value = url;
        if (message && document.getElementById('status'))
          document.getElementById('status')!.textContent = message;
      },
      [address, text],
      false,
    ).catch(() => {});
  }
  /** Show a line of status in the account window's toolbar. */
  announce(accountId: string, text: string) {
    const a = this.views.get(accountId);
    if (a) void this.setToolbar(a, text);
  }
  /**
   * The window is open: on screen, or minimized to the taskbar. Minimizing is not closing. On
   * Windows Electron's `isVisible` is false for a minimized window, so that alone is not the answer.
   */
  private isOpen(a: AccountView) {
    return !a.host.isDestroyed() && (a.host.isVisible() || (!!a.shown && a.host.isMinimized()));
  }
  /** On screen and not minimized: the page draws. A minimized window draws nothing, as a hidden one. */
  private drawing(a: AccountView) {
    return !a.host.isDestroyed() && a.host.isVisible() && !a.host.isMinimized();
  }
  /** The user has this window: it is open, and they opened it. A watch window is never theirs. */
  private interactive(a: AccountView) {
    return this.isOpen(a) && !this.events.controlled(a.accountId);
  }
  private reveal(a: AccountView, focus: boolean) {
    a.shown = true;
    if (focus) {
      // The user opened it: whatever app code meant to put back down afterwards stays up.
      a.lowerAfter = false;
      a.host.show();
      if (a.host.isMinimized()) a.host.restore();
      a.host.focus();
    } else a.host.showInactive();
  }
  /**
   * Put the window on screen without the focus, so that the page draws. A window the user minimized
   * comes up without the focus (`showInactive` restores it on Windows) and `stopLooking` puts it back
   * down: a minimized window draws nothing, so a page that loads as it is read would load nothing.
   */
  private showToDraw(a: AccountView) {
    if (this.isOpen(a) && a.host.isMinimized()) a.lowerAfter = true;
    a.shownToLook = true;
    this.reveal(a, false);
    // Elsewhere `showInactive` may leave a minimized window down. Windows never gets here.
    if (a.host.isMinimized()) a.host.restore();
    this.events.changed();
  }
  private stop(a: AccountView, error: BlockedError) {
    a.navigationError = error;
    // Sent to a purchase, sign-up or sign-in page while app code had the page: what is left of the
    // page is not the code. A person browsing, or an address of any other kind, is not that.
    if (!this.interactive(a) && (error.reason === 'paywall' || error.reason === 'session_expired'))
      a.refused = error;
    a.abortNavigation?.(error);
    void this.setToolbar(a, error.message);
  }
  private create(accountId: string, label: string): AccountView {
    const site = this.siteFor(accountId);
    const partition = partitionFor(accountId),
      profile = session.fromPartition(partition);
    if (!this.configured.has(profile)) {
      this.configured.set(profile, { accountId });
      profile.setPermissionCheckHandler(() => false);
      profile.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
      profile.on('will-download', (event) => event.preventDefault());
      profile.webRequest.onBeforeRequest((details, done) => {
        // Stop purchase, trial and sign-up routes before any request leaves, including form posts.
        const current = this.views.get(accountId);
        const interactive = !!current && this.interactive(current);
        let siteRequest = false;
        try {
          siteRequest = site.allowedHosts.includes(new URL(details.url).hostname);
        } catch {}
        const block =
          details.resourceType === 'mainFrame'
            ? !site.permittedNavigation(details.url, interactive)
            : siteRequest &&
              // A frame is a page inside the page: hold it to the same rule as the page.
              (details.method !== 'GET' || details.resourceType === 'subFrame') &&
              !site.permittedNavigation(details.url, interactive);
        done({ cancel: block });
      });
      // What the page asked for and did not get, by host: a picture that never arrived, or a
      // connection whose certificate was refused. Nothing is done about it here; it is recorded.
      profile.webRequest.onErrorOccurred((details) =>
        this.noteFailure(accountId, details.url, details.error, details.resourceType),
      );
    }
    const host = new BrowserWindow({
      title: 'CodePull · ' + label,
      width: 1120,
      height: 850,
      minWidth: 720,
      minHeight: 450,
      show: false,
      autoHideMenuBar: true,
      webPreferences: { ...secure, partition: 'codepull-toolbar-' + accountId },
    });
    host.setMenu(null);
    host.on('page-title-updated', (event) => event.preventDefault());
    const view = new WebContentsView({
      webPreferences: {
        ...secure,
        partition,
        backgroundThrottling: false,
        navigateOnDragDrop: false,
        // Runs in its own world in the top document only; it gives the page nothing.
        preload: PAGE_RELAY,
      },
    });
    const wc = view.webContents;
    const a: AccountView = {
      accountId,
      site,
      host,
      view,
      status: 0,
      lastUsed: Date.now(),
      loadedAt: 0,
      parsed: false,
      leaving: false,
      asked: new Map(),
      busy: 0,
    };
    this.views.set(accountId, a);
    host.contentView.addChildView(view);
    const resize = () => {
      const [w, h] = host.getContentSize();
      view.setBounds({ x: 0, y: toolbarHeight, width: w!, height: Math.max(0, h! - toolbarHeight) });
    };
    resize();
    host.on('resize', resize);
    const refuse = (url: string) => {
      // When app code was loading the page, where the site tried to send it says why it stopped.
      const reason = this.interactive(a) ? 'user_action_required' : site.refusedDestination(url);
      this.note(
        accountId,
        'page.refused',
        { reason, address: loggedAddress(url), byUser: this.interactive(a) },
        'warn',
      );
      this.stop(
        a,
        new BlockedError(
          reason,
          reason === 'paywall'
            ? site.displayName +
                ' sent this account to a purchase or sign-up page instead of the code. CodePull did not open it.'
            : reason === 'session_expired'
              ? site.displayName + ' sent this account to a sign-in page.'
              : 'This address is outside the supported ' +
                site.displayName +
                ' account and viewer pages.',
        ),
      );
    };
    const guard = (event: Event, url: string) => {
      if (site.permittedNavigation(url, this.interactive(a))) return;
      event.preventDefault();
      refuse(url);
    };
    wc.on('will-navigate', (e, url) => guard(e, url));
    wc.on('will-redirect', (e, url, _inPlace, isMain) => {
      if (isMain) guard(e, url);
    });
    wc.setWindowOpenHandler(({ url }) => {
      // Sign-in providers may open a window. Only while the user is present, only to permitted hosts.
      if (this.interactive(a) && site.permittedNavigation(url, true))
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            parent: host,
            width: 520,
            height: 680,
            autoHideMenuBar: true,
            webPreferences: { ...secure, partition },
          },
        };
      void this.setToolbar(
        a,
        'Pop-up blocked. Open a ' + site.displayName + ' address in the address bar.',
      );
      return { action: 'deny' };
    });
    wc.on('did-create-window', (child) => {
      child.setMenu(null);
      child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      const childGuard = (event: Event, url: string) => {
        if (!site.permittedNavigation(url, true)) event.preventDefault();
      };
      child.webContents.on('will-navigate', (e, url) => childGuard(e, url));
      child.webContents.on('will-redirect', (e, url) => childGuard(e, url));
      child.webContents.on('will-attach-webview', (e) => e.preventDefault());
    });
    wc.on('will-attach-webview', (e) => e.preventDefault());
    wc.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) a.leaving = true;
    });
    // A navigation that ended without replacing the page: cancelled, refused or failed early.
    wc.on('did-fail-provisional-load', (_e, _code, _description, _url, isMain) => {
      if (isMain) a.leaving = false;
    });
    wc.on('dom-ready', () => (a.parsed = true));
    // Nothing is loading, so nothing is on its way.
    wc.on('did-stop-loading', () => (a.leaving = false));
    wc.on('preload-error', () => {
      if (!a.noRelay) this.note(accountId, 'page.preload_failed', {}, 'warn');
      a.noRelay = true;
    });
    wc.on('render-process-gone', (_e, details) => {
      this.note(
        accountId,
        'page.gone',
        { reason: details.reason, exitCode: details.exitCode, address: loggedAddress(wc.getURL()) },
        details.reason === 'clean-exit' ? 'info' : 'error',
      );
      this.pageGone(a);
    });
    wc.on('unresponsive', () => {
      a.unresponsiveAt = Date.now();
      this.note(accountId, 'page.unresponsive', { address: loggedAddress(wc.getURL()) }, 'warn');
    });
    wc.on('responsive', () => {
      if (!a.unresponsiveAt) return;
      this.note(accountId, 'page.responsive', { ms: Date.now() - a.unresponsiveAt });
      a.unresponsiveAt = undefined;
    });
    wc.on('destroyed', () => this.pageGone(a));
    wc.ipc.on(PAGE_ANSWER, (event, id: unknown, answer: unknown) => {
      // Only the top document's preload answers, and only what it was asked.
      if (typeof id !== 'number' || wc.isDestroyed() || event.senderFrame !== wc.mainFrame) return;
      a.asked.get(id)?.(answer);
    });
    wc.on('did-navigate', (_e, _url, status) => {
      this.pageGone(a);
      a.status = status;
      a.failed = undefined;
      a.navigationError = undefined;
      a.refused = undefined;
      a.banner = undefined;
      a.lastUsed = Date.now();
      a.loadedAt = Date.now();
      void this.setToolbar(a);
    });
    wc.on('did-navigate-in-page', (_e, url, isMain) => {
      if (!isMain) return;
      // Another page shown without a load, such as a chapter opened by the site's own router: what
      // was found by scrolling the last one says nothing about it.
      if (a.scrolled && a.scrolled.url !== withoutHash(url)) a.scrolled = undefined;
      if (!site.permittedNavigation(url, this.interactive(a))) {
        // A route change inside the page cannot be cancelled like a navigation. Undo it.
        if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
        refuse(url);
        return;
      }
      void this.setToolbar(a);
    });
    wc.on('did-fail-load', (_e, code, description, url, isMain) => {
      if (!isMain || code === -3) return;
      a.failed = { code, error: /^[A-Z_]{1,60}$/.test(description) ? description : 'ERR' };
      this.note(
        accountId,
        'page.failed',
        { ...a.failed, address: loggedAddress(url), byUser: this.interactive(a) },
        'warn',
      );
      // Whatever was open is gone: the view now shows a browser error page.
      this.pageGone(a);
      a.status = 0;
      a.loadedAt = 0;
      const failure = new NetworkError(
        'The account browser could not load this page. Check the address and network connection.',
      );
      a.abortNavigation?.(failure);
      void this.setToolbar(a, failure.message);
    });
    host.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    host.webContents.on('will-navigate', (e, value) => {
      e.preventDefault();
      const u = new URL(value);
      if (u.origin !== 'https://controls.invalid') return;
      if (u.pathname === '/return') return this.hide(accountId, true);
      // A window the user did not open is for watching.
      if (this.events.controlled(accountId))
        return void this.setToolbar(
          a,
          'This window is for watching CodePull work. To browse, open this account from Accounts.',
        );
      const history = wc.navigationHistory;
      if (u.pathname === '/back' && history.canGoBack()) history.goBack();
      if (u.pathname === '/forward' && history.canGoForward()) history.goForward();
      if (u.pathname === '/banner') this.identifyBanner(a);
      if (u.pathname === '/go') {
        const url = u.searchParams.get('address') ?? '';
        if (site.permittedNavigation(url, true))
          void wc.loadURL(url).catch(() => this.setToolbar(a, 'Could not open the supplied address.'));
        else void this.setToolbar(a, 'Enter an HTTPS ' + site.displayName + ' address.');
      }
    });
    host.webContents.on('will-redirect', (e) => e.preventDefault());
    host.on('close', (event) => {
      // Closing the window ends the visit, not the session: queued pulls keep their loaded page.
      if (a.closing || this.quitting) return;
      event.preventDefault();
      this.hide(accountId, true);
    });
    host.on('closed', () => {
      if (this.views.get(accountId) === a) this.views.delete(accountId);
      if (!wc.isDestroyed()) wc.close();
    });
    void host
      .loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(toolbar(site.displayName)))
      .catch(() => {});
    return a;
  }
  /** The document showing was replaced or lost. What was asked of it will not be answered. */
  private pageGone(a: AccountView) {
    a.parsed = false;
    a.leaving = false;
    const gone = { error: 'The page changed before it answered.' };
    for (const settle of [...a.asked.values()]) settle(gone);
    a.asked.clear();
  }
  /**
   * A page that is read in and is not being replaced, whose load has not finished: a picture or
   * another part of it is still arriving. Electron would hold a page program until it all had.
   */
  private stillArriving(a: AccountView): boolean {
    const wc = a.view.webContents;
    return this.ready(a) && !a.noRelay && a.status > 0 && !wc.isDestroyed() && wc.isLoadingMainFrame();
  }
  /** The page showing is read in, and no other document is on its way to replace it. */
  private ready(a: AccountView): boolean {
    return a.parsed && !a.leaving;
  }
  /**
   * Run a page program at once through the view's preload, in the same isolated world as
   * `isolated()`. `forget` drops a question that is no longer waited for.
   */
  private ask<T>(a: AccountView, main: Function, args: unknown[]) {
    const id = ++question;
    const answer = new Promise<T>((resolve, reject) => {
      a.asked.set(id, (value) => {
        a.asked.delete(id);
        try {
          resolve(unwrap<T>(value));
        } catch (error) {
          reject(error);
        }
      });
      try {
        a.view.webContents.mainFrame.send(PAGE_PROGRAM, id, pageScript(main, args));
      } catch {
        a.asked.get(id)?.(undefined);
      }
    });
    return { answer, forget: () => a.asked.delete(id) };
  }
  private identifyBanner(a: AccountView) {
    const wc = a.view.webContents,
      source = wc.getURL();
    if (a.site.isViewer && !a.site.isViewer(source)) {
      void this.setToolbar(a, 'Open the code viewer before selecting its adoption label.');
      return;
    }
    void isolated<string>(
      wc,
      () => window.getSelection()?.toString().replace(/\s+/g, ' ').trim().slice(0, 260) ?? '',
      [],
      false,
    )
      .then((text) => {
        if (!text || source !== wc.getURL() || !a.site.adoptionLabel?.(text)) {
          void this.setToolbar(
            a,
            'Select the complete printed adoption label on the page, then choose Use selected banner.',
          );
          return;
        }
        a.banner = { url: source, text };
        void this.setToolbar(
          a,
          'Adoption label identified. Now select the entire requested section and choose Done.',
        );
      })
      .catch(() => this.setToolbar(a, 'The selected adoption label could not be read.'));
  }
  private require(accountId: string): AccountView {
    const a = this.views.get(accountId);
    if (!a || a.host.isDestroyed() || a.view.webContents.isDestroyed())
      throw new BlockedError('user_action_required', 'Open the account browser first.');
    return a;
  }
  private ensure(accountId: string, label = 'Account'): AccountView {
    const existing = this.views.get(accountId);
    if (existing && !existing.host.isDestroyed() && !existing.view.webContents.isDestroyed())
      return existing;
    return this.create(accountId, label);
  }
  has(accountId: string) {
    const a = this.views.get(accountId);
    return !!a && !a.host.isDestroyed();
  }
  /** Open for the user, minimized or not. */
  isWindowVisible(accountId: string) {
    const a = this.views.get(accountId);
    return !!a && this.isOpen(a);
  }
  /**
   * Show the account's window for the user: sign-in, capture by hand, or watching a pull.
   * With `navigate` false nothing is loaded: a watch window shows whatever app code loads next.
   */
  async show(
    accountId: string,
    label: string,
    url?: string,
    focus = true,
    navigate = true,
  ): Promise<void> {
    const site = this.siteFor(accountId);
    if (url && !site.permittedNavigation(url, true))
      throw new BlockedError('user_action_required', 'Enter an HTTPS ' + site.displayName + ' address.');
    const existed = this.has(accountId);
    const a = this.ensure(accountId, label);
    // Shown without the focus, a window the user minimized stays down: a watch window shows itself
    // at each pull, and must not pull itself back up each time.
    if (focus || !(this.isOpen(a) && a.host.isMinimized())) this.reveal(a, focus);
    this.events.changed();
    const wc = a.view.webContents;
    const desired = !navigate ? undefined : url || (!existed || !wc.getURL() ? site.homeUrl : undefined);
    if (desired && desired !== wc.getURL()) {
      try {
        await wc.loadURL(desired);
      } catch {
        throw (
          a.navigationError ??
          new BlockedError(
            'user_action_required',
            site.displayName + ' could not be opened. Check the connection and account window.',
          )
        );
      }
    }
  }
  hide(accountId: string, byUser = false) {
    const a = this.views.get(accountId);
    if (!a || a.host.isDestroyed()) return;
    const wasVisible = this.isOpen(a);
    a.host.hide();
    a.shown = false;
    a.lowerAfter = false;
    if (wasVisible) this.events.changed();
    if (byUser) {
      const main = BrowserWindow.getAllWindows().find(
        (w) => w !== a.host && !w.isDestroyed() && w.getParentWindow() !== a.host && w.isVisible(),
      );
      main?.focus();
      this.events.done(accountId);
    }
  }
  /** Automated page load. The caller has already waited for pacing. */
  async open(
    accountId: string,
    url: string,
    opts: { timeoutMs?: number; signal?: AbortSignal; label?: string; signIn?: boolean } = {},
  ): Promise<{ status: number; url: string }> {
    const site = this.siteFor(accountId);
    // App code loads codes, chapters and code lists, and to sign in, the site's home or sign-in
    // page. Nothing a tool or a page says widens that.
    if (!(opts.signIn ? site.permittedSignIn(url) : site.permittedAutomated(url)))
      throw new BlockedError(
        'user_action_required',
        'This address is outside the supported ' + site.displayName + ' viewer pages.',
      );
    const a = this.ensure(accountId, opts.label);
    const wc = a.view.webContents;
    a.navigationError = undefined;
    a.refused = undefined;
    a.failed = undefined;
    a.busy++;
    try {
      // The same document with another fragment would only scroll. A page load must fetch the page.
      // After a failed load the view holds a browser error page, which a plain load replaces.
      const sameDocument =
        a.status > 0 && !!wc.getURL() && withoutHash(wc.getURL()) === withoutHash(url);
      if (sameDocument && wc.getURL() !== url) await wc.loadURL(url).catch(() => {});
      // Let a document that is still arriving, such as a browser error page, finish being replaced.
      if (wc.isLoadingMainFrame()) wc.stop();
      await new Promise<void>((resolve, reject) => {
        let grace: NodeJS.Timeout | undefined;
        // Only events that follow this navigation's own HTTP response count as its outcome.
        let committed = false;
        const finish = (error?: Error) => {
          clearTimeout(timer);
          clearTimeout(grace);
          wc.off('did-navigate', onNavigate);
          wc.off('did-finish-load', onFinish);
          wc.off('dom-ready', onDom);
          wc.off('destroyed', onGone);
          opts.signal?.removeEventListener('abort', onAbort);
          a.abortNavigation = undefined;
          if (error) reject(error);
          else resolve();
        };
        const onNavigate = (_e: Event, _url: string, code: number) => {
          if (code > 0) committed = true;
        };
        const onFinish = () => {
          if (committed) finish();
        };
        // A page whose last tracker never settles is still readable once its document is.
        const onDom = () => {
          if (!committed) return;
          clearTimeout(grace);
          grace = setTimeout(() => finish(), 8000);
        };
        const onGone = () => finish(new NetworkError('The account browser was closed.'));
        const onAbort = () => {
          if (!wc.isDestroyed()) wc.stop();
          finish(new Error('Cancelled.'));
        };
        const timer = setTimeout(() => {
          if (!wc.isDestroyed()) wc.stop();
          finish(new NetworkError('The page took too long to load.'));
        }, opts.timeoutMs ?? 45_000);
        a.abortNavigation = (error) => finish(error);
        wc.on('did-navigate', onNavigate);
        wc.on('did-finish-load', onFinish);
        wc.on('dom-ready', onDom);
        wc.on('destroyed', onGone);
        if (opts.signal?.aborted) return onAbort();
        opts.signal?.addEventListener('abort', onAbort, { once: true });
        // The outcome is observed through the events above, including client-side redirects.
        if (sameDocument) wc.reload();
        else wc.loadURL(url).catch(() => {});
      });
    } finally {
      a.busy--;
      a.lastUsed = Date.now();
    }
    if (a.navigationError) throw a.navigationError;
    return { status: a.status, url: wc.getURL() };
  }
  /**
   * Type a saved value into the field that holds the focus, as a keyboard would. Only on the
   * site's own page, only in the top document, and only into a field of the expected kind. The
   * value never enters a page program, so the page's scripts and Claude never see it.
   */
  async typeInto(accountId: string, field: 'username' | 'password', value: string) {
    const a = this.require(accountId);
    const wc = a.view.webContents;
    let host = '';
    try {
      host = new URL(wc.getURL()).hostname;
    } catch {
      // No page.
    }
    if (!a.site.allowedHosts.includes(host) || wc.isLoadingMainFrame())
      throw new BlockedError(
        'session_expired',
        'The sign-in page is not ' + a.site.displayName + "'s own. CodePull did not type into it.",
      );
    const focused = await this.evaluate<string>(accountId, focusedField);
    if (focused !== field)
      throw new BlockedError(
        'session_expired',
        a.site.displayName + "'s sign-in form did not keep the focus. Sign in by hand.",
      );
    a.busy++;
    try {
      await wc.insertText(value);
    } finally {
      a.busy--;
      a.lastUsed = Date.now();
    }
  }
  currentUrl(accountId: string): string {
    const a = this.views.get(accountId);
    return a && !a.view.webContents.isDestroyed() ? a.view.webContents.getURL() : '';
  }
  status(accountId: string): number {
    return this.views.get(accountId)?.status ?? 0;
  }
  /** Milliseconds since the account's page loaded, or Infinity when none is open. */
  pageAge(accountId: string): number {
    const a = this.views.get(accountId);
    return a && a.loadedAt && this.currentUrl(accountId) ? Date.now() - a.loadedAt : Infinity;
  }
  /** True until the page and everything it asked for while loading, such as its pictures, have arrived. */
  isLoading(accountId: string): boolean {
    const a = this.views.get(accountId);
    return !!a && !a.view.webContents.isDestroyed() && a.view.webContents.isLoadingMainFrame();
  }
  /**
   * Which page is open: its load and its address without the fragment. Equal keys are the same
   * page, whatever its pictures are doing. A new load, or another page shown by a route inside it,
   * gives another key. Empty when no page is open.
   */
  pageKey(accountId: string): string {
    const a = this.views.get(accountId);
    if (!a || a.view.webContents.isDestroyed()) return '';
    return a.loadedAt + ' ' + withoutHash(a.view.webContents.getURL());
  }
  /** The open page is read in and no other page is on its way. Its pictures may still be arriving. */
  pageReady(accountId: string): boolean {
    const a = this.views.get(accountId);
    return !!a && !a.view.webContents.isDestroyed() && this.ready(a);
  }
  /** Whatever is showing must not be read again as a loaded chapter. */
  invalidate(accountId: string) {
    const a = this.views.get(accountId);
    if (a) a.loadedAt = 0;
  }
  /** The refusal of a navigation the open page tried by itself after it had loaded, if any. */
  refused(accountId: string): BlockedError | undefined {
    return this.views.get(accountId)?.refused;
  }
  /** The adoption label the user identified on the page that is still open. */
  confirmedBanner(accountId: string): string | undefined {
    const a = this.views.get(accountId);
    return a?.banner && a.banner.url === this.currentUrl(accountId) ? a.banner.text : undefined;
  }
  async evaluate<T>(
    accountId: string,
    main: Function,
    args: unknown[] = [],
    opts: { timeoutMs?: number; afterLoad?: boolean } = {},
  ): Promise<T> {
    const a = this.require(accountId);
    const limit = Math.min(Math.max(opts.timeoutMs ?? EVALUATE_MS, 1000), 120_000);
    a.busy++;
    let timer: NodeJS.Timeout | undefined;
    // A page still loading its pictures is read at once, through the preload, unless the caller
    // needs the whole page. Anything else goes the usual way, which waits for the page's load.
    const asked = !opts.afterLoad && this.stillArriving(a) ? this.ask<T>(a, main, args) : undefined;
    try {
      // A page that never answers must not hold the account, and its queue, for ever.
      return await Promise.race([
        asked?.answer ?? isolated<T>(a.view.webContents, main, args),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new PageTimeout(
                  'The page did not answer CodePull within ' +
                    Math.round(limit / 1000) +
                    ' seconds. Its own scripts may be busy, or it never finished loading.',
                ),
              ),
            limit,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
      asked?.forget();
      a.busy--;
      a.lastUsed = Date.now();
    }
  }
  async waitFor<T>(
    accountId: string,
    main: Function,
    args: unknown[],
    until: (value: T) => boolean,
    opts: { timeoutMs: number; pollMs?: number; signal?: AbortSignal },
  ): Promise<T | undefined> {
    const deadline = Date.now() + opts.timeoutMs;
    let last: T | undefined;
    let answered = false,
      silent: PageTimeout | undefined;
    for (;;) {
      if (opts.signal?.aborted) throw new Error('Cancelled.');
      try {
        last = await this.evaluate<T>(accountId, main, args);
        answered = true;
        if (until(last)) return last;
      } catch (error) {
        // The document can be replaced between polls. Keep waiting until the deadline.
        if (error instanceof BlockedError) throw error;
        silent = error instanceof PageTimeout ? error : undefined;
      }
      // A page that never answered at all did not fail to show what was waited for: it is not
      // answering. That is said as it is, never passed off as a page without the expected text.
      if (Date.now() >= deadline) {
        if (!answered && silent) throw silent;
        return undefined;
      }
      await new Promise((resolve) => setTimeout(resolve, opts.pollMs ?? 300));
    }
  }
  async renderedMarkers(accountId: string, capture: DomCapture): Promise<void> {
    await readRenderedMarkers(this.require(accountId).view.webContents, capture);
  }
  /**
   * True when the open document was scrolled to its end, with nothing more loading, since it loaded,
   * and no other page is on its way. Pictures still arriving do not change what text it holds.
   */
  pageComplete(accountId: string): boolean {
    const a = this.views.get(accountId);
    return !!a && this.scrolledHere(a) && a.scrolled!.result.complete && this.ready(a);
  }
  /** The last scroll through was of the page that is open now: the same load and the same address. */
  private scrolledHere(a: AccountView): boolean {
    return (
      a.loadedAt > 0 &&
      a.scrolled?.loadedAt === a.loadedAt &&
      !a.view.webContents.isDestroyed() &&
      a.scrolled.url === withoutHash(a.view.webContents.getURL())
    );
  }
  /**
   * Scroll through the open page a step at a time, so that a page which loads its text as it is
   * read holds all of it, then return to where it was. App code loads nothing here: the page's own
   * scripts fetch what they fetch, as they would for a person reading down the page. A hidden window
   * draws nothing and its page may load nothing, so it is shown without focus meanwhile, as for a
   * picture. Stops at a pause or a site-wide stop (`halted`), and at once when the user takes the
   * window (`signal`). A page that removes text as it scrolls is reported, never read in pieces.
   */
  async loadWholePage(
    accountId: string,
    opts: {
      signal?: AbortSignal;
      budgetMs: number;
      maxBudgetMs?: number;
      halted?: () => string | undefined;
    },
  ): Promise<WholePage> {
    const a = this.require(accountId);
    const wc = a.view.webContents;
    const loadedAt = a.loadedAt;
    const url = withoutHash(wc.getURL()) ?? '';
    // Scrolling the same page again from the top would find the same thing.
    if (this.scrolledHere(a)) return { ...a.scrolled!.result, again: true };
    const started = Date.now();
    let budget = opts.budgetMs;
    let deadline = started + budget;
    /** A page that turns out to be long, or grows as it is read, is given the time its height needs. */
    const allow = (report: ScrollReport) => {
      budget = Math.max(budget, scrollBudget(report, opts.budgetMs, opts.maxBudgetMs ?? opts.budgetMs));
      deadline = started + budget;
    };
    const step = (action: 'top' | 'next' | 'restore' | 'probe', y = 0) =>
      this.evaluate<ScrollReport>(accountId, scrollStep, [action, y]);
    let shown = false,
      reshown = 0;
    const check = () => {
      if (opts.signal?.aborted) throw new Error('Cancelled.');
      const why = opts.halted?.();
      if (why) throw new Halted(why);
      // Another load or another address. A page whose pictures are still arriving counts as
      // loading in Chromium until they have, and is still this page.
      if (wc.isDestroyed() || a.loadedAt !== loadedAt || withoutHash(wc.getURL()) !== url)
        throw new BlockedError(
          'layout_changed',
          'The page changed while CodePull was scrolling through it. The pull was stopped.',
        );
      // Closed, hidden or minimized part-way: such a window loads nothing more as it scrolls, and a
      // page that then stays the same would pass for its end. It is shown again, without focus, a
      // few times at most: a window that will not show draws no frames, which ends the scroll
      // unfinished. One the user minimized goes back down when the scroll ends.
      if (!a.host.isDestroyed() && !this.drawing(a) && reshown++ < 3) {
        shown = true;
        this.showToDraw(a);
      }
    };
    /** Until the page has not changed for `quietMs`, at most `limitMs`. */
    const quiet = (quietMs: number, limitMs: number) =>
      this.waitFor<ReturnType<typeof renderProbe>>(accountId, renderProbe, [quietMs], (p) => p.stable, {
        timeoutMs: Math.max(0, Math.min(limitMs, deadline - Date.now())),
        pollMs: 150,
        signal: opts.signal,
      });
    if (!this.drawing(a)) {
      shown = true;
      this.showToDraw(a);
      await pause(250);
    }
    void this.setToolbar(a, 'CodePull is scrolling through this page so that all of it is loaded.');
    a.busy++;
    try {
      check();
      const start = await step('probe');
      let last = await step('top');
      allow(last);
      await quiet(500, 4000);
      let most = Math.max(start.letters, last.letters),
        steps = 0,
        waited = 0,
        settled = 0;
      const result = (complete: boolean, more = false, shrank = false, outOfTime = false): WholePage => {
        const found = {
          complete,
          grew: most > start.letters,
          shrank,
          more,
          steps,
          ms: Date.now() - started,
          height: last.height,
          view: last.view,
          waited,
          budgetMs: budget,
          ...(outOfTime && { outOfTime }),
        };
        a.scrolled = { loadedAt, url, result: found };
        return found;
      };
      /** Back to where the page was. Never after a pause, a stop or the user taking the window. */
      const restore = async () => {
        check();
        await step('restore', start.y);
      };
      for (;;) {
        check();
        if (Date.now() >= deadline || steps >= MAX_SCROLL_STEPS) {
          await restore();
          return result(false, false, false, true);
        }
        let report = await step('next');
        steps++;
        await pause(SCROLL_STEP_MS);
        if (
          report.height !== last.height ||
          report.letters !== last.letters ||
          report.elements !== last.elements
        ) {
          // The page is loading more as it is read: let it finish before moving on.
          waited++;
          await quiet(400, 6000);
          report = await step('probe');
        }
        allow(report);
        most = Math.max(most, report.letters);
        // Text taken away while scrolling: the page holds only a window of itself at a time.
        if (report.lost || report.letters < most * SHRINK_RATIO) return result(false, false, true);
        if (!report.atEnd) {
          settled = 0;
          last = report;
          continue;
        }
        // At the end: give the page's loader time, then look again. Twice unchanged is the end.
        check();
        await quiet(800, 8000);
        const again = await step('probe');
        most = Math.max(most, again.letters);
        if (again.lost || again.letters < most * SHRINK_RATIO) return result(false, false, true);
        settled =
          again.atEnd && again.height === report.height && again.letters === report.letters
            ? settled + 1
            : 0;
        last = again;
        if (settled < 2) continue;
        // Pictures passed on the way may still be arriving. They are given a moment, no more.
        for (let i = 0; i < 20 && last.loading > 0 && Date.now() < deadline; i++) {
          await pause(250);
          check();
          last = await step('probe');
        }
        await restore();
        // A control at the end that offers the rest: scrolling did not load all of it.
        if (last.more) return result(false, true);
        // No frame was drawn: the page's own loader never ran, so an unchanged page proves nothing.
        if (last.frames <= start.frames) return result(false);
        return result(true);
      }
    } finally {
      a.busy--;
      a.lastUsed = Date.now();
      if (shown) this.stopLooking(accountId);
    }
  }
  /**
   * Pictures of elements of the account's page, from what the view has drawn: no page load. A
   * hidden window may paint nothing, so it is shown without focus, as a watch window is, and hidden
   * again afterwards. An element that is gone, moved, changed size or does not fit in the window,
   * and a capture that comes back empty or blank, give nothing for that key.
   */
  async captureElements(
    accountId: string,
    targets: CaptureRequest[],
    signal?: AbortSignal,
  ): Promise<Map<string, CapturedImage>> {
    const out = new Map<string, CapturedImage>();
    if (!targets.length) return out;
    const a = this.require(accountId);
    const wc = a.view.webContents;
    let shown = false;
    if (!this.drawing(a)) {
      shown = true;
      this.showToDraw(a);
      await pause(250);
    }
    void this.setToolbar(a, 'CodePull is keeping the pictures of this section as images.');
    try {
      for (const target of targets.slice(0, MAX_CAPTURES)) {
        // Stopped part-way, by a pause, by the user taking the window or by a cancel: the pictures
        // not yet kept must not pass for pictures that could not be kept. The pull ends here.
        if (signal?.aborted) throw new Error('Cancelled.');
        if (wc.isDestroyed()) break;
        const measure = (block: 'center' | 'start' | 'end' = 'center') =>
          this.evaluate<ReturnType<typeof elementBox>>(accountId, elementBox, [
            target.path,
            block,
          ]).catch(() => null);
        let box = await measure();
        // A picture that starts loading once it is in view is given a moment to arrive: until it
        // has, what the window draws there is not the picture.
        for (let i = 0; box && !box.ready && i < 12 && !signal?.aborted; i++) {
          await pause(250);
          box = await measure();
        }
        // Something else is drawn over it: a bar fixed to the window, a chat button, a tooltip.
        // Higher or lower in the window it may be clear; a tooltip may have gone a moment later.
        // A picture with something else in it is never kept.
        for (const block of ['start', 'end', 'center'] as const) {
          if (!box?.covered || signal?.aborted) break;
          if (block === 'center') await pause(500);
          box = await measure(block);
        }
        if (
          !box ||
          !box.ready ||
          box.covered ||
          box.tag !== target.tag ||
          Math.abs(box.width - target.width) > 2 ||
          Math.abs(box.height - target.height) > 2 ||
          box.x < -0.5 ||
          box.y < -0.5 ||
          box.x + box.width > box.viewWidth + 0.5 ||
          box.y + box.height > box.viewHeight + 0.5
        )
          continue;
        // Let the scrolled page paint before it is captured.
        await pause(150);
        let timer: NodeJS.Timeout | undefined;
        const image = await Promise.race([
          wc.capturePage({
            x: Math.max(0, Math.floor(box.x)),
            y: Math.max(0, Math.floor(box.y)),
            width: Math.max(1, Math.ceil(box.width)),
            height: Math.max(1, Math.ceil(box.height)),
          }),
          new Promise<undefined>((resolve) => {
            timer = setTimeout(() => resolve(undefined), EVALUATE_MS);
          }),
        ])
          .catch(() => undefined)
          .finally(() => clearTimeout(timer));
        if (!image || image.isEmpty() || blank(image)) continue;
        const size = image.getSize();
        out.set(target.key, {
          png: image.toPNG(),
          width: box.width,
          height: box.height,
          pixelWidth: size.width,
          pixelHeight: size.height,
        });
      }
    } finally {
      if (shown) this.stopLooking(accountId);
      a.lastUsed = Date.now();
    }
    return out;
  }
  /**
   * A screenshot of the account's page as it is now, for the screenshot fallback. A hidden window
   * paints nothing, so it is shown without taking the focus, as a watch window is, and stays shown
   * until `stopLooking`. The image is returned, never written anywhere.
   */
  async look(accountId: string, note: string): Promise<Buffer> {
    const a = this.require(accountId);
    if (!this.drawing(a)) {
      this.showToDraw(a);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    void this.setToolbar(a, note);
    let timer: NodeJS.Timeout | undefined;
    try {
      const image = await Promise.race([
        a.view.webContents.capturePage(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new NetworkError('The account window did not draw the page.')),
            EVALUATE_MS,
          );
        }),
      ]);
      if (image.isEmpty()) throw new NetworkError('The account window did not draw the page.');
      return image.toPNG();
    } finally {
      clearTimeout(timer);
      a.lastUsed = Date.now();
    }
  }
  /**
   * Hide a window that was shown only to look at it, unless the user has since taken it (Open, a
   * sign-in): that window stays as it is. One the user had minimized goes back down to the taskbar
   * instead, where they put it. Focus does not tell whether they came back to it meanwhile: outside
   * Windows, putting it on screen gives it the focus.
   */
  stopLooking(accountId: string) {
    const a = this.views.get(accountId);
    if (!a?.shownToLook) return;
    a.shownToLook = false;
    const lower = a.lowerAfter;
    a.lowerAfter = false;
    if (a.host.isDestroyed()) return;
    // A window the user has since taken is theirs: it stays as it is.
    if (!this.events.controlled(accountId)) return;
    if (lower) {
      if (!a.host.isMinimized()) a.host.minimize();
      return;
    }
    this.hide(accountId);
  }
  /** Best effort: a hidden view may have nothing painted. */
  async screenshot(accountId: string): Promise<Buffer | undefined> {
    const a = this.views.get(accountId);
    if (!a || a.view.webContents.isDestroyed()) return;
    const image = await a.view.webContents.capturePage().catch(() => undefined);
    return image && !image.isEmpty() ? image.toPNG() : undefined;
  }
  /** Destroy hidden views that have been idle. The profile stays on disk. */
  sweep(now = Date.now()) {
    for (const [id, a] of this.views) {
      if (a.busy || a.host.isDestroyed() || this.isOpen(a) || now - a.lastUsed < IDLE_MS) continue;
      void this.closeAccount(id);
    }
  }
  async closeAccount(accountId: string, clearStorage = false) {
    const partition = partitionFor(accountId);
    const a = this.views.get(accountId);
    if (a && !a.host.isDestroyed()) {
      const wc: WebContents = a.view.webContents;
      const closed = wc.isDestroyed()
        ? Promise.resolve()
        : new Promise<void>((resolve) => wc.once('destroyed', resolve));
      a.closing = true;
      a.host.destroy();
      await closed;
    }
    this.views.delete(accountId);
    if (clearStorage) {
      const profile = session.fromPartition(partition);
      await profile.clearData();
      await profile.clearCache();
      await profile.clearAuthCache();
    }
    this.events.changed();
  }
  async closeAll() {
    for (const id of [...this.views.keys()]) await this.closeAccount(id);
  }
}

/** The driver handed to site modules: every page load waits for pacing, and nothing can skip it. */
export function pacedDriver(
  driver: ElectronViewDriver,
  pacing: Pacing,
  label: (id: string) => string,
  /** Why automated browsing is stopped right now, if it is. Checked before and after the wait. */
  halted: () => string | undefined = () => undefined,
): SiteDriver {
  const stopIfHalted = () => {
    const why = halted();
    if (why) throw new Halted(why);
  };
  /**
   * One paced page load, logged with how long it waited for its turn and how long the page took,
   * so a run's time can be told apart: waiting for pacing, loading, or the work on the page.
   */
  const load = async (
    accountId: string,
    url: string,
    opts: Parameters<SiteDriver['open']>[2],
    signIn: boolean,
  ) => {
    stopIfHalted();
    const asked = Date.now();
    await pacing.beforeLoad(accountId, opts?.signal);
    // The wait can be long. A stop that arrived during it still holds.
    stopIfHalted();
    const paced = Date.now();
    const address = loggedAddress(url);
    const timing = () => ({ pacedMs: paced - asked, loadMs: Date.now() - paced });
    try {
      const loaded = await driver.open(accountId, url, {
        ...opts,
        label: label(accountId),
        ...(signIn && { signIn: true }),
      });
      const landed = loggedAddress(loaded.url);
      driver.note(
        accountId,
        'page.load',
        {
          outcome: 'loaded',
          status: loaded.status,
          address,
          ...(landed !== address && { landed }),
          ...timing(),
          ...(signIn && { signIn: true }),
        },
        loaded.status >= 400 || loaded.status === 0 ? 'warn' : 'info',
      );
      return loaded;
    } catch (error) {
      const cancelled = !!opts?.signal?.aborted;
      driver.note(
        accountId,
        'page.load',
        {
          outcome: cancelled ? 'cancelled' : error instanceof BlockedError ? 'refused' : 'failed',
          kind: error instanceof Error ? error.name : 'unknown',
          ...(error instanceof BlockedError && { reason: error.reason }),
          ...(!cancelled && driver.loadFailure(accountId)),
          address,
          ...timing(),
          ...(signIn && { signIn: true }),
        },
        cancelled ? 'info' : 'warn',
      );
      throw error;
    }
  };
  return {
    open: (accountId, url, opts) => load(accountId, url, opts, false),
    currentUrl: (id) => driver.currentUrl(id),
    status: (id) => driver.status(id),
    pageAge: (id) => driver.pageAge(id),
    isLoading: (id) => driver.isLoading(id),
    pageKey: (id) => driver.pageKey(id),
    pageReady: (id) => driver.pageReady(id),
    evaluate: (id, main, args, opts) => driver.evaluate(id, main, args, opts),
    waitFor: (id, main, args, until, opts) => driver.waitFor(id, main, args, until, opts),
    renderedMarkers: (id, capture) => driver.renderedMarkers(id, capture),
    captureElements: (id, targets, signal) => driver.captureElements(id, targets, signal),
    pageComplete: (id) => driver.pageComplete(id),
    // Scrolling loads no page itself, but the page may fetch the rest of its text as it scrolls:
    // a pause or a site-wide stop ends it like any automated browsing.
    loadWholePage: async (accountId, opts) => {
      stopIfHalted();
      return driver.loadWholePage(accountId, { ...opts, halted });
    },
    settle: (id, signal) => pacing.intraChapter(id, signal),
    invalidate: (id) => driver.invalidate(id),
    openSignIn: (accountId, url, opts) => load(accountId, url, opts, true),
    pace: async (accountId, signal) => {
      stopIfHalted();
      const asked = Date.now();
      await pacing.beforeLoad(accountId, signal);
      stopIfHalted();
      // Paced without a load of its own: the next step, such as sending a form, loads the page.
      driver.note(accountId, 'page.paced', { pacedMs: Date.now() - asked });
    },
    requestFailures: (id) => driver.requestFailures(id),
    refused: (id) => driver.refused(id),
  };
}
