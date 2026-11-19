import {
  ArrowRight,
  Check,
  Eraser,
  ExternalLink,
  FileJson,
  KeyRound,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Star,
  Trash2,
  UsersRound,
} from 'lucide-react';
import { useState } from 'react';
import type { Account } from '../shared/bridge';
import { Badge, Confirm, Countdown, dateTime, Empty, Modal, Notice, PageTitle } from './components';
import { useWorkspace } from './context';
import { accountStatus, isOpen, plural } from './format';

export function AccountsPage() {
  const { state, busy, run, notify, error, navigate } = useWorkspace();
  const [editor, setEditor] = useState<Account | 'new' | null>(null);
  const [name, setName] = useState('');
  const [remove, setRemove] = useState<Account | null>(null);
  const [clear, setClear] = useState<Account | null>(null);
  const [keyFor, setKeyFor] = useState<Account | null>(null);
  const [forget, setForget] = useState<Account | null>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  function askPassword(account: Account) {
    setKeyFor(account);
    setUsername('');
    setPassword('');
  }
  const limits = state.settings.pacing;
  function edit(account: Account | 'new') {
    setEditor(account);
    setName(account === 'new' ? '' : account.label);
  }
  const perform = (label: string, work: () => Promise<void>) => void run(label, work);
  return (
    <>
      <PageTitle
        title="Accounts"
        subtitle="Your own UpCodes accounts. Each one has a separate browser session on this computer."
        action={
          <button className="button primary" disabled={!!busy} onClick={() => edit('new')}>
            <Plus size={15} />
            Add account
          </button>
        }
      />
      <div className="stack">
        {!state.settings.acceptedTerms && (
          <Notice tone="warn">
            Accept the source-access notice before you open an account window.{' '}
            <button className="plain-link" onClick={() => navigate('Settings')}>
              Review it in Settings
              <ArrowRight size={12} />
            </button>
          </Notice>
        )}
        <Notice live={false}>
          You sign in once in the account window. Save the account&rsquo;s password here as well, and
          CodePull signs it in again by itself when the site signs it out, so pulls keep running while
          you are away. CodePull never buys, starts a trial or signs up for anything, and never moves a
          pull from one account to another by itself.
        </Notice>
        <div className="panel">
          <div className="panel-heading">
            <h2>
              UpCodes <span className="count">{state.accounts.length}</span>
            </h2>
          </div>
          {!state.accounts.length ? (
            <Empty icon={UsersRound} title="No account yet">
              Add an account, then sign in to UpCodes in its own window.
            </Empty>
          ) : (
            state.accounts.map((a) => {
              const status = accountStatus(a.status);
              const pace = a.pace ?? { loadsLastHour: 0, loadsToday: 0 };
              const open = state.jobs.filter((j) => j.accountId === a.id && isOpen(j.status)).length;
              const stopped = a.status === 'expired' || a.status === 'blocked';
              return (
                <div key={a.id} className="job-row" data-account={a.label}>
                  <div className="row-between">
                    <div className="inline">
                      <h3>{a.label}</h3>
                      {a.isDefault && <Badge value="Default" tone="plain" />}
                      {a.windowOpen && <Badge value="Window open" tone="info" />}
                      {a.working && <Badge value="Pulling now" tone="info" />}
                    </div>
                    <span role="status">
                      <Badge value={status.label} tone={status.tone} />
                    </span>
                  </div>
                  <div className="muted">
                    {a.checkedAt ? 'Last checked ' + dateTime(a.checkedAt) : 'Not checked yet'} ·{' '}
                    {open ? plural(open, 'pull') + ' waiting or running' : 'No pulls waiting'}
                  </div>
                  <div className="muted">
                    Page loads: {pace.loadsLastHour} of {limits.maxPerHour} this hour · {pace.loadsToday}{' '}
                    of {limits.maxPerDay} today
                    {pace.nextLoadAt && Date.parse(pace.nextLoadAt) > Date.now() && (
                      <>
                        {' '}
                        · next page load in <Countdown until={pace.nextLoadAt} />
                      </>
                    )}
                  </div>
                  {a.sessionCheckReason && (
                    <p className="hint" role="status">
                      {a.sessionCheckReason}
                    </p>
                  )}
                  {a.status === 'blocked' && (
                    <p className="hint">
                      The site stopped this account: a human check, a request to slow down, or a page
                      your subscription does not cover. Deal with it yourself in the account window, then
                      resume.
                    </p>
                  )}
                  {a.windowOpen && (
                    <p className="hint">
                      The account window is open, so the queue leaves this account alone. Choose Done in
                      that window, or here, when you have finished.
                    </p>
                  )}
                  <p className="hint" data-password={a.hasSavedPassword ? 'saved' : 'none'}>
                    {a.hasSavedPassword
                      ? 'Password saved. CodePull signs this account in again when the site signs it out.' +
                        (a.autoSignedInAt ? ' Last did so ' + dateTime(a.autoSignedInAt) + '.' : '')
                      : 'No password saved. When the site signs this account out, its pulls wait for you.'}
                  </p>
                  <div className="actions">
                    {a.windowOpen ? (
                      <button
                        disabled={!!busy}
                        className="button primary"
                        onClick={() =>
                          perform('Checking sign-in…', () => window.codepull.account('done', a.id))
                        }
                      >
                        <Check size={14} />
                        Done, check sign-in
                      </button>
                    ) : (
                      <button
                        disabled={!!busy}
                        className={'button' + (a.status === 'ok' ? '' : ' primary')}
                        onClick={() =>
                          perform('Opening sign-in window…', () => window.codepull.account('open', a.id))
                        }
                      >
                        <ExternalLink size={14} />
                        Open sign-in window
                      </button>
                    )}
                    <button
                      disabled={!!busy}
                      className="button"
                      onClick={() =>
                        perform('Checking sign-in…', () => window.codepull.account('check', a.id))
                      }
                    >
                      <RefreshCw size={14} />
                      Check now
                    </button>
                    {stopped && (
                      <button
                        disabled={!!busy}
                        className="button"
                        onClick={() =>
                          perform('Resuming account…', async () => {
                            await window.codepull.account('resume', a.id);
                            notify(a.label + ' resumed.');
                          })
                        }
                      >
                        <Play size={14} />
                        Resume
                      </button>
                    )}
                    {!a.isDefault && (
                      <button
                        disabled={!!busy}
                        className="button"
                        onClick={() =>
                          perform('Setting default…', () => window.codepull.account('default', a.id))
                        }
                      >
                        <Star size={14} />
                        Make default
                      </button>
                    )}
                    <button disabled={!!busy} className="button" onClick={() => askPassword(a)}>
                      <KeyRound size={14} />
                      {a.hasSavedPassword ? 'Change password…' : 'Save password…'}
                    </button>
                    {a.hasSavedPassword && (
                      <button disabled={!!busy} className="button" onClick={() => setForget(a)}>
                        Forget password
                      </button>
                    )}
                    <button disabled={!!busy} className="button" onClick={() => edit(a)}>
                      <Pencil size={14} />
                      Rename
                    </button>
                    <button
                      disabled={!!busy}
                      className="button"
                      title="Structure only, no text"
                      onClick={() =>
                        perform('Saving page outline…', async () => {
                          if (await window.codepull.diagnostics('outline', a.id))
                            notify('Page outline saved. It holds structure only, no text.');
                        })
                      }
                    >
                      <FileJson size={14} />
                      Save page outline
                    </button>
                    <button disabled={!!busy} className="button" onClick={() => setClear(a)}>
                      <Eraser size={14} />
                      Clear browser data
                    </button>
                    <button disabled={!!busy} className="button danger" onClick={() => setRemove(a)}>
                      <Trash2 size={14} />
                      Remove
                    </button>
                  </div>
                </div>
              );
            })
          )}
          {state.accounts.length > 0 && (
            <div className="form-footer">
              <span className="hint">
                Save page outline describes the page open in an account window: structure only, no text.
                It helps when CodePull could not read a page.
              </span>
            </div>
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
                    ? 'Account added. Open its sign-in window to sign in.'
                    : 'Account renamed.',
                );
              });
            }}
          >
            <label className="field">
              Name for this account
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
              <p className="hint">
                The name is only a label here. You sign in on the UpCodes page itself. You can also save
                the password afterwards, so CodePull can sign in again by itself.
              </p>
            )}
            {error && <Notice tone="error">{error}</Notice>}
            <div className="actions">
              <button type="button" className="button" onClick={() => setEditor(null)}>
                Cancel
              </button>
              <button type="submit" className="button primary" disabled={!name.trim() || !!busy}>
                <Check size={14} />
                {editor === 'new' ? 'Add account' : 'Save name'}
              </button>
            </div>
          </form>
        </Modal>
      )}
      {keyFor && (
        <Modal title={'Save the password for ' + keyFor.label} close={() => setKeyFor(null)}>
          <form
            className="stack"
            autoComplete="off"
            onSubmit={(e) => {
              e.preventDefault();
              const account = keyFor;
              void run('Saving password…', async () => {
                await window.codepull.sitePassword(account.id, { username, password });
                setPassword('');
                setKeyFor(null);
                notify('Password saved for ' + account.label + '.');
              });
            }}
          >
            <label className="field">
              Email or user name for UpCodes
              <input
                name="siteUsername"
                autoComplete="off"
                spellCheck={false}
                maxLength={320}
                autoFocus
                value={username}
                onChange={(e) => setUsername(e.target.value)}
              />
            </label>
            <label className="field">
              Password
              <input
                name="sitePassword"
                type="password"
                autoComplete="new-password"
                maxLength={512}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
            <p className="hint">
              CodePull keeps it encrypted by your operating system on this computer and types it only
              into UpCodes&rsquo; own sign-in form, when UpCodes signs this account out. It never shows
              it again, and never sends it to Claude. If UpCodes asks for a verification code, a human
              check, or a Google, Microsoft or Apple sign-in, CodePull stops and waits for you.
            </p>
            {error && <Notice tone="error">{error}</Notice>}
            <div className="actions">
              <button type="button" className="button" onClick={() => setKeyFor(null)}>
                Cancel
              </button>
              <button
                type="submit"
                className="button primary"
                disabled={!username.trim() || !password || !!busy}
              >
                <Check size={14} />
                Save password
              </button>
            </div>
          </form>
        </Modal>
      )}
      {forget && (
        <Confirm
          title="Forget the saved password?"
          label="Forget password"
          keep="Keep it"
          close={() => setForget(null)}
          action={async () => {
            await window.codepull.sitePassword(forget.id, null);
            notify('Password removed for ' + forget.label + '.');
          }}
        >
          CodePull deletes the saved password for {forget.label}. The account stays signed in for now.
          When the site signs it out, its pulls wait until you sign in by hand.
        </Confirm>
      )}
      {clear && (
        <Confirm
          title="Clear browser data?"
          label="Clear browser data"
          keep="Keep it"
          close={() => setClear(null)}
          action={async () => {
            await window.codepull.account('clear', clear.id);
            notify('Browser data cleared. Sign in to ' + clear.label + ' again.');
          }}
        >
          This signs {clear.label} out and deletes its cookies and saved site data on this computer. Its
          pulls stay in the library, and its waiting pulls wait until you sign in again.
        </Confirm>
      )}
      {remove && (
        <Confirm
          title="Remove account?"
          label="Remove account"
          keep="Keep account"
          close={() => setRemove(null)}
          action={async () => {
            await window.codepull.account('remove', remove.id);
            notify('Account removed.');
          }}
        >
          Remove {remove.label} and its browser session from this computer. Sections already pulled with
          it stay in the library. Cancel its waiting pulls first.
        </Confirm>
      )}
    </>
  );
}
