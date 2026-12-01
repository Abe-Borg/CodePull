import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, LogIn, Play, RefreshCw, X } from 'lucide-react';
import type { Plan, PullDetail, RunRequest, State } from '../shared/bridge';
import { Busy, Notice, ScreenGuard, Toast, Workspace, type Page } from './components';
import { AppContext } from './context';
import { claudeWorking } from '../shared/claude-cost';
import { accountStatus, isUserRun, openJobs, plural, readable } from './format';
import { RequestPage } from './request';
import { PlanReview, PlansPage } from './plans';
import { QueuePage } from './queue';
import { AccountsPage } from './accounts';
import { LibraryPage, Viewer } from './library';
import { SettingsPage } from './settings';

export function App() {
  const [state, setState] = useState<State | null>(null);
  const [page, setPage] = useState<Page>('New request');
  const [plan, setPlan] = useState<Plan | null>(null);
  const [pull, setPull] = useState<PullDetail | null>(null);
  const [busy, setBusy] = useState('');
  const inFlight = useRef(false);
  const [error, setError] = useState('');
  const [toast, notify] = useState('');
  const [shownRun, showRun] = useState('');
  const sequence = useRef(0);
  const refresh = useCallback(async () => {
    const revision = ++sequence.current;
    const s = await window.codepull.state();
    if (revision === sequence.current) setState(s);
  }, []);
  useEffect(() => {
    if (!window.codepull) {
      setError('Open CodePull in its desktop window to connect to the local workspace.');
      return;
    }
    const update = () => {
      void refresh().catch((e) => setError(readable(e)));
    };
    update();
    const unsubscribe = window.codepull.subscribe(update);
    const timer = setInterval(update, 10000);
    return () => {
      unsubscribe();
      clearInterval(timer);
    };
  }, [refresh]);
  const navigate = useCallback((next: Page) => {
    setPage(next);
    setPlan(null);
    setPull(null);
    setError('');
    window.scrollTo(0, 0);
  }, []);
  const openPlan = useCallback((next: Plan) => {
    setPage('Project plans');
    setPlan(next);
    setPull(null);
    setError('');
    window.scrollTo(0, 0);
  }, []);
  const run = useCallback(
    async (label: string, work: () => Promise<void>) => {
      if (inFlight.current) return;
      inFlight.current = true;
      setBusy(label);
      setError('');
      try {
        await work();
      } catch (e) {
        setError(readable(e));
      } finally {
        try {
          await refresh();
        } catch (e) {
          setError(readable(e));
        }
        inFlight.current = false;
        setBusy('');
      }
    },
    [refresh],
  );
  // Pausing and resuming go straight to the workspace. They are not queued behind `run`, so a long
  // export or capture never keeps the user from stopping the queue.
  const [pausing, setPausing] = useState(false);
  const pauseInFlight = useRef(false);
  const setPaused = useCallback(
    (paused: boolean) => {
      if (pauseInFlight.current) return;
      pauseInFlight.current = true;
      setPausing(true);
      window.codepull
        .pause(paused)
        .then(() => refresh())
        .catch((e: unknown) => setError(readable(e)))
        .finally(() => {
          pauseInFlight.current = false;
          setPausing(false);
        });
    },
    [refresh],
  );
  const startRun = useCallback(
    async (input: RunRequest) => {
      let id = '';
      await run('Starting…', async () => {
        id = await window.codepull.startRun(input);
      });
      // By now the refreshed state holds the run, so its panel appears without a gap.
      if (id) showRun(id);
      return id;
    },
    [run],
  );
  const displayPull = useCallback(async (id: string) => {
    const detail = await window.codepull.pull(id);
    setPage('Library');
    setPlan(null);
    setPull(detail);
    setError('');
    window.scrollTo(0, 0);
  }, []);
  const openPull = useCallback(
    async (id: string) => {
      try {
        await displayPull(id);
      } catch (e) {
        setError(readable(e));
      }
    },
    [displayPull],
  );
  const openSample = useCallback(
    () =>
      run('Preparing sample…', async () => {
        const id = await window.codepull.importSample();
        if (id) await displayPull(id);
      }),
    [run, displayPull],
  );
  const dismiss = useCallback(() => notify(''), []);
  if (!state)
    return (
      <div className="startup">
        <h1>CodePull</h1>
        {error ? (
          <>
            <Notice tone="error">{error}</Notice>
            {!!window.codepull && (
              <button
                className="button"
                onClick={() => {
                  setError('');
                  void refresh().catch((e) => setError(readable(e)));
                }}
              >
                <RefreshCw size={14} />
                Retry
              </button>
            )}
          </>
        ) : (
          <Busy label="Opening your workspace…" />
        )}
      </div>
    );
  const mainAccount = state.accounts.find((a) => a.isDefault) ?? state.accounts[0];
  // Pulls are counted once each: the job list repeats a pull for every plan that waits on it.
  const open = openJobs(state.jobs);
  // An account that cannot pull is only worth a banner while work is waiting for it.
  const needSignIn = state.accounts
    .filter((a) => a.status === 'expired' || a.status === 'needs_login')
    .map((account) => ({
      account,
      waiting: open.filter(
        (j) => j.accountId === account.id && (j.status === 'queued' || j.status === 'blocked'),
      ).length,
    }))
    .filter((entry) => entry.waiting > 0);
  const resume = () => setPaused(false);
  return (
    <AppContext.Provider
      value={{
        state,
        busy,
        error,
        run,
        pausing,
        setPaused,
        notify,
        navigate,
        openPlan,
        openPull,
        openSample,
        shownRun,
        showRun,
        startRun,
      }}
    >
      <Workspace
        page={page}
        navigate={navigate}
        queued={open.length}
        waiting={state.runs.filter((r) => isUserRun(r) && r.status === 'awaiting_user').length}
        account={
          mainAccount && {
            label: mainAccount.label,
            ready: mainAccount.status === 'ok' || mainAccount.status === 'unconfirmed',
            remark:
              mainAccount.status === 'ok' ? '' : accountStatus(mainAccount.status).label.toLowerCase(),
          }
        }
        usage={{
          tokens: state.usage.input + state.usage.output,
          cost: state.usage.estCostUsd,
          working: state.runs.some((r) => r.status === 'running') || state.jobs.some(claudeWorking),
          stopped: state.claude.spend.reached,
        }}
      >
        {error && (
          <div className="global-message">
            <Notice tone="error">{error}</Notice>
            <button className="icon-button" aria-label="Dismiss error" onClick={() => setError('')}>
              <X size={14} />
            </button>
          </div>
        )}
        {state.automation.sitePaused && (
          <div className="banner banner-site">
            <Notice tone="warn">
              <div className="banner-row">
                <span>
                  <strong>Pulling is paused for every account.</strong> UpCodes asked for a human check
                  or asked CodePull to slow down. If a check is showing, complete it yourself in the
                  account window. Give it some time, then resume.
                </span>
                <button className="button" disabled={pausing} onClick={resume}>
                  <Play size={14} />
                  Resume
                </button>
              </div>
            </Notice>
          </div>
        )}
        {state.paused && (
          <div className="banner banner-paused">
            <Notice>
              <div className="banner-row">
                <span>
                  <strong>The pull queue is paused.</strong> No page is opened and nothing is pulled
                  until you resume.
                </span>
                <button className="button" disabled={pausing} onClick={resume}>
                  <Play size={14} />
                  Resume queue
                </button>
              </div>
            </Notice>
          </div>
        )}
        {needSignIn.map(({ account, waiting }) => (
          <div className="banner banner-signin" key={account.id}>
            <Notice tone="warn">
              <div className="banner-row">
                <span>
                  <strong>Sign in to {account.label} to continue.</strong> {plural(waiting, 'pull')}{' '}
                  {waiting === 1 ? 'is' : 'are'} waiting for this account. CodePull never moves them to
                  another account by itself.
                </span>
                <span className="actions">
                  {account.windowOpen ? (
                    <button
                      className="button"
                      disabled={!!busy}
                      onClick={() =>
                        void run('Checking sign-in…', () => window.codepull.account('done', account.id))
                      }
                    >
                      I have signed in
                    </button>
                  ) : (
                    <button
                      className="button"
                      disabled={!!busy}
                      onClick={() =>
                        void run('Opening sign-in window…', () =>
                          window.codepull.account('open', account.id),
                        )
                      }
                    >
                      <LogIn size={14} />
                      Sign in
                    </button>
                  )}
                  {page !== 'Accounts' && (
                    <button className="plain-link" onClick={() => navigate('Accounts')}>
                      Open accounts <ArrowRight size={12} />
                    </button>
                  )}
                </span>
              </div>
            </Notice>
          </div>
        ))}
        {/* Each screen is guarded by itself, so one that cannot be drawn leaves the others working. */}
        <div hidden={page !== 'New request'}>
          <ScreenGuard name="New request">
            <RequestPage />
          </ScreenGuard>
        </div>
        <ScreenGuard name={page} key={page + ':' + (plan?.id ?? pull?.id ?? '')}>
          {page === 'Project plans' &&
            (plan ? (
              <PlanReview key={plan.id} initial={plan} back={() => navigate('Project plans')} />
            ) : (
              <PlansPage />
            ))}
          {page === 'Pull queue' && <QueuePage />}
          {page === 'Library' &&
            (pull ? (
              <Viewer key={pull.id} pull={pull} back={() => navigate('Library')} />
            ) : (
              <LibraryPage />
            ))}
          {page === 'Accounts' && <AccountsPage />}
          {page === 'Settings' && <SettingsPage />}
        </ScreenGuard>
      </Workspace>
      {busy && (
        <div className="working-indicator">
          <Busy label={busy} />
        </div>
      )}
      {!!toast && <Toast message={toast} dismiss={dismiss} />}
    </AppContext.Provider>
  );
}
