import { BrowserWindow, WebContentsView, session, type WebContents, type Event } from 'electron';
import { buildCapture, type CaptureTarget } from './build-capture';
import { readSelection, type DomCapture } from './dom';
import { readRenderedMarkers } from './rendered-markers';
import {
  blockedByStatus,
  BlockedError,
  HOME,
  inspectSession,
  parseViewerURL,
  partitionFor,
  permittedNavigation,
} from './policy';

export { type CaptureTarget, buildCapture } from './build-capture';
export { BlockedError, canonicalizeSection, parseViewerURL, permittedNavigation } from './policy';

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
const toolbar = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action https://controls.invalid"><title>CodePull account browser</title>
<style>*{box-sizing:border-box}body{margin:0;background:#f7f8f5;color:#243930;font:14px system-ui}nav{display:flex;align-items:center;gap:8px;padding:10px 14px 5px}a,button{border:1px solid #c6d2c9;border-radius:5px;padding:6px 10px;background:white;text-decoration:none;color:#243930;white-space:nowrap;font:inherit}form{display:flex;gap:5px;flex:1}input{flex:1;min-width:80px;border:1px solid #c6d2c9;border-radius:5px;padding:6px 9px;font:inherit}p{margin:3px 14px;color:#3d5349;font-size:12px}a:focus-visible,input:focus-visible,button:focus-visible{outline:2px solid #00794c}</style>
<nav aria-label="Account browser"><a href="https://controls.invalid/back" aria-label="Back">←</a><a href="https://controls.invalid/forward" aria-label="Forward">→</a><form action="https://controls.invalid/go"><input type="url" id="address" name="address" aria-label="UpCodes address" placeholder="https://up.codes/" required><button>Open</button></form><a href="https://controls.invalid/banner" title="Identify the selected adoption label for a model-text request">Use selected banner</a><a href="https://controls.invalid/return">Return to CodePull</a></nav>
<p id="status" role="status">Sign in with your own account. To capture, select the full section, including its heading, then return to CodePull.</p>`;

interface AccountView {
  host: BrowserWindow;
  view: WebContentsView;
  status: number;
  navigationError?: BlockedError;
  banner?: { url: string; text: string };
}
async function isolated<T>(contents: WebContents, fn: Function, args: unknown[] = []): Promise<T> {
  // Function source is always an app-owned compiled function. Arguments travel as JSON data.
  const call =
    '(' +
    fn.toString() +
    ')(...' +
    JSON.stringify(args).replace(/[\u2028\u2029]/g, (c) => (c === '\u2028' ? '\\u2028' : '\\u2029')) +
    ')';
  // Electron can replace thrown in-world errors with a generic execution failure.
  // Preserve app-owned capture guidance across the serialization boundary.
  const source =
    '(() => { try { return {value:' +
    call +
    '}; } catch (e) { return {error:String(e.message).slice(0,320)}; } })()';
  const result = (await contents.executeJavaScriptInIsolatedWorld(1007, [{ code: source }])) as
    { value: T } | { error: string };
  if ('error' in result) throw new Error(result.error);
  return result.value;
}
function publicAddress(value: string) {
  try {
    const u = new URL(value);
    return u.origin + u.pathname + (/^#[\w.()_-]{1,100}$/.test(u.hash) ? u.hash : '');
  } catch {
    return '';
  }
}

class AccountBrowser {
  private views = new Map<string, AccountView>();
  private configured = new WeakSet<Electron.Session>();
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
    ).catch(() => {});
  }
  private create(accountId: string, label: string) {
    const partition = partitionFor(accountId),
      profile = session.fromPartition(partition);
    if (!this.configured.has(profile)) {
      this.configured.add(profile);
      profile.setPermissionCheckHandler(() => false);
      profile.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
      profile.on('will-download', (event) => event.preventDefault());
      profile.webRequest.onBeforeRequest((details, done) => {
        // Prevent route/form submissions for purchases, even before a redirect can occur.
        let siteRequest = false;
        try {
          siteRequest = ['up.codes', 'www.up.codes'].includes(new URL(details.url).hostname);
        } catch {}
        const block =
          details.resourceType === 'mainFrame'
            ? !permittedNavigation(details.url)
            : siteRequest && details.method !== 'GET' && !permittedNavigation(details.url);
        done({ cancel: block });
      });
    }
    const previous = BrowserWindow.getFocusedWindow();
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
      webPreferences: { ...secure, partition, backgroundThrottling: false, navigateOnDragDrop: false },
    });
    const site = view.webContents;
    const a: AccountView = { host, view, status: 0 };
    this.views.set(accountId, a);
    host.contentView.addChildView(view);
    const resize = () => {
      const [w, h] = host.getContentSize();
      view.setBounds({ x: 0, y: toolbarHeight, width: w!, height: Math.max(0, h! - toolbarHeight) });
    };
    resize();
    host.on('resize', resize);
    const guard = (event: Event, url: string) => {
      if (permittedNavigation(url)) return;
      event.preventDefault();
      a.navigationError = new BlockedError(
        'user_action_required',
        'This address is outside the supported UpCodes account and viewer pages.',
      );
      void this.setToolbar(a, a.navigationError.message);
    };
    site.on('will-navigate', (e, url) => guard(e, url));
    site.on('will-redirect', (e, url, _inPlace, isMain) => {
      if (isMain) guard(e, url);
    });
    site.setWindowOpenHandler(() => {
      void this.setToolbar(a, 'Pop-up blocked. Open an UpCodes viewer address in the address bar.');
      return { action: 'deny' };
    });
    site.on('will-attach-webview', (e) => e.preventDefault());
    site.on('did-navigate', (_e, _url, status) => {
      a.status = status;
      a.navigationError = undefined;
      a.banner = undefined;
      void this.setToolbar(a);
    });
    site.on('did-navigate-in-page', (_e, _url, isMain) => {
      if (isMain) void this.setToolbar(a);
    });
    site.on('did-fail-load', (_e, code, _description, _url, isMain) => {
      if (!isMain || code === -3) return;
      a.navigationError = new BlockedError(
        'user_action_required',
        'The account browser could not load this page. Check the address and network connection.',
      );
      void this.setToolbar(a, a.navigationError.message);
    });
    host.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    host.webContents.on('will-navigate', (e, value) => {
      e.preventDefault();
      const u = new URL(value);
      if (u.origin !== 'https://controls.invalid') return;
      const history = site.navigationHistory;
      if (u.pathname === '/back' && history.canGoBack()) history.goBack();
      if (u.pathname === '/forward' && history.canGoForward()) history.goForward();
      if (u.pathname === '/banner') {
        const source = site.getURL();
        if (!parseViewerURL(source)) {
          void this.setToolbar(a, 'Open the code viewer before selecting its adoption label.');
          return;
        }
        void isolated<string | undefined>(site, () => {
          const value = window.getSelection()?.toString().replace(/\s+/g, ' ').trim() ?? '';
          if (
            /^Adopts (?:With|Without) Amendments(?:$|\s+(?:NFPA|International|IBC|IFC|IRC)\b)/i.test(
              value,
            ) &&
            value.length <= 250
          )
            return value;
        })
          .then((text) => {
            if (!text || source !== site.getURL()) {
              void this.setToolbar(
                a,
                'Select the complete printed adoption label on the page, then choose Use selected banner.',
              );
              return;
            }
            a.banner = { url: source, text };
            void this.setToolbar(
              a,
              'Adoption label identified. Now select the entire requested section and return to CodePull.',
            );
          })
          .catch(() => this.setToolbar(a, 'The selected adoption label could not be read.'));
      }
      if (u.pathname === '/return') {
        host.hide();
        if (previous && !previous.isDestroyed()) {
          previous.show();
          previous.focus();
        }
      }
      if (u.pathname === '/go') {
        const url = u.searchParams.get('address') ?? '';
        if (permittedNavigation(url))
          void site.loadURL(url).catch(() => this.setToolbar(a, 'Could not open the supplied address.'));
        else void this.setToolbar(a, 'Enter an HTTPS UpCodes account or viewer address.');
      }
    });
    host.webContents.on('will-redirect', (e) => e.preventDefault());
    host.on('closed', () => {
      if (this.views.get(accountId) === a) this.views.delete(accountId);
      if (!site.isDestroyed()) site.close();
    });
    void host.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(toolbar)).catch(() => {});
    return a;
  }
  async open(accountId: string, label: string, url?: string) {
    if (url && !permittedNavigation(url))
      throw new BlockedError(
        'user_action_required',
        'Enter an HTTPS UpCodes account or viewer address.',
      );
    const existing = this.views.get(accountId);
    const a = existing ?? this.create(accountId, label);
    a.host.show();
    a.host.focus();
    const desired = url || (!existing ? HOME : undefined);
    if (desired && desired !== a.view.webContents.getURL()) {
      try {
        await a.view.webContents.loadURL(desired);
      } catch {
        throw (
          a.navigationError ??
          new BlockedError(
            'user_action_required',
            'UpCodes could not be opened. Check the connection and account window.',
          )
        );
      }
    }
  }
  async checkSession(accountId: string) {
    const a = this.views.get(accountId);
    if (!a)
      return {
        state: 'unknown' as const,
        reason: 'Open the account browser to check the current session.',
      };
    const blocked = blockedByStatus(a.status);
    if (blocked)
      return {
        state: blocked.reason === 'session_expired' ? ('signed_out' as const) : ('unknown' as const),
        reason: blocked.message,
      };
    try {
      const { state, reason } = await isolated<ReturnType<typeof inspectSession>>(
        a.view.webContents,
        inspectSession,
      );
      return { state, reason };
    } catch {
      return { state: 'unknown' as const, reason: 'The account page is still loading.' };
    }
  }
  async capture(accountId: string, target: CaptureTarget) {
    const a = this.views.get(accountId);
    if (!a)
      throw new BlockedError(
        'user_action_required',
        'Open the account browser and select the complete section first.',
      );
    const site = a.view.webContents,
      url = site.getURL();
    if (a.navigationError) throw a.navigationError;
    const blocked = blockedByStatus(a.status);
    if (blocked) throw blocked;
    const health = await isolated<ReturnType<typeof inspectSession>>(site, inspectSession);
    if (health.state === 'signed_out') throw new BlockedError('session_expired', health.reason);
    if (health.blocked) throw new BlockedError(health.blocked, health.reason);
    if (!parseViewerURL(url))
      throw new BlockedError(
        'user_action_required',
        'Open the codebook viewer and select the requested section.',
      );
    if (site.isLoadingMainFrame())
      throw new BlockedError(
        'user_action_required',
        'Wait for the selected viewer page to finish loading.',
      );
    let snapshot: DomCapture;
    try {
      snapshot = await isolated<DomCapture>(site, readSelection, [
        target.edition,
        a.banner?.url === url ? a.banner.text : undefined,
      ]);
      await readRenderedMarkers(site, snapshot);
    } catch (error) {
      throw new BlockedError(
        'user_action_required',
        error instanceof Error ? error.message : 'The viewer could not read the selection.',
      );
    }
    if (site.getURL() !== url || site.isLoadingMainFrame())
      throw new BlockedError(
        'layout_changed',
        'The page changed during capture. Select the section again.',
      );
    if (Buffer.byteLength(JSON.stringify(snapshot)) > 5_000_000)
      throw new BlockedError('layout_changed', 'The selected section exceeds the capture size limit.');
    return buildCapture(url, target, snapshot);
  }
  async navigateAndCapture(
    _accountId: string,
    _label: string,
    _url: string,
    _target: CaptureTarget,
    _signal?: AbortSignal,
  ): Promise<ReturnType<typeof buildCapture>> {
    throw new BlockedError(
      'user_action_required',
      'UpCodes uses assistive capture. Open the account browser and select the section to continue.',
    );
  }
  async closeAccount(accountId: string, clearStorage = false) {
    const partition = partitionFor(accountId);
    const a = this.views.get(accountId);
    if (a && !a.host.isDestroyed()) {
      const site = a.view.webContents;
      const closed = site.isDestroyed()
        ? Promise.resolve()
        : new Promise<void>((resolve) => site.once('destroyed', resolve));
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
  }
  async closeAll() {
    for (const id of [...this.views.keys()]) await this.closeAccount(id);
  }
}

export const accountBrowser = new AccountBrowser();
