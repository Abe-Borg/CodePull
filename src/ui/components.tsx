import {
  ArrowRight,
  BookOpen,
  Check,
  ChevronRight,
  CircleAlert,
  FileStack,
  FolderKanban,
  HardDrive,
  Layers3,
  LibraryBig,
  ListOrdered,
  LoaderCircle,
  Menu,
  Plus,
  Settings2,
  ShieldCheck,
  TriangleAlert,
  UsersRound,
  X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Component, useEffect, useRef, useState, type ErrorInfo, type ReactNode } from 'react';
import { compact, money, readable, type Tone } from './format';

export { dateTime } from './format';

/**
 * Send an error in the screens to the activity log. The main process keeps its kind, its message
 * without quoted text and where it was thrown. Never throws: reporting must not fail the screen.
 */
export function reportProblem(
  where: 'screen' | 'window' | 'promise',
  error: unknown,
  screen?: string,
  components?: string,
) {
  try {
    const e = error instanceof Error ? error : undefined;
    void window.codepull
      ?.reportProblem({
        where,
        ...(screen && { screen }),
        ...(e && { kind: e.name }),
        message: e ? e.message : String(error),
        ...(e?.stack && { stack: e.stack }),
        ...(components && { components }),
      })
      .catch(() => {});
  } catch {
    // The bridge is not there, or the error could not be described.
  }
}

/**
 * A screen that fails to draw must not leave an empty window. This takes its place, says what went
 * wrong and offers another try. Drawing a screen changes nothing in the workspace.
 */
export class ScreenGuard extends Component<
  { children: ReactNode; name?: string },
  { failure?: string }
> {
  state: { failure?: string } = {};
  static getDerivedStateFromError(error: unknown) {
    return { failure: readable(error) };
  }
  /** Tell the activity log, so a diagnostics export shows what failed and where. */
  componentDidCatch(error: unknown, info: ErrorInfo) {
    reportProblem('screen', error, this.props.name, info.componentStack ?? undefined);
  }
  render() {
    if (this.state.failure === undefined) return this.props.children;
    return (
      <section className="panel screen-failure" role="alert">
        <h2>CodePull could not show this screen</h2>
        <p>This is a display problem. Nothing in your library, plans or queue was changed.</p>
        <p className="muted">Details: {this.state.failure}</p>
        <button className="button" onClick={() => this.setState({ failure: undefined })}>
          Try again
        </button>
      </section>
    );
  }
}

export type Page = 'New request' | 'Project plans' | 'Pull queue' | 'Library' | 'Accounts' | 'Settings';
const tabs: [Page, LucideIcon][] = [
  ['New request', Plus],
  ['Project plans', FolderKanban],
  ['Pull queue', ListOrdered],
  ['Library', LibraryBig],
  ['Accounts', UsersRound],
  ['Settings', Settings2],
];

