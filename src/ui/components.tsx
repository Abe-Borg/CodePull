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
  UsersRound,
  X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { captureDateTime } from '../shared/pull-status';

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
  account,
  tokens,
}: {
  page: Page;
  navigate: (page: Page) => void;
  children: ReactNode;
  queued: number;
  account?: string;
  tokens: number;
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
        <div className="brand">
          <span className="brand-icon">
            <Layers3 size={23} strokeWidth={2.1} />
          </span>
          <strong>CodePull</strong>
        </div>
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
                {name === 'Pull queue' && queued > 0 && <small>{queued}</small>}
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
            <span>Workspace</span>
            <ChevronRight size={13} />
            <strong>{page}</strong>
          </div>
          <div className="topbar-end">
            <button
              className="plain-link token-meter"
              title="View Claude settings"
              onClick={() => nav('Settings')}
            >
              Claude · {Intl.NumberFormat(undefined, { notation: 'compact' }).format(tokens)} tokens
            </button>
            <span className="topbar-divider" />
            <button className="plain-link account-indicator" onClick={() => nav('Accounts')}>
              <span className={`status-dot ${account ? '' : 'muted-dot'}`} />
              {account || 'No active account'}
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
export function Badge({ value }: { value: string }) {
  const positive = /^(ok|verified|complete|reviewed|active|approved|ready|connected|passed|pass)$/.test(
    value,
  );
  const warn = /block|fail|review|warning|expired|question|await|needs/.test(value);
  return (
    <span className={`badge ${positive ? 'badge-good' : warn ? 'badge-warn' : ''}`}>
      {value.replaceAll('_', ' ')}
    </span>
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
export function Notice({ children, error = false }: { children: ReactNode; error?: boolean }) {
  return (
    <div className={`notice ${error ? 'notice-error' : ''}`} role={error ? 'alert' : 'status'}>
      {error ? <CircleAlert size={16} /> : <ShieldCheck size={16} />}
      <div>{children}</div>
    </div>
  );
}
export function SampleCard({ open, busy }: { open: () => void; busy: boolean }) {
  return (
    <section className="sample-card" aria-label="Reference pull">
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
          <BookOpen size={14} /> Reference pull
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
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  wide?: boolean;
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
      className={`dialog ${wide ? 'dialog-wide' : ''}`}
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
export function dateTime(iso?: string) {
  if (!iso || !Number.isFinite(Date.parse(iso))) return '—';
  return captureDateTime(iso);
}
