import {
  ArrowRight,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleCheck,
  FileCheck2,
  FileSearch,
  FolderKanban,
  BookOpen,
  History,
  LibraryBig,
  LoaderCircle,
  RefreshCw,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { AgentRun, CatalogCode, CatalogJurisdiction, RunRequest, Target } from '../shared/bridge';
import { Badge, Busy, dateTime, Empty, Notice, PageTitle, SampleCard, type Page } from './components';
import { spendStopMessage } from '../shared/claude-cost';
import { setAdvancedShown } from './advanced';
import { useWorkspace } from './context';
import { accountStatus, isUserRun, readable, runStatus, runToShow } from './format';
import { RunPanel } from './run';

export const blankTarget = (): Target => ({
  jurisdiction: '',
  codeId: '',
  edition: '',
  section: '',
  scope: 'section',
  textBasis: 'jurisdiction_adopted',
});
// The browser compiles a pattern with the `v` flag, where a literal hyphen in a class is escaped.
const slugPattern = '[A-Za-z0-9]+([_\\-][A-Za-z0-9]+)*';
const catalogSlug = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/;
/** A place's name or address part with its words apart: "North Carolina", "north_carolina". */
const placeWords = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ');
const noCodes: CatalogCode[] = [];

/**
 * The exact identity of a section. Jurisdiction and code are picked from the saved lists, or typed
 * as the short names that appear in the UpCodes page address.
 */
export function TargetFields({
  value,
  change,
  accountId,
  wholeCode = false,
}: {
  value: Target;
  change: (patch: Partial<Target>) => void;
  /** The account that would read the code list from UpCodes, when the user asks for that. */
  accountId: string;
  /** A whole code: no section and no scope to choose. */
  wholeCode?: boolean;
}) {
  const { state } = useWorkspace();
  const id = useId();
  const [jurisdictions, setJurisdictions] = useState<CatalogJurisdiction[]>([]);
  const [codes, setCodes] = useState<{ slug: string; list: CatalogCode[] }>({ slug: '', list: [] });
  const [reading, setReading] = useState(false);
  const [problem, setProblem] = useState('');
  const slug = value.jurisdiction.trim().toLowerCase();
  const usable = catalogSlug.test(slug);
  const current = useRef(slug);
  current.current = slug;
  useEffect(() => {
    let active = true;
    void window.codepull.catalog('jurisdictions').then(
      (list) => active && setJurisdictions(list),
      () => {},
    );
    return () => {
      active = false;
    };
  }, []);
  // The saved list only: looking it up never loads a page.
  useEffect(() => {
    setProblem('');
    if (!usable) return;
    let active = true;
    const timer = setTimeout(() => {
      void window.codepull.catalog('codes', slug).then(
        (list) => active && setCodes({ slug, list }),
        () => active && setCodes({ slug, list: [] }),
      );
    }, 150);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [slug, usable]);
  const place = jurisdictions.find((j) => j.slug === slug);
  const placeName = place?.name ?? value.jurisdiction.trim();
  const listed = usable && codes.slug === slug ? codes.list : noCodes;
  const code = listed.find((c) => c.codeId === value.codeId.trim().toLowerCase());
  // A name picked or typed in full becomes the slug the site uses, whenever the lists arrive. So
  // does an address part written with other separators ("north-carolina" is `north_carolina`).
  useEffect(() => {
    const typed = placeWords(value.jurisdiction);
    const named = jurisdictions.find(
      (j) => placeWords(j.name) === typed || placeWords(j.slug) === typed,
    );
    if (named && named.slug !== value.jurisdiction) change({ jurisdiction: named.slug });
  }, [jurisdictions, value.jurisdiction]);
  // The code whose edition was last filled in, so a code that was already there keeps its edition.
  const editionFor = useRef(value.codeId.trim().toLowerCase());
  useEffect(() => {
    const typed = value.codeId.trim().toLowerCase();
    const known = listed.find((c) => c.codeId === typed || c.title.toLowerCase() === typed);
    if (!known) {
      // A different code was typed: the next listed code brings its own edition.
      if (typed && typed !== editionFor.current) editionFor.current = '';
      return;
    }
    // A newly chosen code brings its own edition, or none: a year left from another code would
    // file this one under that code's year without anyone choosing it.
    const fillEdition = editionFor.current !== known.codeId;
    editionFor.current = known.codeId;
    if (known.codeId !== value.codeId || (fillEdition && known.edition !== value.edition))
      change({ codeId: known.codeId, ...(fillEdition ? { edition: known.edition } : {}) });
  }, [listed, value.codeId]);
  const account = state.accounts.find((a) => a.id === accountId);
  const cannotRead =
    !account || ['needs_login', 'expired', 'blocked'].includes(account.status)
      ? 'Choose a signed-in account to read the list from UpCodes.'
      : '';
  function readFromSite() {
    setReading(true);
    setProblem('');
    window.codepull
      .catalog('codes', slug, accountId, true)
      .then(
        (list) => current.current === slug && setCodes({ slug, list }),
        (e: unknown) => setProblem(readable(e)),
      )
      .finally(() => setReading(false));
  }
  return (
    <div className="grid-two">
      <div className="stack-small">
        <label className="field">
          Jurisdiction
          <input
            required
            list={id + 'j'}
            pattern={slugPattern}
            title="Pick a jurisdiction, or type its short name from the UpCodes page address"
            aria-describedby={id + 'jh'}
            value={value.jurisdiction}
            onChange={(e) => change({ jurisdiction: e.target.value })}
            placeholder="california"
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <datalist id={id + 'j'}>
          {jurisdictions.map((j) => (
            <option key={j.slug} value={j.slug} label={j.name} />
          ))}
        </datalist>
        <p className="hint" id={id + 'jh'}>
          {place
            ? place.name
            : slug
              ? 'Not in the list. It is used exactly as typed.'
              : 'Pick from the list, or type the short name used in the UpCodes page address.'}
        </p>
      </div>
      <div className="stack-small">
        <label className="field">
          Code
          <input
            required
            list={id + 'c'}
            pattern={slugPattern}
            title="Pick a code, or type its short name from the UpCodes page address"
            aria-describedby={id + 'ch'}
            value={value.codeId}
            onChange={(e) => change({ codeId: e.target.value })}
            placeholder="ca-electric-code-2022"
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <datalist id={id + 'c'}>
          {listed.map((c) => (
            <option
              key={c.codeId}
              value={c.codeId}
              label={c.title + (c.edition ? ' · ' + c.edition : '')}
            />
          ))}
        </datalist>
        <div className="hint" id={id + 'ch'}>
          {code ? (
            <span>{code.title}. </span>
          ) : !usable ? (
            <span>Choose a jurisdiction to see its saved codes. </span>
          ) : listed.length ? (
            <span>
              {listed.length} saved {listed.length === 1 ? 'code' : 'codes'} for {placeName}. Pick one,
              or type the short name from the page address.{' '}
            </span>
          ) : (
            <span>
              No saved code list for {placeName} yet. Type the code’s short name from the page address,
              or read the list.{' '}
            </span>
          )}
          {usable &&
            (reading ? (
              <span className="inline" role="status">
                <LoaderCircle size={13} className="spin" aria-hidden="true" />
                Reading the list. This waits its turn in the page-load pacing.
              </span>
            ) : cannotRead ? (
              <span>{cannotRead}</span>
            ) : (
              <button type="button" className="plain-link" onClick={readFromSite}>
                <RefreshCw size={12} />
                {listed.length ? 'Read the list again' : 'Read the list from UpCodes'} (one page load)
              </button>
            ))}
          {problem && <Notice tone="error">{problem}</Notice>}
        </div>
      </div>
      <label className="field">
        Edition (year)
        <input
          required
          inputMode="numeric"
          pattern="(19|20)[0-9]{2}"
          title="A four-digit year such as 2022"
          maxLength={4}
          value={value.edition}
          onChange={(e) => change({ edition: e.target.value })}
          placeholder="2022"
        />
        {code && !code.edition && (
          <span className="hint">
            UpCodes lists this code with no year. Enter the year to file it under in your library. If its
            pages print no year either, they are read anyway, and each pull says the year is yours.
          </span>
        )}
      </label>
      {!wholeCode && (
        <>
          <label className="field">
            Section
            <input
              required
              value={value.section}
              onChange={(e) => change({ section: e.target.value })}
              placeholder="695.3"
              spellCheck={false}
            />
          </label>
          <label className="field">
            Scope
            <select
              value={value.scope}
              onChange={(e) => change({ scope: e.target.value as Target['scope'] })}
            >
              <option value="section">Whole section with its subsections</option>
              <option value="subsection">One subsection</option>
              <option value="article">Article</option>
              <option value="chapter">Chapter</option>
            </select>
          </label>
        </>
      )}
      <label className="field">
        Text basis
        <select
          value={value.textBasis}
          onChange={(e) => change({ textBasis: e.target.value as Target['textBasis'] })}
        >
          <option value="jurisdiction_adopted">As adopted by the jurisdiction</option>
          <option value="model_via_unamended_page">Model code text (page without amendments)</option>
        </select>
      </label>
    </div>
  );
}
/**
 * A whole code: its contents become a plan with one PDF per chapter and appendix. Claude is not
 * used. The plan shows its page loads and roughly how long it takes before anything is pulled.
 */
function WholeCodeForm({ segmented }: { segmented: ReactNode }) {
  const { state, busy, run, openPlan } = useWorkspace();
  const [target, setTarget] = useState<Target>(() => ({ ...blankTarget(), scope: 'chapter' }));
  const [account, setAccount] = useState(state.accounts.find((a) => a.isDefault)?.id ?? '');
  const [includeDocx, setDocx] = useState(false);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run('Reading the contents…', async () => {
      const plan = await window.codepull.harvest({
        jurisdiction: target.jurisdiction.trim().toLowerCase(),
        codeId: target.codeId.trim().toLowerCase(),
        edition: target.edition.trim(),
        textBasis: target.textBasis,
        accountId: account,
        includeDocx,
      });
      openPlan(plan);
    });
  };
  return (
    <form className="panel" onSubmit={submit}>
      {segmented}
      <div className="panel-body stack">
        <h2>Pull a whole code</h2>
        <p className="hint">
          CodePull reads the code’s contents (one page load, or the list it saved this week) and drafts a
          plan with one PDF per chapter and appendix, in order. A chapter the contents mark as reserved,
          or strike through as deleted by the jurisdiction, gets no document and no page load. The plan
          shows how many page loads it takes and roughly how long before you approve it. Claude is not
          used.
        </p>
        <TargetFields
          value={target}
          change={(patch) => setTarget((t) => ({ ...t, ...patch }))}
          accountId={account}
          wholeCode
        />
        <div className="grid-two">
          <AccountSelect value={account} change={setAccount} />
          <label className="field">
            Documents
            <select
              value={includeDocx ? 'both' : 'pdf'}
              onChange={(e) => setDocx(e.target.value === 'both')}
            >
              <option value="pdf">PDF</option>
              <option value="both">PDF and Word document</option>
            </select>
          </label>
        </div>
      </div>
      <div className="form-footer">
        <span className="hint">Nothing is pulled until you approve the plan.</span>
        <button className="button primary" type="submit" disabled={!!busy || !account}>
          {busy === 'Reading the contents…' ? (
            <Busy label={busy} />
          ) : (
            <>
              Read the contents
              <ArrowRight size={15} />
            </>
          )}
        </button>
      </div>
    </form>
  );
}

export function AccountSelect({ value, change }: { value: string; change: (id: string) => void }) {
  const { state } = useWorkspace();
  return (
    <label className="field">
      Source account
      <select value={value} onChange={(e) => change(e.target.value)}>
        <option value="">Choose an account</option>
        {state.accounts.map((a) => (
          <option value={a.id} key={a.id}>
            {a.label}
            {a.isDefault ? ' (default)' : ''}
            {a.status === 'ok' ? '' : ' · ' + accountStatus(a.status).label.toLowerCase()}
          </option>
        ))}
      </select>
    </label>
  );
}
export function SourceUrlField({ value, change }: { value: string; change: (value: string) => void }) {
  return (
    <label className="field">
      Source page address <span className="muted">Optional. The UpCodes page that holds it.</span>
      <input
        type="url"
        placeholder="https://up.codes/viewer/…"
        value={value}
        onChange={(e) => change(e.target.value.trim())}
      />
    </label>
  );
}

/** The two things a new workspace needs, each with its real state. */
export function SetupChecklist({ compact = false }: { compact?: boolean }) {
  const { state, navigate } = useWorkspace();
  const signedIn = state.accounts.filter((a) => a.status === 'ok').length;
  // Sign-in that the page did not confirm still lets the account pull, until a page asks for it.
  const unconfirmed = state.accounts.filter((a) => a.status === 'unconfirmed').length;
  const steps: {
    id: string;
    done: boolean;
    title: string;
    status: string;
    detail: string;
    action: string;
    page: Page;
  }[] = [
    {
      id: 'key',
      done: state.hasKey && state.models.length > 0,
      title: 'Anthropic API key',
      status: !state.hasKey
        ? 'Not added'
        : state.models.length
          ? 'Key saved'
          : 'Key saved, but no model is available',
      detail:
        'Needed for plain-language requests and project plans. The library and exact section requests work without a key.',
      action: state.hasKey ? 'Manage key' : 'Add key',
      page: 'Settings',
    },
    {
      id: 'account',
      done: signedIn + unconfirmed > 0,
      title: 'UpCodes account',
      status: signedIn
        ? signedIn + ' signed in'
        : unconfirmed
          ? 'Added, sign-in not confirmed'
          : state.accounts.length
            ? 'Added, not signed in yet'
            : 'No account yet',
      detail: 'Sign in once in the account window. CodePull never sees your password.',
      action: !state.accounts.length ? 'Add account' : signedIn ? 'Manage accounts' : 'Sign in',
      page: 'Accounts',
    },
  ];
  const done = steps.filter((s) => s.done).length;
  return (
    <section className="panel" aria-label="Setup checklist">
      <div className="panel-body">
        <div className="row-between">
          <h2 className="small-heading">{compact ? 'Workspace' : 'Set up CodePull'}</h2>
          <span className="hint" role="status">
            {done} of {steps.length} done
          </span>
        </div>
        <ol className="checklist">
          {steps.map((step) => (
            <li key={step.id} data-step={step.id} data-done={step.done}>
              {step.done ? (
                <CircleCheck size={18} className="check-done" aria-hidden="true" />
              ) : (
                <Circle size={18} className="check-open" aria-hidden="true" />
              )}
              <div className="grow">
                <strong>{step.title}</strong>
                <small>
                  <span className="sr-only">{step.done ? 'Done: ' : 'To do: '}</span>
                  {step.status}
                </small>
                {!compact && <p className="hint">{step.detail}</p>}
              </div>
              <button className="plain-link" onClick={() => navigate(step.page)}>
                {step.action}
                <ChevronRight size={13} />
              </button>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

/** A yes/no remembered on this computer, for how the home screen is laid out. */
function useRemembered(key: string, initial: boolean) {
  const [value, setValue] = useState(() => {
    try {
      const saved = localStorage.getItem(key);
      return saved === null ? initial : saved === '1';
    } catch {
      return initial;
    }
  });
  const change = (next: boolean) => {
    setValue(next);
    try {
      localStorage.setItem(key, next ? '1' : '0');
    } catch {
      // It holds until CodePull closes.
    }
  };
  return [value, change] as const;
}

/** A list on the home screen that can be folded away. The choice is remembered. */
function HomeSection({
  title,
  remember,
  actions,
  children,
}: {
  title: string;
  /** Where the folded state is remembered. */
  remember: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const [collapsed, setCollapsed] = useRemembered(remember, false);
  const id = useId();
  return (
    <section aria-label={title}>
      <div className="section-heading">
        <h2>
          <button
            type="button"
            className="section-toggle"
            aria-expanded={!collapsed}
            aria-controls={id}
            onClick={() => setCollapsed(!collapsed)}
          >
            {collapsed ? <ChevronRight size={16} /> : <ChevronDown size={16} />}
            {title}
          </button>
        </h2>
        {!collapsed && actions && <span className="actions">{actions}</span>}
      </div>
      <div id={id} hidden={collapsed}>
        {children}
      </div>
    </section>
  );
}

export function RequestPage() {
  const { state, busy, run, startRun, shownRun, showRun, openSample, openPull, navigate } =
    useWorkspace();
  const [mode, setMode] = useState<RunRequest['mode']>('quick');
  const [whole, setWhole] = useState(false);
  const [modeSelected, setModeSelected] = useState(false);
  const [request, setRequest] = useState('');
  const [exact, setExact] = useState(false);
  const [target, setTarget] = useState<Target>(blankTarget);
  const [account, setAccount] = useState(state.accounts.find((a) => a.isDefault)?.id ?? '');
  const [includeDocx, setDocx] = useState(false);
  const [forceRefresh, setRefresh] = useState(false);
  const [sourceUrl, setUrl] = useState('');
  const text = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!state.accounts.some((a) => a.id === account)) {
      setAccount(state.accounts.find((a) => a.isDefault)?.id ?? '');
    }
  }, [account, state.accounts]);
  function changeMode(m: RunRequest['mode']) {
    setWhole(false);
    setMode(m);
    setModeSelected(true);
  }
  function edit(value: string) {
    setRequest(value);
    if (!modeSelected) setMode(value.length > 480 || value.split('\n').length > 4 ? 'project' : 'quick');
  }
  const explicit = mode === 'quick' && exact;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void startRun({
      mode,
      request: explicit ? '' : request.trim(),
      accountId: account,
      includeDocx,
      forceRefresh,
      ...(explicit
        ? {
            target: {
              ...target,
              jurisdiction: target.jurisdiction.trim().toLowerCase(),
              codeId: target.codeId.trim().toLowerCase(),
              section: target.section.trim(),
            },
          }
        : {}),
      ...(sourceUrl ? { sourceUrl } : {}),
    }).then((id) => {
      if (!id) return;
      setRequest('');
      setTarget((t) => ({ ...t, section: '' }));
      setUrl('');
      setRefresh(false);
      setModeSelected(false);
    });
  };
  const reuse = (run: AgentRun) => {
    setExact(false);
    setRequest(run.request);
    setMode(run.kind === 'project_plan' ? 'project' : 'quick');
    setModeSelected(true);
    // The text box may only appear with the next render.
    requestAnimationFrame(() => text.current?.focus());
  };
  // Only what the user asked for is a request here. The queue's own Claude runs, its search for a
  // page and its look at one, belong to their pull and are shown with it in the queue.
  const shown = runToShow(state.runs, shownRun);
  const listedRuns = state.runs.filter((r) => isUserRun(r) && !r.dismissed);
  const working = (r: AgentRun) => r.status === 'running' || r.status === 'awaiting_user';
  const listedPulls = state.pulls.filter((p) => p.status !== 'deleted' && !p.dismissed);
  const recent = listedPulls.slice(0, 4);
  /** Off the home screen only: a pull stays in the library, a request keeps its plan and pulls. */
  const dismiss = (list: 'requests' | 'pulls', id?: string) => {
    if (list === 'requests' && (!id || id === shown?.id) && !(shown && working(shown))) showRun('');
    void run(id ? 'Removing from the list…' : 'Clearing the list…', () =>
      window.codepull.dismiss(list, id),
    );
  };
  // A key is optional, so the checklist steps aside once an account is signed in.
  const setupDone = state.accounts.some((a) => a.status === 'ok' || a.status === 'unconfirmed');
  const pace = state.settings.pacing;
  const segmented = (
    <div className="segmented" role="group" aria-label="Kind of request">
      <button
        type="button"
        aria-pressed={!whole && mode === 'quick'}
        onClick={() => changeMode('quick')}
      >
        <FileSearch size={17} />
        Quick pull
      </button>
      <button
        type="button"
        aria-pressed={!whole && mode === 'project'}
        onClick={() => changeMode('project')}
      >
        <FolderKanban size={17} />
        Project plan
      </button>
      <button type="button" aria-pressed={whole} onClick={() => setWhole(true)}>
        <BookOpen size={17} />
        Whole code
      </button>
    </div>
  );
  return (
    <>
      <PageTitle
        title="New request"
        subtitle="Ask for a code section in your own words, or describe a project and get a pull plan."
      />
      <div className="request-layout">
        <div className="stack">
          {!setupDone && <SetupChecklist />}
          {whole ? (
            <WholeCodeForm segmented={segmented} />
          ) : (
            <form className="panel" onSubmit={submit}>
              {segmented}
              <div className="panel-body stack">
                <div className="row-between">
                  <h2>
                    {explicit
                      ? 'Exact section'
                      : mode === 'quick'
                        ? 'What do you need to pull?'
                        : 'Describe your project'}
                  </h2>
                  {mode === 'quick' && (
                    <button type="button" className="plain-link" onClick={() => setExact(!exact)}>
                      {exact ? 'Use a written request' : 'Enter exact section'}
                      <ChevronRight size={13} />
                    </button>
                  )}
                </div>
                {explicit ? (
                  <>
                    <p className="hint">
                      An exact section goes straight to the pull queue. Claude is not used and no API key
                      is needed.
                    </p>
                    <TargetFields
                      value={target}
                      change={(patch) => setTarget((t) => ({ ...t, ...patch }))}
                      accountId={account}
                    />
                  </>
                ) : (
                  <label className="field">
                    <span className="sr-only">
                      {mode === 'quick' ? 'Your request' : 'Project description'}
                    </span>
                    <textarea
                      ref={text}
                      className="request-text"
                      required
                      rows={mode === 'quick' ? 4 : 7}
                      value={request}
                      onChange={(e) => edit(e.target.value)}
                      placeholder={
                        mode === 'quick'
                          ? 'e.g. fire pump power sources in the California Electrical Code 2022, or CEC 2022 695.3'
                          : 'Where the project is, which code editions apply, the building, its systems and anything unusual…'
                      }
                    />
                  </label>
                )}
                <div className="grid-two">
                  <AccountSelect value={account} change={setAccount} />
                  <label className="field">
                    Documents
                    <select
                      value={includeDocx ? 'both' : 'pdf'}
                      onChange={(e) => setDocx(e.target.value === 'both')}
                    >
                      <option value="pdf">PDF</option>
                      <option value="both">PDF and Word document</option>
                    </select>
                  </label>
                </div>
                <details className="request-options">
                  <summary>
                    <SlidersHorizontal size={14} />
                    Options
                  </summary>
                  <div className="stack-small">
                    <label className="checkline">
                      <input
                        type="checkbox"
                        checked={forceRefresh}
                        onChange={(e) => setRefresh(e.target.checked)}
                      />
                      Pull again even if the section is already in the library
                    </label>
                    <SourceUrlField value={sourceUrl} change={setUrl} />
                  </div>
                </details>
                {!explicit && !state.hasKey && (
                  <Notice live={false}>
                    {mode === 'project'
                      ? 'A project plan needs an Anthropic API key. '
                      : 'No Anthropic API key yet. You can still paste an UpCodes page address, type an exact request such as “CEC 2022 695.3”, or choose Enter exact section. '}
                    <button type="button" className="plain-link" onClick={() => navigate('Settings')}>
                      Add a key in Settings <ArrowRight size={12} />
                    </button>
                  </Notice>
                )}
                {!explicit && state.hasKey && state.claude.spend.reached && (
                  <Notice tone="warn" live={false}>
                    {spendStopMessage(state.claude.spend)}{' '}
                    {mode === 'project'
                      ? 'A project plan needs Claude. '
                      : 'You can still paste an UpCodes page address, type an exact request such as “CEC 2022 695.3”, or choose Enter exact section. '}
                    <button type="button" className="plain-link" onClick={() => navigate('Settings')}>
                      Raise the limit in Settings <ArrowRight size={12} />
                    </button>
                  </Notice>
                )}
                {mode === 'quick' && !explicit && state.hasKey && (
                  <p className="hint">
                    Your request is sent to the Anthropic API so Claude can work out the code and
                    section. An exact request such as “CEC 2022 695.3” or an UpCodes page address is
                    queued without Claude.
                  </p>
                )}
              </div>
              <div className="form-footer">
                <span className="hint">
                  {explicit
                    ? 'Queued at once. The library is checked first.'
                    : mode === 'quick'
                      ? 'The library is checked first, so a saved section loads no page.'
                      : 'You review the facts and every section before anything is pulled.'}
                </span>
                <button className="button primary" type="submit" disabled={!!busy}>
                  {busy === 'Starting…' ? (
                    <Busy label={busy} />
                  ) : (
                    <>
                      Start
                      <ArrowRight size={15} />
                    </>
                  )}
                </button>
              </div>
            </form>
          )}
          {shown && <RunPanel key={shown.id} run={shown} reuse={reuse} close={() => showRun('')} />}
          {listedRuns.length > 0 && (
            <HomeSection
              title="Recent requests"
              remember="codepull.home.requests-collapsed"
              actions={
                listedRuns.some((r) => !working(r)) && (
                  <button
                    className="plain-link"
                    disabled={!!busy}
                    title="Takes every finished request off this list. Plans, pulls and costs stay."
                    onClick={() => dismiss('requests')}
                  >
                    Clear list
                  </button>
                )
              }
            >
              <div className="panel">
                {listedRuns.slice(0, 8).map((r) => {
                  const status = runStatus[r.status];
                  return (
                    <div className="list-row" key={r.id}>
                      <div className="mini-icon">
                        <History size={15} />
                      </div>
                      <div className="grow">
                        <div className="request-line">
                          {r.request.length > 110 ? r.request.slice(0, 110) + '…' : r.request}
                        </div>
                        <div className="muted">
                          {r.kind === 'project_plan' ? 'Project plan' : 'Quick pull'} ·{' '}
                          {dateTime(r.createdAt)}
                        </div>
                      </div>
                      <Badge value={status.label} tone={status.tone} />
                      <button
                        className="plain-link"
                        aria-pressed={shown?.id === r.id}
                        onClick={() => showRun(r.id)}
                      >
                        {shown?.id === r.id ? 'Showing' : 'Show'}
                      </button>
                      {!working(r) && (
                        <button
                          className="icon-button"
                          disabled={!!busy}
                          aria-label="Remove this request from the list"
                          title="Remove from this list. Its plan, pulls and cost stay."
                          onClick={() => dismiss('requests', r.id)}
                        >
                          <X size={14} />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </HomeSection>
          )}
          <HomeSection
            title="Recent pulls"
            remember="codepull.home.pulls-collapsed"
            actions={
              <>
                {recent.length > 0 && (
                  <button
                    className="plain-link"
                    disabled={!!busy}
                    title="Takes every pull off this list. They all stay in the library."
                    onClick={() => dismiss('pulls')}
                  >
                    Clear list
                  </button>
                )}
                <button className="plain-link" onClick={() => navigate('Library')}>
                  Open library <ArrowRight size={13} />
                </button>
              </>
            }
          >
            <div className="panel">
              {recent.length ? (
                recent.map((p) => (
                  <div className="list-row" key={p.id}>
                    <div className="mini-icon">
                      <FileCheck2 size={16} />
                    </div>
                    <div className="grow">
                      <button className="plain-title" onClick={() => void openPull(p.id)}>
                        {p.title || p.target.codeId} § {p.target.section}
                      </button>
                      <div className="muted">Pulled {dateTime(p.pulledAt)}</div>
                    </div>
                    {p.isSample ? (
                      <Badge value="Sample" />
                    ) : p.needsReview && !p.reviewedAt ? (
                      <Badge value="Needs review" tone="warn" />
                    ) : (
                      <Badge value="Verified" tone="good" />
                    )}
                    <button
                      className="icon-button"
                      disabled={!!busy}
                      aria-label="Remove this pull from the list"
                      title="Remove from this list. The pull stays in the library."
                      onClick={() => dismiss('pulls', p.id)}
                    >
                      <X size={14} />
                    </button>
                  </div>
                ))
              ) : state.pulls.some((p) => p.status !== 'deleted') ? (
                <Empty icon={LibraryBig} title="List cleared">
                  New pulls appear here. Everything you pulled is still in the library.
                </Empty>
              ) : (
                <Empty icon={LibraryBig} title="Nothing pulled yet">
                  Finished pulls appear here with their source and pull date.
                </Empty>
              )}
            </div>
          </HomeSection>
        </div>
        <div className="stack side-stack">
          {setupDone && <SetupChecklist compact />}
          {state.sampleAvailable && <SampleCard open={() => void openSample()} busy={!!busy} />}
          <section className="panel">
            <div className="panel-body stack-small">
              <h2 className="small-heading">How pulls run</h2>
              <p className="hint">
                CodePull opens each page in your own Codes/Standards session, about one page every{' '}
                {Math.round(pace.minDelaySec + pace.jitterSec / 2)} seconds, and stops as soon as the
                site asks for anything. You can leave it running.
              </p>
              <p className="hint">
                CodePull never buys, starts a trial or signs up for anything, and never switches a pull
                to another account by itself.
              </p>
              <button
                className="plain-link"
                onClick={() => {
                  // Pacing is one of the settings CodePull chose: it sits in the advanced part.
                  setAdvancedShown(true);
                  navigate('Settings');
                }}
              >
                Change in the advanced settings <ChevronRight size={13} />
              </button>
            </div>
          </section>
        </div>
      </div>
    </>
  );
}