export function Workspace({
  page,
  navigate,
  children,
  queued,
  waiting,
  account,
  usage,
}: {
  page: Page;
  navigate: (page: Page) => void;
  children: ReactNode;
  /** Pulls the queue still owes. */
  queued: number;
  /** Requests waiting for an answer from the user. */
  waiting: number;
  /** The default account, with a short remark when it cannot pull as it is. */
  account?: { label: string; ready: boolean; remark: string };
  /**
   * This month's Claude usage, whether Claude is working now, and whether the month's spending
   * limit has stopped it.
   */
  usage: { tokens: number; cost: number; working: boolean; stopped: boolean };
}) {
  const [mobileMenu, setMobileMenu] = useState(false);
  const nav = (name: Page) => {
    navigate(name);
    setMobileMenu(false);
  };
  return (
    <div className="workspace">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      {mobileMenu && (
        <button
          className="nav-shade"
          onClick={() => setMobileMenu(false)}
          aria-label="Close navigation"
        />
      )}
      <aside className={`sidebar ${mobileMenu ? 'sidebar-open' : ''}`}>
        <button
          type="button"
          className="brand"
          title="Home"
          aria-label="CodePull home"
          onClick={() => nav('New request')}
        >
          <span className="brand-icon">
            <Layers3 size={23} strokeWidth={2.1} />
          </span>
          <strong>CodePull</strong>
        </button>
        <nav aria-label="Main navigation">
          <div className="nav-group-label">Workspace</div>
          {tabs.map(([name, Icon], index) => (
            <div key={name}>
              {index === 4 && <div className="nav-group-label separated">Configuration</div>}
              <button
                className={`nav-item ${page === name ? 'active' : ''}`}
                aria-current={page === name ? 'page' : undefined}
                onClick={() => nav(name)}
              >
                <Icon size={17} />
                <span>{name}</span>
                {name === 'Pull queue' && queued > 0 && (
                  <small aria-label={queued + ' open'}>{queued}</small>
                )}
                {name === 'New request' && waiting > 0 && (
                  <small className="nav-alert" aria-label={waiting + ' waiting for your answer'}>
                    {waiting}
                  </small>
                )}
              </button>
            </div>
          ))}
        </nav>
        <div className="sidebar-foot">
          <HardDrive size={17} />
          <span>Local workspace</span>
          <span className="status-dot" />
        </div>
      </aside>
      <div className="main-column">
        <header className="topbar">
          <button
            className="icon-button mobile-nav"
            aria-label="Open navigation"
            onClick={() => setMobileMenu(true)}
          >
            <Menu size={18} />
          </button>
          <div className="breadcrumb">
            <button type="button" className="crumb-link" title="Home" onClick={() => nav('New request')}>
              Workspace
            </button>
            <ChevronRight size={13} />
            <strong>{page}</strong>
          </div>
          <div className="topbar-end">
            <button
              className={'chip token-meter' + (usage.stopped ? ' token-meter-stopped' : '')}
              title={
                usage.stopped
                  ? 'Claude is stopped: this month’s estimated cost reached your spending limit. Open settings to raise it.'
                  : (usage.working ? 'Claude is working now; the figures grow as it replies. ' : '') +
                    'Claude usage this month. The cost is an estimate. Open settings.'
              }
              onClick={() => nav('Settings')}
            >
              {usage.working && <LoaderCircle size={12} className="spin" aria-hidden="true" />}
              {usage.stopped ? 'Claude stopped at your limit' : 'Claude'} · {compact(usage.tokens)}{' '}
              tokens · est. {money(usage.cost)} this month
            </button>
            <button
              className="chip account-indicator"
              title="Open accounts"
              onClick={() => nav('Accounts')}
            >
              <span className={`status-dot ${account?.ready ? '' : 'muted-dot'}`} />
              {account
                ? account.label + (account.remark ? ' · ' + account.remark : '')
                : 'No account yet'}
            </button>
          </div>
        </header>
        <main id="main" tabIndex={-1}>
          {children}
        </main>
      </div>
    </div>
  );
}

export function PageTitle({
  title,
  subtitle,
  action,
}: {
  title: string;
  subtitle?: string;
  action?: ReactNode;
}) {
  return (
    <div className="page-title">
      <div>
        <h1>{title}</h1>
        {subtitle && <p>{subtitle}</p>}
      </div>
      {action}
    </div>
  );
}
export function Empty({
  icon: Icon = FileStack,
  title,
  children,
}: {
  icon?: LucideIcon;
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="empty">
      <div className="empty-icon">
        <Icon size={23} />
      </div>
      <h3>{title}</h3>
      {children && <div className="empty-copy">{children}</div>}
    </div>
  );
}
export function Badge({ value, tone }: { value: string; tone?: Tone }) {
  const text = value.replaceAll('_', ' ');
  const resolved: Tone =
    tone ??
    (/^(ok|verified|complete|reviewed|active|approved|ready|connected|passed|pass|done)$/i.test(value)
      ? 'good'
      : /block|fail|review|warning|expired|question|await|needs/i.test(value)
        ? 'warn'
        : 'plain');
  return (
    <span className={`badge badge-${resolved}`}>{text.charAt(0).toUpperCase() + text.slice(1)}</span>
  );
}
export function Busy({ label = 'Working…' }: { label?: string }) {
  return (
    <span className="busy" role="status">
      <LoaderCircle size={15} className="spin" />
      {label}
    </span>
  );
}
/**
 * An inline message. Errors interrupt a screen reader, other live notices are announced politely,
 * and a notice that is part of the page from the start (`live={false}`) is not announced.
 */
