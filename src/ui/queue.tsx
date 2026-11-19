import {
  ArrowRight,
  ArrowRightLeft,
  ExternalLink,
  Eye,
  FileScan,
  Hand,
  ListOrdered,
  LoaderCircle,
  LogIn,
  Pause,
  Play,
  RotateCw,
  X,
} from 'lucide-react';
import { useState } from 'react';
import type { Account, Job } from '../shared/bridge';
import {
  Badge,
  Confirm,
  Countdown,
  dateTime,
  Empty,
  Meter,
  Modal,
  Notice,
  PageTitle,
  ProgressBar,
} from './components';
import { useWorkspace } from './context';
import {
  accountStatus,
  basisLabel,
  blockReason,
  clockTime,
  isOpen,
  isRunning,
  jobStatus,
  plainReason,
  progress,
  readable,
  scopeLabel,
  sectionLabel,
} from './format';
import { PullReviewDetails } from './pull-review';

const filters: [id: string, label: string, match: (job: Job) => boolean][] = [
  ['open', 'Open', (j) => isOpen(j.status)],
  ['waiting', 'Waiting', (j) => j.status === 'queued'],
  ['running', 'Running now', (j) => isRunning(j.status)],
  ['attention', 'Needs attention', (j) => j.status === 'blocked' || j.status === 'failed'],
  ['done', 'Done', (j) => j.status === 'complete'],
  ['cancelled', 'Cancelled', (j) => j.status === 'cancelled'],
];

/** How one account is keeping to the page-load pacing. */
function PaceCard({ account, open }: { account: Account; open: number }) {
  const { state } = useWorkspace();
  const pace = account.pace ?? { loadsLastHour: 0, loadsToday: 0 };
  const limits = state.settings.pacing;
  const waiting = !!pace.nextLoadAt && Date.parse(pace.nextLoadAt) > Date.now();
  const usable = account.status === 'ok' || account.status === 'unconfirmed';
  const activity = account.windowOpen
    ? 'Its window is open, so the queue leaves it to you'
    : waiting
      ? 'Waiting before the next page load'
      : account.working
        ? 'Pulling now'
        : !usable
          ? accountStatus(account.status).label
          : state.paused || state.automation.sitePaused
            ? 'Paused'
            : open
              ? 'Waiting for its turn'
              : 'Idle';
  return (
    <div className="pace-card" data-account={account.label}>
      <div className="row-between">
        <strong>{account.label}</strong>
        <span className="inline hint" role="status">
          {account.working && <LoaderCircle size={13} className="spin" aria-hidden="true" />}
          {activity}
        </span>
      </div>
      {waiting && pace.nextLoadAt && (
        <p className="pace-next">
          Next page load in <Countdown until={pace.nextLoadAt} />
        </p>
      )}
      <Meter label="Page loads this hour" value={pace.loadsLastHour} max={limits.maxPerHour} />
      <Meter label="Page loads today" value={pace.loadsToday} max={limits.maxPerDay} />
    </div>
  );
}

