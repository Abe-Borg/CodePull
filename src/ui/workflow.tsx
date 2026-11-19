import {
  ArrowRight,
  Check,
  ExternalLink,
  Eye,
  FileScan,
  ListOrdered,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  Star,
  Trash2,
  UsersRound,
  X,
} from 'lucide-react';
import { useState } from 'react';
import type { Account, Job } from '../shared/bridge';
import { Badge, dateTime, Empty, Modal, Notice, PageTitle } from './components';
import { useWorkspace } from './context';
import { PullReviewDetails } from './pull-review';

export function QueuePage() {
  const { state, busy, run, notify, navigate, openPull } = useWorkspace();
  const [status, setStatus] = useState('');
  const [account, setAccount] = useState('');
  const [plan, setPlan] = useState('');
  const jobs = state.jobs.filter(
    (j) =>
      (!status || j.status === status) &&
      (!account || j.accountId === account) &&
      (!plan || j.planId === plan),
  );
  const [cancel, setCancel] = useState<Job | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState('');
  async function cancelJob() {
    if (!cancel || cancelling) return;
    setCancelling(true);
    try {
      await window.codepull.job('cancel', cancel.id);
      setCancel(null);
      notify('Job cancelled.');
    } catch (err) {
      setCancelError(err instanceof Error ? err.message : 'Could not cancel this job.');
    } finally {
      setCancelling(false);
    }
  }
  function action(job: Job, kind: 'open' | 'capture' | 'retry') {
    void run(
      kind === 'capture' ? 'Verifying capture…' : kind === 'open' ? 'Opening source…' : 'Updating job…',
      async () => {
        await window.codepull.job(kind, job.id);
        if (kind === 'open')
          notify(
            'Highlight the section in the source window, then return here and choose Capture selection.',
          );
      },
    );
  }
  return (
    <>
      <PageTitle
        title="Pull queue"
        subtitle="Open each source, select the requested section and capture it for verification."
        action={
          <button
            className="button"
            disabled={!!busy}
            onClick={() => void run('Updating queue…', () => window.codepull.pause(!state.paused))}
          >
            {state.paused ? <Play size={14} /> : <Pause size={14} />}{' '}
            {state.paused ? 'Resume queue' : 'Pause queue'}
          </button>
        }
      />
      <div className="stack">
        {state.paused && <Notice>The queue is paused. Resume when you are ready to capture.</Notice>}
        {state.jobs.some((j) => j.status === 'blocked') && (
          <Notice error>
            One or more pulls need attention. Review the reason on the job before retrying.
          </Notice>
        )}
        <div className="panel">
          <div className="panel-heading">
            <h2>
              Jobs <span className="count">{state.jobs.length}</span>
            </h2>
          </div>
          <div className="filter-bar">
            <select
              aria-label="Filter jobs by status"
              value={status}
              onChange={(e) => setStatus(e.target.value)}
            >
              <option value="">All statuses</option>
              {['queued', 'extracting', 'checking', 'complete', 'blocked', 'failed', 'cancelled'].map(
                (x) => (
                  <option key={x}>{x}</option>
                ),
              )}
            </select>
            <select
              aria-label="Filter jobs by account"
              value={account}
              onChange={(e) => setAccount(e.target.value)}
            >
              <option value="">All accounts</option>
              {state.accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter jobs by plan"
              value={plan}
              onChange={(e) => setPlan(e.target.value)}
            >
              <option value="">All plans</option>
              {state.plans.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </select>
          </div>
          {!jobs.length ? (
            <Empty
              icon={ListOrdered}
              title={state.jobs.length ? 'No matching jobs' : 'The queue is clear'}
            >
              {state.jobs.length ? (
                'Adjust the filters to see more jobs.'
              ) : (
                <>
                  Approve a request or project plan to queue a pull.
                  <br />
                  <button className="button" onClick={() => navigate('Project plans')}>
                    View plans <ArrowRight size={13} />
                  </button>
                </>
              )}
            </Empty>
          ) : (
            jobs.map((j) => (
              <div className="job-row" key={j.itemId}>
                <div className="row-between">
                  <div className="inline">
                    <span className="section-number">§ {j.target.section}</span>
                    <h3>{j.target.codeId}</h3>
                  </div>
                  <Badge value={j.status} />
                </div>
                <div className="muted">
                  {j.target.edition} · {j.target.jurisdiction} ·{' '}
                  {state.accounts.find((a) => a.id === j.accountId)?.label || 'Account unavailable'} ·
                  Attempt {j.attempt} · {dateTime(j.updatedAt)}
                </div>
                <p className="hint">
                  {j.pull && j.status === 'complete'
                    ? (j.fromCache ? 'Reused library pull from ' : 'Captured ') +
                      dateTime(j.pull.pulledAt)
                    : j.detail ||
                      (j.status === 'queued'
                        ? 'Waiting for you to open the source and select the complete section.'
                        : j.reason)}
                </p>
                {j.pull && <PullReviewDetails key={j.pull.id} pull={j.pull} />}
                <div className="actions">
                  {j.status === 'queued' && (
                    <>
                      <button
                        className="button"
                        disabled={!!busy || state.paused}
                        onClick={() => action(j, 'open')}
                      >
                        <ExternalLink size={14} />
                        Open source
                      </button>
                      <button
                        className="button primary"
                        disabled={!!busy || state.paused}
                        onClick={() => action(j, 'capture')}
                      >
                        <FileScan size={14} />
                        Capture selection
                      </button>
                    </>
                  )}
                  {(j.status === 'blocked' || j.status === 'failed') && (
                    <>
                      <button
                        className="button"
                        disabled={!!busy}
                        onClick={() =>
                          void run('Opening account…', () =>
                            window.codepull.account('open', j.accountId),
                          )
                        }
                      >
                        <UsersRound size={14} />
                        Open account
                      </button>
                      <button
                        className="button"
                        disabled={!!busy || state.paused}
                        onClick={() => action(j, 'retry')}
                      >
                        <RotateCw size={14} />
                        Retry
                      </button>
                    </>
                  )}
                  {j.status === 'complete' && j.pull && (
                    <button className="button" onClick={() => void openPull(j.pull!.id)}>
                      <Eye size={14} />
                      Open pull
                    </button>
                  )}
                  {['queued', 'blocked', 'failed', 'extracting', 'checking'].includes(j.status) && (
                    <button
                      className="plain-link"
                      onClick={() => {
                        setCancelError('');
                        setCancel(j);
                      }}
                    >
                      <X size={13} />
                      Cancel
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
      {cancel && (
        <Modal title="Cancel this job?" close={() => setCancel(null)}>
          <div className="stack">
            <p className="hint">
              The pull for {cancel.target.codeId} § {cancel.target.section} will be cancelled.
            </p>
            {cancelError && <Notice error>{cancelError}</Notice>}
            <div className="actions">
              <button className="button" onClick={() => setCancel(null)}>
                Keep job
              </button>
              <button className="button danger" disabled={cancelling} onClick={() => void cancelJob()}>
                Cancel job
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}

export function AccountsPage() {
  const { state, busy, run, notify, error, navigate } = useWorkspace();
  const [editor, setEditor] = useState<Account | 'new' | null>(null);
  const [name, setName] = useState('');
  const [remove, setRemove] = useState<Account | null>(null);
  function edit(account: Account | 'new') {
    setEditor(account);
    setName(account === 'new' ? '' : account.label);
  }
  function perform(action: 'check' | 'open' | 'default', account: Account) {
    void run(
      action === 'check'
        ? 'Checking session…'
        : action === 'open'
          ? 'Opening sign-in…'
          : 'Setting default…',
      () => window.codepull.account(action, account.id),
    );
  }
  return (
    <>
      <PageTitle
        title="Accounts"
        subtitle="Manage your UpCodes accounts and their independent browser sessions."
        action={
          <button className="button primary" disabled={!!busy} onClick={() => edit('new')}>
            <Plus size={15} />
            Add account
          </button>
        }
      />
      <div className="stack">
        {!state.settings.acceptedTerms && (
          <Notice>
            Review the source-access terms before opening an account window.{' '}
            <button className="plain-link" onClick={() => navigate('Settings')}>
              Review terms
              <ArrowRight size={12} />
            </button>
          </Notice>
        )}
        <div className="panel">
          <div className="panel-heading">
            <h2>
              UpCodes <span className="count">{state.accounts.length}</span>
            </h2>
            <Badge value="Assisted browsing" />
          </div>
          {!state.accounts.length ? (
            <Empty icon={UsersRound} title="No accounts connected">
              Add a label, then sign in to UpCodes in its dedicated browser window.
            </Empty>
          ) : (
            state.accounts.map((a) => (
              <div key={a.id} className="job-row">
                <div className="row-between">
                  <div className="inline">
                    <h3>{a.label}</h3>
                    {a.isDefault && <Badge value="default" />}
                  </div>
                  <span role="status">
                    <Badge value={a.status === 'ok' ? 'connected' : a.status} />
                  </span>
                </div>
                <div className="muted">Last checked {dateTime(a.checkedAt)}</div>
                {a.sessionCheckReason && (
                  <p className="hint" role="status">
                    {a.sessionCheckReason}
                  </p>
                )}
                <div className="actions">
                  <button disabled={!!busy} className="button" onClick={() => perform('open', a)}>
                    <ExternalLink size={14} />
                    Open sign-in window
                  </button>
                  <button disabled={!!busy} className="button" onClick={() => perform('check', a)}>
                    <RefreshCw size={14} />
                    Check session
                  </button>
                  {!a.isDefault && (
                    <button disabled={!!busy} className="button" onClick={() => perform('default', a)}>
                      <Star size={14} />
                      Make default
                    </button>
                  )}
                  <button
                    className="icon-button"
                    aria-label={'Rename ' + a.label}
                    onClick={() => edit(a)}
                  >
                    <Pencil size={14} />
                  </button>
                  <button
                    className="icon-button danger"
                    aria-label={'Remove ' + a.label}
                    onClick={() => setRemove(a)}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
      {editor && (
        <Modal
          title={editor === 'new' ? 'Add an UpCodes account' : 'Rename account'}
          close={() => setEditor(null)}
        >
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              void run('Saving account…', async () => {
                await window.codepull.account(
                  editor === 'new' ? 'add' : 'rename',
                  editor === 'new' ? '' : editor.id,
                  name.trim(),
                );
                setEditor(null);
                notify(
                  editor === 'new'
                    ? 'Account added. Use Open sign-in window to sign in.'
                    : 'Account renamed.',
                );
              });
            }}
          >
            <label className="field">
              Account label
              <input
                required
                maxLength={100}
                placeholder="e.g. Work subscription"
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            {editor === 'new' && (
              <p className="hint">Enter your credentials directly in the site's sign-in window.</p>
            )}
            {error && <Notice error>{error}</Notice>}
            <div className="actions">
              <button type="button" className="button" onClick={() => setEditor(null)}>
                Cancel
              </button>
              <button type="submit" className="button primary" disabled={!name.trim() || !!busy}>
                <Check size={14} />
                {editor === 'new' ? 'Add account' : 'Save label'}
              </button>
            </div>
          </form>
        </Modal>
      )}
      {remove && (
        <Modal title="Remove account?" close={() => setRemove(null)}>
          <div className="stack">
            <p className="hint">
              Remove {remove.label} and its local browser session from this workspace.
            </p>
            {error && <Notice error>{error}</Notice>}
            <div className="actions">
              <button className="button" onClick={() => setRemove(null)}>
                Keep account
              </button>
              <button
                className="button danger"
                disabled={!!busy}
                onClick={() =>
                  void run('Removing account…', async () => {
                    await window.codepull.account('remove', remove.id);
                    setRemove(null);
                    notify('Account removed.');
                  })
                }
              >
                Remove account
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
