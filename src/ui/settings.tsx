import {
  Database,
  KeyRound,
  LockKeyhole,
  RefreshCw,
  Save,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Settings } from '../shared/bridge';
import { Badge, Busy, Modal, Notice, PageTitle } from './components';
import { useWorkspace } from './context';

export function SettingsPage() {
  const { state, busy, error, run, notify } = useWorkspace();
  const [key, setKey] = useState('');
  const [remove, setRemove] = useState(false);
  const [settings, setSettings] = useState<Settings>(state.settings);
  useEffect(() => {
    setSettings((current) => ({
      ...current,
      model: state.settings.model,
      plannerModel: state.settings.plannerModel,
    }));
  }, [state.settings.model, state.settings.plannerModel]);
  const patch = (values: Partial<Settings>) => setSettings((s) => ({ ...s, ...values }));
  const modelPicker = (role: 'model' | 'plannerModel', label: string) => (
    <label className="field">
      {label}
      <select
        disabled={!state.models.length}
        value={settings[role]}
        onChange={(e) => patch({ [role]: e.target.value })}
      >
        {state.models.length === 0 && <option value="">No available 5.5 models</option>}
        {state.models.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <>
      <PageTitle
        title="Settings"
        subtitle="Configure Claude, library reuse and access to your sources."
      />
      <div className="settings-stack stack">
        <section className="panel">
          <div className="panel-heading">
            <div className="inline">
              <KeyRound size={17} />
              <h2>Claude API</h2>
            </div>
            <Badge value={state.hasKey ? 'Key saved' : 'Key needed'} />
          </div>
          <form
            className="panel-body stack"
            onSubmit={(e) => {
              e.preventDefault();
              const value = key.trim();
              setKey('');
              void run('Checking API key…', async () => {
                await window.codepull.key('set', value);
                notify('Claude API key saved.');
              });
            }}
          >
            <label className="field">
              {state.hasKey ? 'Replace API key' : 'Anthropic API key'}
              <input
                type="password"
                autoComplete="off"
                spellCheck={false}
                maxLength={512}
                value={key}
                required
                onChange={(e) => setKey(e.target.value)}
                placeholder="sk-ant-…"
              />
            </label>
            <p className="hint inline">
              <LockKeyhole size={13} />
              {state.keyStorage}
            </p>
            <div className="actions">
              <button type="submit" className="button primary" disabled={!!busy || !key.trim()}>
                {busy === 'Checking API key…' ? (
                  <Busy label={busy} />
                ) : (
                  <>
                    <KeyRound size={14} />
                    {state.hasKey ? 'Replace key' : 'Save key'}
                  </>
                )}
              </button>
              {state.hasKey && (
                <>
                  <button
                    type="button"
                    className="button"
                    disabled={!!busy}
                    onClick={() =>
                      void run('Loading models…', async () => {
                        await window.codepull.key('models');
                        notify('Available Claude models refreshed.');
                      })
                    }
                  >
                    <RefreshCw size={14} />
                    Refresh models
                  </button>
                  <button
                    type="button"
                    className="button danger"
                    disabled={!!busy}
                    onClick={() => setRemove(true)}
                  >
                    <Trash2 size={14} />
                    Remove key
                  </button>
                </>
              )}
            </div>
          </form>
        </section>
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void run('Saving settings…', async () => {
              await window.codepull.settings(settings);
              notify('Workspace settings saved.');
            });
          }}
        >
          <section className="panel">
            <div className="panel-heading">
              <div className="inline">
                <SlidersHorizontal size={17} />
                <h2>Planning</h2>
              </div>
            </div>
            <div className="panel-body stack">
              <div className="grid-two">
                {modelPicker('model', 'Quick request model')}
                {modelPicker('plannerModel', 'Project planning model')}
              </div>
              <p className="hint">
                Usage this month · {state.usage.input.toLocaleString()} input tokens ·{' '}
                {state.usage.output.toLocaleString()} output tokens
              </p>
            </div>
          </section>
          <section className="panel">
            <div className="panel-heading">
              <div className="inline">
                <Database size={17} />
                <h2>Library</h2>
              </div>
            </div>
            <div className="panel-body stack">
              <label className="field">
                Staleness threshold in days
                <input
                  required
                  type="number"
                  min={0}
                  max={3650}
                  value={settings.stalenessDays}
                  onChange={(e) => patch({ stalenessDays: Number(e.target.value) })}
                />
                <small>Use 0 to keep pulls current indefinitely.</small>
              </label>
              <label className="checkline">
                <input
                  type="checkbox"
                  checked={settings.autoRefreshStale}
                  onChange={(e) => patch({ autoRefreshStale: e.target.checked })}
                />
                Request a fresh capture when a matching pull is stale
              </label>
            </div>
          </section>
          <section className="panel">
            <div className="panel-heading">
              <div className="inline">
                <ShieldCheck size={17} />
                <h2>Source access</h2>
              </div>
              <Badge value="Assisted capture" />
            </div>
            <div className="panel-body stack-small">
              <p className="hint">
                Use your own authorized subscription and observe the source's terms. You navigate UpCodes
                and select the material in an isolated account window. CodePull reads your selection and
                saves exports locally. Claude receives the request and project notes you submit for
                planning.
              </p>
              <label className="checkline">
                <input
                  type="checkbox"
                  checked={settings.acceptedTerms}
                  onChange={(e) => patch({ acceptedTerms: e.target.checked })}
                />
                I have permission to access and export the material I select.
              </label>
            </div>
          </section>
          <div className="row-between">
            <p className="hint">CodePull {state.version}</p>
            <button className="button primary" type="submit" disabled={!!busy}>
              <Save size={14} />
              Save settings
            </button>
          </div>
        </form>
      </div>
      {remove && (
        <Modal title="Remove Claude API key?" close={() => setRemove(false)}>
          <div className="stack">
            <p className="hint">
              Claude planning will require a new key. Your saved pulls remain available in the library.
            </p>
            {error && <Notice error>{error}</Notice>}
            <div className="actions">
              <button className="button" onClick={() => setRemove(false)}>
                Keep key
              </button>
              <button
                className="button danger"
                disabled={!!busy}
                onClick={() =>
                  void run('Removing key…', async () => {
                    await window.codepull.key('remove');
                    setRemove(false);
                    notify('API key removed.');
                  })
                }
              >
                Remove key
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
