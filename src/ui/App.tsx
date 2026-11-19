import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, RefreshCw, X } from 'lucide-react';
import type { DraftRequest, Plan, PullDetail, State } from '../shared/bridge';
import { Busy, Notice, Toast, Workspace, type Page } from './components';
import { AppContext } from './context';
import { RequestPage } from './request';
import { PlanReview, PlansPage } from './plans';
import { AccountsPage, QueuePage } from './workflow';
import { LibraryPage, Viewer } from './library';
import { SettingsPage } from './settings';

function readableError(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).replace(
    /^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/,
    '',
  );
}
export function App() {
  const [state, setState] = useState<State | null>(null);
  const [page, setPage] = useState<Page>('New request');
  const [plan, setPlan] = useState<Plan | null>(null);
  const [pull, setPull] = useState<PullDetail | null>(null);
  const [busy, setBusy] = useState('');
  const [draftId, setDraftId] = useState('');
  const inFlight = useRef(false);
  const [error, setError] = useState('');
  const [toast, notify] = useState('');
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
      void refresh().catch((e) => setError(readableError(e)));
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
  const draft = useCallback(async (request: DraftRequest) => {
    const id = crypto.randomUUID();
    setDraftId(id);
    try {
      return await window.codepull.draft(request, id);
    } finally {
      setDraftId('');
    }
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
        const message = readableError(e);
        if (message === 'Planning stopped.') notify(message);
        else setError(message);
      } finally {
        try {
          await refresh();
        } catch (e) {
          setError(readableError(e));
        }
        inFlight.current = false;
        setBusy('');
      }
    },
    [refresh],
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
        setError(readableError(e));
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
            <Notice error>{error}</Notice>
            {!!window.codepull && (
              <button
                className="button"
                onClick={() => {
                  setError('');
                  void refresh().catch((e) => setError(readableError(e)));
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
  const defaultAccount =
    state.accounts.find((a) => a.isDefault && a.status === 'ok') ||
    state.accounts.find((a) => a.status === 'ok');
  const requiresLogin = state.accounts.find(
    (a) => a.status === 'expired' || a.status === 'session_expired',
  );
  return (
    <AppContext.Provider
      value={{ state, busy, error, run, draft, notify, navigate, openPlan, openPull, openSample }}
    >
      <Workspace
        page={page}
        navigate={navigate}
        queued={
          state.jobs.filter((j) => ['queued', 'extracting', 'checking', 'blocked'].includes(j.status))
            .length
        }
        account={defaultAccount?.label}
        tokens={state.usage.input + state.usage.output}
      >
        {error && (
          <div className="global-message">
            <Notice error>{error}</Notice>
            <button className="icon-button" aria-label="Dismiss error" onClick={() => setError('')}>
              <X size={14} />
            </button>
          </div>
        )}
        {requiresLogin && page !== 'Accounts' && (
          <div className="banner">
            <Notice>
              Sign in again to continue using {requiresLogin.label}.{' '}
              <button className="plain-link" onClick={() => navigate('Accounts')}>
                Open accounts <ArrowRight size={12} />
              </button>
            </Notice>
          </div>
        )}
        <div hidden={page !== 'New request'}>
          <RequestPage />
        </div>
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
      </Workspace>
      {busy && (
        <div className="working-indicator">
          <Busy label={busy} />
          {draftId && (
            <button
              className="button"
              onClick={() =>
                void window.codepull.stopDraft(draftId).catch((e) => setError(readableError(e)))
              }
            >
              Stop planning
            </button>
          )}
        </div>
      )}
      {!!toast && <Toast message={toast} dismiss={dismiss} />}
    </AppContext.Provider>
  );
}
