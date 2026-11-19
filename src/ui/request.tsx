import {
  ArrowRight,
  ChevronRight,
  ClipboardCheck,
  FileCheck2,
  FileSearch,
  FolderKanban,
  KeyRound,
  LibraryBig,
  ListOrdered,
  SlidersHorizontal,
  UsersRound,
} from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import type { DraftRequest, Target } from '../shared/bridge';
import { Badge, Busy, dateTime, Empty, Notice, PageTitle, SampleCard } from './components';
import { useWorkspace } from './context';

export const blankTarget = (): Target => ({
  jurisdiction: '',
  codeId: '',
  edition: '',
  section: '',
  scope: 'section',
  textBasis: 'jurisdiction_adopted',
});
export function TargetFields({
  value,
  change,
}: {
  value: Target;
  change: (patch: Partial<Target>) => void;
}) {
  return (
    <div className="grid-two">
      <label className="field">
        Jurisdiction slug
        <input
          required
          value={value.jurisdiction}
          onChange={(e) => change({ jurisdiction: e.target.value })}
          placeholder="california"
        />
      </label>
      <label className="field">
        Code slug
        <input
          required
          value={value.codeId}
          onChange={(e) => change({ codeId: e.target.value })}
          placeholder="ca-electric-code-2022"
        />
      </label>
      <label className="field">
        Edition
        <input
          required
          inputMode="numeric"
          pattern="(19|20)[0-9]{2}"
          maxLength={4}
          value={value.edition}
          onChange={(e) => change({ edition: e.target.value })}
          placeholder="2022"
        />
      </label>
      <label className="field">
        Section
        <input
          required
          value={value.section}
          onChange={(e) => change({ section: e.target.value })}
          placeholder="695.3"
        />
      </label>
      <label className="field">
        Scope
        <select
          value={value.scope}
          onChange={(e) => change({ scope: e.target.value as Target['scope'] })}
        >
          <option value="section">Whole section</option>
          <option value="subsection">Subsection</option>
          <option value="article">Article</option>
          <option value="chapter">Chapter</option>
        </select>
      </label>
      <label className="field">
        Text basis
        <select
          value={value.textBasis}
          onChange={(e) => change({ textBasis: e.target.value as Target['textBasis'] })}
        >
          <option value="jurisdiction_adopted">Jurisdiction adopted</option>
          <option value="model_via_unamended_page">Unamended model text</option>
        </select>
      </label>
    </div>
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
          </option>
        ))}
      </select>
    </label>
  );
}
export function SourceUrlField({ value, change }: { value: string; change: (value: string) => void }) {
  return (
    <label className="field">
      Source page <span className="muted">Optional UpCodes viewer URL</span>
      <input
        type="url"
        placeholder="https://up.codes/viewer/…"
        value={value}
        onChange={(e) => change(e.target.value.trim())}
      />
    </label>
  );
}