function ReassignDialog({ job, close }: { job: Job; close: () => void }) {
  const { state, notify } = useWorkspace();
  const others = state.accounts.filter((a) => a.id !== job.accountId);
  const [to, setTo] = useState((others.find((a) => a.status === 'ok') ?? others[0])?.id ?? '');
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState('');
  const from = state.accounts.find((a) => a.id === job.accountId)?.label ?? 'an account you removed';
  return (
    <Modal title="Re-assign this pull" close={close}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          const target = others.find((a) => a.id === to);
          if (!target) return;
          setWorking(true);
          setProblem('');
          window.codepull.job('reassign', job.id, target.id).then(
            () => {
              notify('Moved to ' + target.label + '. It is back in the queue.');
              close();
            },
            (err: unknown) => {
              setProblem(readable(err));
              setWorking(false);
            },
          );
        }}
      >
        <p className="hint">
          {sectionLabel(job.target)} of {job.target.codeId} belongs to {from}. CodePull never moves a
          pull to another account by itself. It moves only because you choose an account here, and the
          move is written to the activity log.
        </p>
        {others.length ? (
          <label className="field">
            Move it to
            <select value={to} onChange={(e) => setTo(e.target.value)}>
              {others.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label} · {accountStatus(a.status).label.toLowerCase()}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <Notice tone="warn">You have no other account. Add one on the Accounts page first.</Notice>
        )}
        {problem && <Notice tone="error">{problem}</Notice>}
        <div className="actions">
          <button type="button" className="button" onClick={close}>
            Leave it where it is
          </button>
          <button type="submit" className="button primary" disabled={!to || working}>
            <ArrowRightLeft size={14} />
            Re-assign
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function QueuePage() {
  const { state, busy, run, notify, navigate, openPull, openPlan } = useWorkspace();
  const [status, setStatus] = useState('');
  const [account, setAccount] = useState('');
  const [plan, setPlan] = useState('');
  const [cancel, setCancel] = useState<Job | null>(null);
  const [move, setMove] = useState<Job | null>(null);
  // Stopped pulls the user chose to capture by hand.
  const [byHand, setByHand] = useState<ReadonlySet<string>>(new Set());
  const automated = state.automation.mode === 'automated';
  const held = state.paused || state.automation.sitePaused;
  const accounts = new Map(state.accounts.map((a) => [a.id, a]));
  const match = filters.find(([id]) => id === status)?.[2];
  const jobs = state.jobs.filter(
    (j) => (!match || match(j)) && (!account || j.accountId === account) && (!plan || j.planId === plan),
  );
  const openByAccount = (id: string) =>
    state.jobs.filter((j) => j.accountId === id && isOpen(j.status)).length;
  const paced = automated
    ? state.accounts.filter((a) => a.working || a.pace?.nextLoadAt || openByAccount(a.id) > 0)
    : [];
  const projects = state.plans
    .filter((p) => p.mode === 'project' && p.status !== 'draft')
    .map((p) => ({ plan: p, jobs: state.jobs.filter((j) => j.planId === p.id) }))
    .filter((entry) => entry.jobs.length > 0);
  const stillOpen = (entry: { jobs: Job[] }) => entry.jobs.some((j) => isOpen(j.status));
  const bars = [...projects.filter(stillOpen), ...projects.filter((p) => !stillOpen(p)).slice(0, 3)];

  const sign = (a: Account) =>
    void run(a.windowOpen ? 'Checking sign-in…' : 'Opening sign-in window…', () =>
      window.codepull.account(a.windowOpen ? 'done' : 'open', a.id),
    );
  return (
    <>
      <PageTitle
        title="Pull queue"
        subtitle={
          automated
            ? 'CodePull pulls each section in your own UpCodes session, at a human pace, and stops as soon as the site asks for anything.'
            : 'You open each source page and highlight the section. CodePull checks and saves what you selected.'
        }
        action={
          <button
            className="button"
            disabled={!!busy}
            onClick={() => void run(held ? 'Resuming…' : 'Pausing…', () => window.codepull.pause(!held))}
          >
            {held ? <Play size={14} /> : <Pause size={14} />}
            {held ? 'Resume' : 'Pause all'}
          </button>
        }
      />
      <div className="stack">
        {!state.settings.acceptedTerms && (
          <Notice tone="warn">
            Nothing is pulled until you accept the source-access notice.{' '}
            <button className="plain-link" onClick={() => navigate('Settings')}>
              Review it in Settings <ArrowRight size={12} />
            </button>
          </Notice>
        )}
        {!automated && (
          <Notice live={false}>
            Assisted access is on, so CodePull opens no page by itself. For each pull below: open its
            source page, highlight the section in the account window, then capture your selection.
          </Notice>
        )}
        {paced.length > 0 && (
          <section aria-label="Pacing">
            <div className="section-heading">
              <h2>Pacing</h2>
              <button className="plain-link" onClick={() => navigate('Settings')}>
                Change pacing <ArrowRight size={12} />
              </button>
            </div>
            <div className="pace-grid">
              {paced.map((a) => (
                <PaceCard key={a.id} account={a} open={openByAccount(a.id)} />
              ))}
            </div>
          </section>
        )}
        {bars.length > 0 && (
          <section aria-label="Plan progress">
            <div className="section-heading">
              <h2>Plans</h2>
            </div>
            <div className="panel">
              {bars.map(({ plan: p, jobs: planJobs }) => {
                const done = progress(planJobs);
                return (
                  <div className="plan-progress" key={p.id} data-plan={p.title}>
                    <div className="row-between">
                      <button className="plain-title" onClick={() => openPlan(p)}>
                        {p.title}
                      </button>
                      <span className="hint" role="status">
                        {done.done} of {done.total} done
                        {done.stopped ? ` · ${done.stopped} need attention` : ''}
                      </span>
                    </div>
                    <ProgressBar {...done} label={'Progress of ' + p.title} />
                    {plan !== p.id && (
                      <button className="plain-link" onClick={() => setPlan(p.id)}>
                        Show only this plan
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}
        <div className="panel">
          <div className="panel-heading">
            <h2>
              Pulls <span className="count">{state.jobs.length}</span>
            </h2>
          </div>
          <div className="filter-bar">
            <select
              aria-label="Filter by state"
              value={status}
              onChange={(e) => setStatus(e.target.value)}
            >
              <option value="">Every state</option>
              {filters.map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter by account"
              value={account}
              onChange={(e) => setAccount(e.target.value)}
            >
              <option value="">Every account</option>
              {state.accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                </option>
              ))}
            </select>
            <select aria-label="Filter by plan" value={plan} onChange={(e) => setPlan(e.target.value)}>
              <option value="">Every plan and request</option>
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
              title={state.jobs.length ? 'Nothing matches these filters' : 'The queue is empty'}
            >
              {state.jobs.length ? (
                'Change the filters to see more.'
              ) : (
                <>
                  Start a request, or approve a project plan, and its pulls appear here.
                  <br />
                  <button className="button" onClick={() => navigate('New request')}>
                    New request <ArrowRight size={13} />
                  </button>
                </>
              )}
            </Empty>
          ) : (
            jobs.map((j) => {
              const label = jobStatus[j.status];
              const owner = accounts.get(j.accountId);
              const stopped = j.status === 'blocked' || j.status === 'failed';
              const waitingForUser = stopped || j.status === 'queued';
              const needsSignIn =
                !!owner && (owner.status === 'expired' || owner.status === 'needs_login');
              const hand =
                waitingForUser && j.target.scope !== 'custom' && (!automated || byHand.has(j.id));
              // An account whose sign-in the site did not confirm may or may not be able to pull.
              // When nothing else explains the wait, show what the last check said.
              const unsure =
                automated &&
                !held &&
                state.settings.acceptedTerms &&
                j.status === 'queued' &&
                !j.notBefore &&
                owner?.status === 'unconfirmed' &&
                !owner.working &&
                !!owner.sessionCheckReason
                  ? owner
                  : undefined;
              return (
                <div className="job-row" key={j.itemId} data-job={j.id} data-section={j.target.section}>
                  <div className="row-between">
                    <div className="inline">
                      <span className="section-number">{sectionLabel(j.target)}</span>
                      <h3 className="wrap">{j.target.codeId}</h3>
                      {j.origin === 'xref' && <Badge value="Cross-reference" tone="info" />}
                    </div>
                    <span className="inline" role="status">
                      {isRunning(j.status) && (
                        <LoaderCircle size={14} className="spin" aria-hidden="true" />
                      )}
                      {j.status === 'blocked' && j.blockedReason && (
                        <Badge value={blockReason[j.blockedReason]} tone="warn" />
                      )}
                      <Badge value={label.label} tone={label.tone} />
                    </span>
                  </div>
                  <div className="muted">
                    {j.target.edition} · {j.target.jurisdiction} · {scopeLabel[j.target.scope]}
                    {j.target.textBasis === 'model_via_unamended_page'
                      ? ' · ' + basisLabel[j.target.textBasis]
                      : ''}{' '}
                    · {owner?.label || 'Account removed'} ·{' '}
                    {j.fromCache
                      ? 'Served from your library'
                      : j.attempt
                        ? 'Attempt ' + j.attempt + (j.maxAttempts ? ' of ' + j.maxAttempts : '')
                        : 'Not started yet'}{' '}
                    · {dateTime(j.updatedAt)}
                  </div>
                  <p className="hint job-detail">
                    {!automated &&
                    j.status === 'queued' &&
                    (!j.detail || j.detail === 'Waiting in the queue.')
                      ? 'Waiting for you to capture it by hand.'
                      : j.detail || (j.status === 'queued' ? 'Waiting in the queue.' : '')}
                  </p>
                  {j.reason && j.reason !== 'Requested section' && (
                    <p className="hint">Why: {plainReason(j.reason)}</p>
                  )}
                  {j.note && <p className="job-note">Note: {j.note}</p>}
                  {j.notBefore && <p className="hint">Will try again at {clockTime(j.notBefore)}.</p>}
                  {waitingForUser && owner && needsSignIn && (
                    <p className="hint">
                      {owner.label} is not signed in, so this pull waits. CodePull does not use another
                      account in its place.
                    </p>
                  )}
                  {unsure && (
                    <p className="hint">
                      {unsure.label}: {unsure.sessionCheckReason} If this pull does not start, sign in in
                      the account window.
                    </p>
                  )}
                  {waitingForUser && owner?.status === 'blocked' && (
                    <p className="hint">
                      {owner.label} is stopped. Deal with what the site asked for, then resume the
                      account.
                    </p>
                  )}
                  {j.pull && <PullReviewDetails key={j.pull.id} pull={j.pull} />}
                  {hand && (
                    <ol className="steps" aria-label="Capture by hand">
                      <li>
                        <span>Open the page that holds this section in the account window.</span>
                        <button
                          className="button"
                          disabled={!!busy}
                          onClick={() =>
                            void run('Opening the source page…', () => window.codepull.job('open', j.id))
                          }
                        >
                          <ExternalLink size={14} />
                          Open source page
                        </button>
                      </li>
                      <li>
                        <span>
                          In that window, highlight the whole section: from its number and heading to the
                          end of its last line. Or highlight nothing, and leave the page that prints the
                          section open.
                        </span>
                      </li>
                      <li>
                        <span>
                          Capture it. CodePull reads what you highlighted, or finds the section on the
                          open page. It gets the same checks as an automatic pull.
                        </span>
                        <button
                          className="button primary"
                          disabled={!!busy}
                          onClick={() =>
                            void run('Checking your selection…', async () => {
                              await window.codepull.job('capture', j.id);
                              notify('Captured and saved to the library.');
                            })
                          }
                        >
                          <FileScan size={14} />
                          Capture selection
                        </button>
                      </li>
                    </ol>
                  )}
                  <div className="actions">
                    {waitingForUser && owner && needsSignIn && (
                      <button className="button primary" disabled={!!busy} onClick={() => sign(owner)}>
                        <LogIn size={14} />
                        {owner.windowOpen ? 'I have signed in' : 'Sign in'}
                      </button>
                    )}
                    {unsure && (
                      <button className="button" disabled={!!busy} onClick={() => sign(unsure)}>
                        <LogIn size={14} />
                        {unsure.windowOpen ? 'I have signed in' : 'Open account window'}
                      </button>
                    )}
                    {waitingForUser && owner?.status === 'blocked' && (
                      <button
                        className="button"
                        disabled={!!busy}
                        onClick={() =>
                          void run('Resuming account…', () =>
                            window.codepull.account('resume', owner.id),
                          )
                        }
                      >
                        <Play size={14} />
                        Resume account
                      </button>
                    )}
                    {stopped && (
                      <>
                        <button
                          className="button"
                          disabled={!!busy}
                          onClick={() =>
                            void run('Putting it back in the queue…', () =>
                              window.codepull.job('retry', j.id),
                            )
                          }
                        >
                          <RotateCw size={14} />
                          Retry
                        </button>
                        <button className="button" disabled={!!busy} onClick={() => setMove(j)}>
                          <ArrowRightLeft size={14} />
                          Re-assign to…
                        </button>
                        {automated && j.target.scope !== 'custom' && (
                          <button
                            className="button"
                            aria-expanded={byHand.has(j.id)}
                            onClick={() => {
                              const next = new Set(byHand);
                              if (!next.delete(j.id)) next.add(j.id);
                              setByHand(next);
                            }}
                          >
                            <Hand size={14} />
                            Capture by hand
                          </button>
                        )}
                      </>
                    )}
                    {j.status === 'complete' && j.pull && (
                      <button className="button" onClick={() => void openPull(j.pull!.id)}>
                        <Eye size={14} />
                        Open pull
                      </button>
                    )}
                    {isOpen(j.status) && (
                      <button className="plain-link" onClick={() => setCancel(j)}>
                        <X size={13} />
                        Cancel
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
      {cancel && (
        <Confirm
          title="Cancel this pull?"
          label="Cancel pull"
          keep="Keep it"
          close={() => setCancel(null)}
          action={async () => {
            await window.codepull.job('cancel', cancel.id);
            notify('Pull cancelled.');
          }}
        >
          {sectionLabel(cancel.target)} of {cancel.target.codeId} will not be pulled.
          {isRunning(cancel.status) ? ' The pull in progress stops and nothing is saved.' : ''}
        </Confirm>
      )}
      {move && <ReassignDialog job={move} close={() => setMove(null)} />}
    </>
  );
}