export function Notice({
  children,
  tone = 'info',
  live = true,
}: {
  children: ReactNode;
  tone?: 'info' | 'warn' | 'error';
  live?: boolean;
}) {
  const Icon = tone === 'error' ? CircleAlert : tone === 'warn' ? TriangleAlert : ShieldCheck;
  return (
    <div
      className={`notice ${tone === 'error' ? 'notice-error' : tone === 'warn' ? 'notice-warn' : ''}`}
      role={tone === 'error' ? 'alert' : live ? 'status' : 'note'}
    >
      <Icon size={16} />
      <div>{children}</div>
    </div>
  );
}
export function SampleCard({ open, busy }: { open: () => void; busy: boolean }) {
  return (
    <section className="sample-card" aria-label="Sample pull">
      <div className="sample-art" aria-hidden="true">
        <div className="sample-blueprint" />
        <div className="sample-page page-back" />
        <div className="sample-page page-mid" />
        <div className="sample-page page-top book-cover">
          <div className="book-year">2025 EDITION</div>
          <b>FRH</b>
          <div className="book-name">
            Field Recording
            <br />
            Handbook
          </div>
          <div className="book-lines" />
        </div>
        <span className="sheet-mark">§ 210.7</span>
      </div>
      <div className="sample-content">
        <div className="sample-caption">
          <BookOpen size={14} /> Sample pull
        </div>
        <h3>Field Recording Handbook</h3>
        <p>Fictional sample · § 210.7 Specimen envelopes</p>
        <button className="sample-button" onClick={open} disabled={busy}>
          Open sample pull <ArrowRight size={15} />
        </button>
      </div>
    </section>
  );
}
export function Modal({
  title,
  close,
  children,
  wide = false,
  className = '',
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  wide?: boolean;
  /** A class of the dialog's own, for one that needs more room than `wide`. */
  className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => {
      dialog?.close();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      className={`dialog ${wide ? 'dialog-wide' : ''} ${className}`}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <div className="dialog-heading">
        <h2>{title}</h2>
        <button className="icon-button" aria-label="Close dialog" onClick={close}>
          <X size={19} />
        </button>
      </div>
      {children}
    </dialog>
  );
}
/** A yes/no dialog for one action. It stays open, with the reason, when the action fails. */
export function Confirm({
  title,
  children,
  label,
  keep = 'Cancel',
  danger = true,
  action,
  close,
}: {
  title: string;
  children: ReactNode;
  label: string;
  keep?: string;
  danger?: boolean;
  action: () => Promise<void>;
  close: () => void;
}) {
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState('');
  return (
    <Modal title={title} close={close}>
      <div className="stack">
        <div className="hint">{children}</div>
        {problem && <Notice tone="error">{problem}</Notice>}
        <div className="actions">
          <button className="button" onClick={close}>
            {keep}
          </button>
          <button
            className={`button ${danger ? 'danger' : 'primary'}`}
            disabled={working}
            onClick={() => {
              setWorking(true);
              setProblem('');
              action().then(close, (e: unknown) => {
                setProblem(readable(e));
                setWorking(false);
              });
            }}
          >
            {label}
          </button>
        </div>
      </div>
    </Modal>
  );
}
export function Toast({ message, dismiss }: { message: string; dismiss: () => void }) {
  useEffect(() => {
    const timer = setTimeout(dismiss, 6500);
    return () => clearTimeout(timer);
  }, [message, dismiss]);
  return (
    <div className="toast" role="status">
      <Check size={16} />
      <span>{message}</span>
      <button className="icon-button" aria-label="Dismiss notification" onClick={dismiss}>
        <X size={14} />
      </button>
    </div>
  );
}
/** The current time, refreshed while `active`, for countdowns. */
export function useNow(active = true, intervalMs = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [active, intervalMs]);
  return now;
}
/** Whole seconds until `until`. Not a live region: a ticking number would be read out every second. */
export function Countdown({ until }: { until: string }) {
  const now = useNow();
  const seconds = Math.max(0, Math.ceil((Date.parse(until) - now) / 1000));
  return (
    <span className="countdown" aria-live="off">
      {seconds} s
    </span>
  );
}
export function Meter({ value, max, label }: { value: number; max: number; label: string }) {
  return (
    <div className="meter">
      <div className="meter-label">
        <span>{label}</span>
        <span>
          {value} of {max}
        </span>
      </div>
      <progress value={Math.min(value, max)} max={max} aria-label={label} />
    </div>
  );
}
export function ProgressBar({
  done,
  stopped,
  total,
  label,
}: {
  done: number;
  stopped: number;
  total: number;
  label: string;
}) {
  const share = (count: number) => (total ? (count / total) * 100 : 0) + '%';
  return (
    <div
      className="progress"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={done}
      aria-valuetext={`${done} of ${total} done` + (stopped ? `, ${stopped} need attention` : '')}
    >
      <span className="progress-done" style={{ width: share(done) }} />
      <span className="progress-stopped" style={{ width: share(stopped) }} />
    </div>
  );
}