export function RequestPage() {
  const { state, busy, run, draft, openPlan, openSample, openPull, navigate } = useWorkspace();
  const [mode, setMode] = useState<DraftRequest['mode']>('quick');
  const [modeSelected, setModeSelected] = useState(false);
  const [request, setRequest] = useState('');
  const [exact, setExact] = useState(false);
  const [target, setTarget] = useState<Target>(blankTarget);
  const [account, setAccount] = useState(state.accounts.find((a) => a.isDefault)?.id ?? '');
  const [includeDocx, setDocx] = useState(false);
  const [forceRefresh, setRefresh] = useState(false);
  const [sourceUrl, setUrl] = useState('');
  useEffect(() => {
    if (!state.accounts.some((a) => a.id === account)) {
      setAccount(state.accounts.find((a) => a.isDefault)?.id ?? '');
    }
  }, [account, state.accounts]);
  function changeMode(m: DraftRequest['mode']) {
    setMode(m);
    setModeSelected(true);
  }
  function edit(text: string) {
    setRequest(text);
    if (!modeSelected) setMode(text.length > 480 || text.split('\n').length > 4 ? 'project' : 'quick');
  }
  const explicit = mode === 'quick' && exact;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run('Preparing draft…', async () => {
      const plan = await draft({
        mode,
        request: explicit
          ? `${target.codeId} ${target.edition} §${target.section} · ${target.jurisdiction}`
          : request,
        accountId: account,
        includeDocx,
        forceRefresh,
        ...(explicit ? { target } : {}),
        ...(sourceUrl ? { sourceUrl } : {}),
      });
      openPlan(plan);
    });
  };
  const recent = state.pulls.filter((p) => p.status !== 'deleted').slice(0, 4);
  return (
    <>
      <PageTitle
        title="New request"
        subtitle="Retrieve a code section or build a pull plan from your project notes."
      />
      <div className="request-layout">
        <div className="stack">
          <form className="panel" onSubmit={submit}>
            <div className="segmented" aria-label="Request mode">
              <button type="button" aria-pressed={mode === 'quick'} onClick={() => changeMode('quick')}>
                <FileSearch size={17} />
                Quick pull
              </button>
              <button
                type="button"
                aria-pressed={mode === 'project'}
                onClick={() => changeMode('project')}
              >
                <FolderKanban size={17} />
                Project plan
              </button>
            </div>
            <div className="panel-body stack">
              <div className="row-between">
                <h2>
                  {explicit
                    ? 'Section details'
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
                    Use the jurisdiction and code slugs from the UpCodes viewer URL. You can draft an
                    exact request without Claude.
                  </p>
                  <TargetFields value={target} change={(patch) => setTarget({ ...target, ...patch })} />
                </>
              ) : (
                <label className="field">
                  <span className="sr-only">
                    {mode === 'quick' ? 'Code request' : 'Project description'}
                  </span>
                  <textarea
                    className="request-text"
                    required
                    rows={mode === 'quick' ? 4 : 6}
                    value={request}
                    onChange={(e) => edit(e.target.value)}
                    placeholder={
                      mode === 'quick'
                        ? 'e.g. California Electrical Code 2022, section 695.3 on fire pump power sources'
                        : 'Describe the location, adopted editions, building systems and sections you want to research…'
                    }
                  />
                </label>
              )}
              <div className="grid-two">
                <AccountSelect value={account} change={setAccount} />
                <label className="field">
                  Output format
                  <select
                    value={includeDocx ? 'both' : 'pdf'}
                    onChange={(e) => setDocx(e.target.value === 'both')}
                  >
                    <option value="pdf">PDF document</option>
                    <option value="both">PDF + Word document</option>
                  </select>
                </label>
              </div>
              <details className="request-options">
                <summary>
                  <SlidersHorizontal size={14} />
                  Pull options
                </summary>
                <div className="stack-small">
                  <label className="checkline">
                    <input
                      type="checkbox"
                      checked={forceRefresh}
                      onChange={(e) => setRefresh(e.target.checked)}
                    />
                    Refresh even if a matching pull is in the library
                  </label>
                  <SourceUrlField value={sourceUrl} change={setUrl} />
                </div>
              </details>
              {mode === 'project' && (
                <Notice>
                  Your project notes will be sent to the Anthropic API to draft a plan. You review each
                  target before capture.
                </Notice>
              )}
            </div>
            <div className="form-footer">
              <span className="hint inline">
                <ClipboardCheck size={15} />
                Review before capture
              </span>
              <button className="button primary" type="submit" disabled={!!busy}>
                {busy === 'Preparing draft…' ? (
                  <Busy label={busy} />
                ) : (
                  <>
                    Draft {mode === 'quick' ? 'request' : 'plan'}
                    <ArrowRight size={15} />
                  </>
                )}
              </button>
            </div>
          </form>
          <section>
            <div className="section-heading">
              <h2>Recent pulls</h2>
              <button className="plain-link" onClick={() => navigate('Library')}>
                View library <ArrowRight size={13} />
              </button>
            </div>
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
                      <div className="muted">{dateTime(p.pulledAt)}</div>
                    </div>
                    <Badge value={p.isSample ? 'sample' : p.needsReview ? 'needs review' : 'verified'} />
                  </div>
                ))
              ) : (
                <Empty icon={LibraryBig} title="Your library is ready">
                  Completed pulls will appear here with their source and pull date.
                </Empty>
              )}
            </div>
          </section>
        </div>
        <div className="stack side-stack">
          {state.sampleAvailable && <SampleCard open={() => void openSample()} busy={!!busy} />}
          <section className="panel">
            <div className="panel-body">
              <h2 className="small-heading">Workspace setup</h2>
              <div className="connection-row">
                <div className="mini-icon">
                  <KeyRound size={15} />
                </div>
                <div>
                  <strong>Claude API</strong>
                  <small>{state.hasKey ? 'Key saved' : 'Key needed'}</small>
                </div>
                <button className="plain-link" onClick={() => navigate('Settings')}>
                  {state.hasKey ? 'Manage' : 'Connect'}
                  <ChevronRight size={13} />
                </button>
              </div>
              <div className="connection-row">
                <div className="mini-icon">
                  <UsersRound size={16} />
                </div>
                <div>
                  <strong>UpCodes</strong>
                  <small>
                    {state.accounts.length
                      ? `${state.accounts.length} account${state.accounts.length === 1 ? '' : 's'}`
                      : 'No accounts'}
                  </small>
                </div>
                <button className="plain-link" onClick={() => navigate('Accounts')}>
                  {state.accounts.length ? 'Manage' : 'Set up'}
                  <ChevronRight size={13} />
                </button>
              </div>
            </div>
          </section>
          {!state.sampleAvailable && (
            <section className="panel">
              <div className="panel-body stack-small">
                <div className="inline">
                  <ListOrdered size={19} />
                  <h2 className="small-heading">Assisted capture</h2>
                </div>
                <p className="hint">
                  Approve a request, open its source from the queue, then highlight the section in the
                  UpCodes window. CodePull verifies the selected text before export.
                </p>
              </div>
            </section>
          )}
        </div>
      </div>
    </>
  );
}
