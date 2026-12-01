import {
  ChevronDown,
  ChevronRight,
  Database,
  Download,
  Gauge,
  Info,
  KeyRound,
  LockKeyhole,
  RefreshCw,
  Save,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  Wrench,
} from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { Budgets, Pacing, Settings, TextSharing, UpdateCheck } from '../shared/bridge';
import { Badge, Busy, Confirm, Modal, Notice, PageTitle } from './components';
import { useWorkspace } from './context';
import { advancedShown, setAdvancedShown } from './advanced';
import { calendarDate, dateTime, money } from './format';
import {
  budgetLimits,
  fasterThanDefault,
  libraryLimits,
  pacingLimits,
  spendLimit,
  type Limit,
} from './limits';

/** The page's working copy. Numbers stay as typed until Save, so a half-typed value is not lost. */
interface Form {
  model: string;
  plannerModel: string;
  textSharing: TextSharing;
  visualFallback: boolean;
  showBrowser: boolean;
  includeAdoptionTable: boolean;
  autoRefreshStale: boolean;
  stalenessDays: string;
  keepVersions: string;
  spendLimitUsd: string;
  pacing: Record<keyof Pacing, string>;
  budgets: Record<keyof Budgets, string>;
}
const typed = <K extends string>(values: Record<K, number>) =>
  Object.fromEntries(Object.entries<number>(values).map(([k, v]) => [k, String(v)])) as Record<
    K,
    string
  >;
const toForm = (s: Settings): Form => ({
  model: s.model,
  plannerModel: s.plannerModel,
  textSharing: s.textSharing,
  visualFallback: s.visualFallback,
  showBrowser: s.showBrowser,
  includeAdoptionTable: s.includeAdoptionTable,
  autoRefreshStale: s.autoRefreshStale,
  stalenessDays: String(s.stalenessDays),
  keepVersions: String(s.keepVersions),
  spendLimitUsd: String(s.spendLimitUsd),
  pacing: typed(s.pacing),
  budgets: typed(s.budgets),
});
const whole = (value: string, limit: { min: number; max: number }) => {
  const n = Number(value);
  return value.trim() !== '' && Number.isInteger(n) && n >= limit.min && n <= limit.max ? n : undefined;
};
const range = (limit: { min: number; max: number }) =>
  limit.min.toLocaleString() + ' to ' + limit.max.toLocaleString();

const pacingFields: { key: keyof Pacing; label: string; unit: string; hard: string; help: string }[] = [
  {
    key: 'minDelaySec',
    label: 'Shortest wait between page loads',
    unit: 'seconds',
    hard: `Hard limit: never less than ${pacingLimits.minDelaySec.min} seconds.`,
    help: 'For one account.',
  },
  {
    key: 'jitterSec',
    label: 'Extra random wait',
    unit: 'seconds',
    hard: `Hard limit: ${range(pacingLimits.jitterSec)} seconds.`,
    help: 'Up to this much is added to every wait, so page loads are not evenly spaced.',
  },
  {
    key: 'maxPerHour',
    label: 'Most page loads in an hour',
    unit: 'page loads',
    hard: `Hard limit: never more than ${pacingLimits.maxPerHour.max}.`,
    help: 'For one account, in any 60 minutes.',
  },
  {
    key: 'maxPerDay',
    label: 'Most page loads in a day',
    unit: 'page loads',
    hard: `Hard limit: never more than ${pacingLimits.maxPerDay.max}.`,
    help: 'For one account, each calendar day.',
  },
  {
    key: 'intraChapterDelayMs',
    label: 'Pause between sections on one page',
    unit: 'milliseconds',
    hard: `Hard limit: never less than ${pacingLimits.intraChapterDelayMs.min} milliseconds.`,
    help: 'Reading another section from a page that is already open loads nothing.',
  },
  {
    key: 'activeWorkers',
    label: 'Accounts pulling at the same time',
    unit: 'accounts',
    hard: `Hard limit: never more than ${pacingLimits.activeWorkers.max}.`,
    help: 'Each account still keeps its own pace.',
  },
];
const budgetFields: { key: keyof Budgets; label: string; unit: string; help: string }[] = [
  {
    key: 'requestIterations',
    label: 'Steps for one request',
    unit: 'steps',
    help: 'A step is one call to Claude: it reads what the tools found and decides what to do next. A quick pull usually takes 3 to 6.',
  },
  {
    key: 'planIterations',
    label: 'Steps for one project plan',
    unit: 'steps',
    help: 'A plan takes more: reading your notes, recording the facts, checking each code, then drafting.',
  },
  {
    key: 'maxPlanItems',
    label: 'Largest plan Claude may draft',
    unit: 'sections',
    help: 'The most sections Claude may put in one plan. Sections past it are left out of the draft, and Claude is told which. You still review every item, and each one can cost page loads.',
  },
];
const sharing: { value: TextSharing; title: string; sent: string }[] = [
  {
    value: 'none',
    title: 'Nothing from pages',
    sent: 'Claude gets section numbers and markers only. Section headings and code text stay on this computer.',
  },
  {
    value: 'outline',
    title: 'Outlines',
    sent: 'Claude also gets heading titles, so it can check that it found the right section. No body text is sent.',
  },
  {
    value: 'excerpts',
    title: 'Outlines and short excerpts',
    sent: 'Claude may also read short excerpts of saved text, up to 800 characters at a time, and the words around a cross-reference, to judge relevance.',
  },
];

function NumberField({
  name,
  label,
  value,
  limit,
  note,
  error,
  change,
}: {
  name: string;
  label: string;
  value: string;
  limit: { min: number; max: number };
  note: ReactNode;
  error?: string;
  change: (value: string) => void;
}) {
  const id = useId();
  return (
    <label className="field">
      {label}
      <input
        type="number"
        inputMode="numeric"
        name={name}
        min={limit.min}
        max={limit.max}
        step={1}
        value={value}
        aria-invalid={error ? true : undefined}
        aria-describedby={id}
        onChange={(e) => change(e.target.value)}
      />
      <small id={id}>
        {error && (
          <span className="field-error" role="alert">
            {error}{' '}
          </span>
        )}
        {note}
      </small>
    </label>
  );
}
function Choice<T extends string>({
  name,
  value,
  current,
  title,
  children,
  change,
}: {
  name: string;
  value: T;
  current: T;
  title: string;
  children: ReactNode;
  change: (value: T) => void;
}) {
  return (
    <label className={'choice' + (current === value ? ' choice-on' : '')}>
      <input
        type="radio"
        name={name}
        value={value}
        checked={current === value}
        onChange={() => change(value)}
      />
      <span>
        <strong>{title}</strong>
        <small>{children}</small>
      </span>
    </label>
  );
}

/** What the last update check found, in one sentence. */
function updateLine(update: UpdateCheck | undefined, version: string) {
  if (!update)
    return 'CodePull checks only when you ask. It asks GitHub for the latest release and sends nothing about your work.';
  const when = ' Checked ' + dateTime(update.checkedAt) + '.';
  const latest = update.latest;
  if (update.status === 'current') return `You have the latest version, ${version}.` + when;
  if (update.status === 'ahead' && latest)
    return `This copy, ${version}, is newer than the latest release, ${latest.version}.` + when;
  if (update.status === 'available' && latest)
    return `${latest.name} is available. You have ${version}.` + when;
  return 'The last check could not finish.' + when;
}
/** Check for updates, and what to do when there is one. Nothing is downloaded or installed here. */
function Updates() {
  const { state, busy, run, notify } = useWorkspace();
  const update = state.update;
  const latest = update?.latest;
  const label = 'Checking for updates…';
  const check = () =>
    void run(label, async () => {
      const result = await window.codepull.checkForUpdates();
      notify(
        result.status === 'available' && result.latest
          ? `CodePull ${result.latest.version} is available.`
          : result.status === 'current'
            ? 'You have the latest version.'
            : result.status === 'ahead'
              ? 'This copy is newer than the latest release.'
              : 'Could not check for updates.',
      );
    });
  return (
    <div className="stack" role="group" aria-label="Updates">
      <div className="row-between">
        <div className="grow">
          <strong>Updates</strong>
          <p className="hint" role="status">
            {updateLine(update, state.version)}
          </p>
        </div>
        <button type="button" className="button" disabled={!!busy} onClick={check}>
          {busy === label ? (
            <Busy label={label} />
          ) : (
            <>
              <RefreshCw size={14} />
              Check for updates
            </>
          )}
        </button>
      </div>
      {update?.status === 'failed' && update.error && (
        <Notice tone="warn">
          <strong>Could not check for updates.</strong> {update.error}
        </Notice>
      )}
      {update?.status === 'available' && latest && (
        <div className="update-card">
          <div className="row-between">
            <div className="grow">
              <strong>
                {latest.name}
                {latest.publishedAt && <> · published {calendarDate(latest.publishedAt)}</>}
              </strong>
              <ol className="update-steps">
                <li>
                  Open the download page and download{' '}
                  {latest.installer ? <code>{latest.installer}</code> : 'the file for your system'}.
                </li>
                <li>Quit CodePull, then run what you downloaded.</li>
                <li>
                  It installs over this version. Your library, accounts, plans and settings stay where
                  they are, and the new version opens them.
                </li>
              </ol>
            </div>
            <button
              type="button"
              className="button primary"
              disabled={!!busy}
              onClick={() =>
                void run('Opening the download page…', () => window.codepull.openDownloadPage())
              }
            >
              <Download size={14} />
              Open download page
            </button>
          </div>
          {latest.notes && (
            <details className="release-notes">
              <summary>What is new in {latest.version}</summary>
              <div className="release-notes-text">{latest.notes}</div>
            </details>
          )}
        </div>
      )}
    </div>
  );
}

export function SettingsPage() {
  const { state, busy, error, run, notify } = useWorkspace();
  const [key, setKey] = useState('');
  const [removeKey, setRemoveKey] = useState(false);
  const [wipe, setWipe] = useState(false);
  const [wipeWord, setWipeWord] = useState('');
  const [clear, setClear] = useState(false);
  const [clearWord, setClearWord] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [form, setForm] = useState<Form>(() => toForm(state.settings));
  const [advanced, setAdvanced] = useState(advancedShown);
  const showAdvanced = (shown: boolean) => {
    setAdvanced(shown);
    setAdvancedShown(shown);
  };
  const saved = toForm(state.settings);
  const savedKey = JSON.stringify(saved);
  const offered = state.models.map((m) => m.id).join('|');
  const adopted = useRef(savedKey);
  useEffect(() => {
    // Follow what is stored, unless edits are in progress. Edits keep everything but a model
    // the key no longer offers. An empty pick is the automatic choice and always stands.
    const ids = ['', ...(offered ? offered.split('|') : [])];
    const before = adopted.current;
    adopted.current = savedKey;
    setForm((current) =>
      JSON.stringify(current) === before
        ? saved
        : {
            ...current,
            model: ids.includes(current.model) ? current.model : saved.model,
            plannerModel: ids.includes(current.plannerModel) ? current.plannerModel : saved.plannerModel,
          },
    );
    // `saved` is derived from `savedKey`.
  }, [savedKey, offered]);
  const set = (values: Partial<Form>) => setForm((f) => ({ ...f, ...values }));
  /** Change one number. Its earlier error no longer describes what is typed. */
  const setNumber = (name: string, values: Partial<Form>) => {
    set(values);
    setErrors(({ [name]: _cleared, ...rest }) => rest);
  };
  const dirty = JSON.stringify(form) !== savedKey;

  function saveKey() {
    const value = key.trim();
    if (!value) return;
    setKey('');
    void run('Checking API key…', async () => {
      await window.codepull.key('set', value);
      notify('API key saved. CodePull chose the Claude model for you.');
    });
  }
  function save(event: FormEvent) {
    event.preventDefault();
    const problems: Record<string, string> = {};
    const read = (name: string, value: string, limit: { min: number; max: number }) => {
      const n = whole(value, limit);
      if (n === undefined) problems[name] = `Enter a whole number from ${range(limit)}.`;
      return n ?? 0;
    };
    const pacing = Object.fromEntries(
      pacingFields.map((f) => [f.key, read('pacing.' + f.key, form.pacing[f.key], pacingLimits[f.key])]),
    ) as unknown as Pacing;
    const budgets = Object.fromEntries(
      budgetFields.map((f) => [
        f.key,
        read('budgets.' + f.key, form.budgets[f.key], budgetLimits[f.key]),
      ]),
    ) as unknown as Budgets;
    const stalenessDays = read('stalenessDays', form.stalenessDays, libraryLimits.stalenessDays);
    const keepVersions = read('keepVersions', form.keepVersions, libraryLimits.keepVersions);
    const spendLimitUsd = read('spendLimitUsd', form.spendLimitUsd, spendLimit);
    setErrors(problems);
    if (Object.keys(problems).length) {
      // A value outside its limits may sit in the part that is hidden. Show it.
      if (Object.keys(problems).some((name) => name !== 'spendLimitUsd')) showAdvanced(true);
      requestAnimationFrame(() =>
        document.querySelector<HTMLElement>('.settings-stack [aria-invalid="true"]')?.focus(),
      );
      return;
    }
    void run('Saving settings…', async () => {
      await window.codepull.settings({
        model: form.model,
        plannerModel: form.plannerModel,
        textSharing: form.textSharing,
        visualFallback: form.visualFallback,
        showBrowser: form.showBrowser,
        includeAdoptionTable: form.includeAdoptionTable,
        autoRefreshStale: form.autoRefreshStale,
        stalenessDays,
        keepVersions,
        spendLimitUsd,
        pacing,
        budgets,
      });
      notify('Settings saved.');
    });
  }
  const modelName = (id: string) => state.models.find((m) => m.id === id)?.name ?? id;
  const modelPicker = (role: 'model' | 'plannerModel', label: string, help: string) => (
    <label className="field">
      {label}
      <select
        name={role}
        disabled={!state.models.length}
        value={form[role]}
        onChange={(e) => set({ [role]: e.target.value })}
      >
        {state.models.length === 0 ? (
          <option value="">Add a key to list its models</option>
        ) : (
          <option value="">Automatic: {modelName(state.claude.automatic[role])}</option>
        )}
        {state.models.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ))}
      </select>
      <small>{help}</small>
    </label>
  );
  const fast = pacingFields.filter((f) => {
    const n = whole(form.pacing[f.key], pacingLimits[f.key]);
    return n !== undefined && fasterThanDefault(f.key, n);
  });
  const limitNote = (limit: Limit, unit: string) =>
    `${range(limit)} ${unit} · default ${limit.initial.toLocaleString()}`;
  const problemCount = Object.keys(errors).length;
  const spend = state.claude.spend;
  const inUse = state.claude;
  return (
    <>
      <PageTitle
        title="Settings"
        subtitle="Your Anthropic API key and a spending limit. CodePull has chosen everything else."
      />
      <form className="settings-stack stack" noValidate onSubmit={save}>
        <section className="panel" aria-label="Claude">
          <div className="panel-heading">
            <div className="inline">
              <KeyRound size={17} />
              <h2>Claude</h2>
            </div>
            <Badge
              value={state.hasKey ? 'Key saved' : 'No key'}
              tone={state.hasKey ? 'good' : 'plain'}
            />
          </div>
          <div className="panel-body stack">
            <p className="hint">
              Claude turns a plain-language request or your project notes into exact code sections. The
              library, exact section requests and every pull work without a key.
            </p>
            <label className="field">
              {state.hasKey ? 'Replace the Anthropic API key' : 'Anthropic API key'}
              <input
                type="password"
                name="apiKey"
                autoComplete="off"
                spellCheck={false}
                maxLength={512}
                value={key}
                onChange={(e) => setKey(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter') return;
                  e.preventDefault();
                  saveKey();
                }}
                placeholder="sk-ant-…"
              />
            </label>
            <p className="hint inline">
              <LockKeyhole size={13} />
              Kept in: {state.keyStorage}. The key is sent only to the Anthropic API.
            </p>
            <div className="actions">
              <button
                type="button"
                className="button primary"
                disabled={!!busy || !key.trim()}
                onClick={saveKey}
              >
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
                    className="button danger"
                    disabled={!!busy}
                    onClick={() => setRemoveKey(true)}
                  >
                    <Trash2 size={14} />
                    Remove key
                  </button>
                </>
              )}
            </div>
            <div className="rule" />
            <p className="hint" data-in-use>
              {!state.models.length ? (
                <>Once a key is saved, CodePull picks the Claude model for you.</>
              ) : inUse.model === inUse.plannerModel ? (
                <>
                  CodePull uses <strong>{modelName(inUse.model)}</strong> for your requests and your
                  project plans. You do not need to choose anything.
                </>
              ) : (
                <>
                  CodePull uses <strong>{modelName(inUse.model)}</strong> for requests and{' '}
                  <strong>{modelName(inUse.plannerModel)}</strong> for project plans. You do not need to
                  choose anything.
                </>
              )}
            </p>
            <NumberField
              name="spendLimitUsd"
              label="Monthly spending limit for Claude, in US dollars"
              value={form.spendLimitUsd}
              limit={spendLimit}
              error={errors.spendLimitUsd}
              note={
                <>
                  When this month&rsquo;s estimated cost reaches it, every call to Claude stops:
                  requests, plans and the queue&rsquo;s own. Nothing calls Claude again until you raise
                  the limit or the month ends. Pulls that need no help from Claude carry on. 0 means no
                  limit. Allowed: {limitNote(spendLimit, 'dollars')}. The estimate comes from the price
                  list in the app, so a model with no listed price counts as nothing.
                </>
              }
              change={(spendLimitUsd) => setNumber('spendLimitUsd', { spendLimitUsd })}
            />
            {spend.reached && (
              <Notice tone="warn">
                <strong>Claude is stopped.</strong> This month&rsquo;s estimated cost reached your limit
                of {money(spend.limitUsd)}. Raise the limit above and save to go on, or wait for next
                month.
              </Notice>
            )}
            <div className="usage" role="status">
              <strong>This month</strong>
              <span>
                {state.usage.input.toLocaleString()} input tokens · {state.usage.output.toLocaleString()}{' '}
                output tokens · estimated cost {money(state.usage.estCostUsd)}
                {spend.limitUsd > 0 && <> of your {money(spend.limitUsd)} limit</>}
              </span>
              <small>
                The cost is an estimate from the price list in the app, not a bill. Your Anthropic
                account shows what you are charged.
              </small>
            </div>
          </div>
        </section>
        <section className="panel" aria-label="Advanced settings">
          <div className="panel-body">
            <div className="row-between">
              <div className="grow">
                <strong>Advanced settings</strong>
                <p className="hint">
                  Models, what Claude may see, limits, pacing, the library, diagnostics and deleting
                  data. CodePull has chosen values that work. You do not need to change any of them.
                </p>
              </div>
              <button
                type="button"
                className="button"
                aria-expanded={advanced}
                data-advanced-toggle
                onClick={() => showAdvanced(!advanced)}
              >
                {advanced ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                {advanced ? 'Hide advanced settings' : 'Show advanced settings'}
              </button>
            </div>
          </div>
        </section>
        {advanced && (
          <section className="panel" aria-label="Claude, advanced">
            <div className="panel-heading">
              <div className="inline">
                <SlidersHorizontal size={17} />
                <h2>Claude: models, sharing and limits</h2>
              </div>
            </div>
            <div className="panel-body stack">
              <div className="grid-two">
                {modelPicker(
                  'model',
                  'Model for requests',
                  'Works out the code and section of a plain-language request, and finds a page the queue could not.',
                )}
                {modelPicker(
                  'plannerModel',
                  'Model for project plans',
                  'Reads project notes and drafts the plan.',
                )}
              </div>
              <div className="row-between">
                <p className="hint grow">
                  Automatic follows the choice CodePull ships with. The lists hold the models your key
                  can use, as reported by Anthropic.
                </p>
                {state.hasKey && (
                  <button
                    type="button"
                    className="button"
                    disabled={!!busy}
                    onClick={() =>
                      void run('Loading models…', async () => {
                        await window.codepull.key('models');
                        notify('Model list refreshed.');
                      })
                    }
                  >
                    <RefreshCw size={14} />
                    Refresh models
                  </button>
                )}
              </div>
              <fieldset className="choice-group">
                <legend>Text sharing: what Claude may see from a page</legend>
                {sharing.map((option) => (
                  <Choice
                    key={option.value}
                    name="textSharing"
                    value={option.value}
                    current={form.textSharing}
                    title={option.title}
                    change={(textSharing) => set({ textSharing })}
                  >
                    {option.sent}
                  </Choice>
                ))}
              </fieldset>
              <p className="hint">
                Your request and your project notes are always sent when you use Claude. Whole sections
                are never sent as text at any setting. This keeps the code text you license on this
                computer, keeps wording on a page from steering Claude, and keeps each step small: Claude
                needs section numbers and headings to choose what to pull, never the text itself.
              </p>
              <label className="checkline">
                <input
                  type="checkbox"
                  name="visualFallback"
                  checked={form.visualFallback}
                  onChange={(e) => set({ visualFallback: e.target.checked })}
                />
                <span>
                  Let Claude look at the page when CodePull cannot find a section on it
                  <small>
                    On unless you turn it off. When the page reader cannot place a section or its
                    chapter, CodePull sends Claude screenshots of the page with numbered marks, and
                    Claude points to the right place. The screenshots show code text, so they go to the
                    Anthropic API. They are never saved. The section&rsquo;s text is still read from the
                    page, never from Claude, and the pull is marked for your review.
                  </small>
                </span>
              </label>
              <div className="rule" />
              <h3>Limits for one piece of work</h3>
              <p className="hint">
                Tokens are not capped for anything Claude does: each call may use the model&rsquo;s whole
                output. These limits stop a request that goes in circles. When one is reached, CodePull
                stops and asks whether to continue with another allowance of the same size. A request
                also pauses to ask after 60 minutes of work. What bounds the money is the monthly
                spending limit above.
              </p>
              <div className="grid-two">
                {budgetFields.map((f) => (
                  <NumberField
                    key={f.key}
                    name={'budgets.' + f.key}
                    label={f.label}
                    value={form.budgets[f.key]}
                    limit={budgetLimits[f.key]}
                    error={errors['budgets.' + f.key]}
                    note={
                      <>
                        {f.help} Allowed: {limitNote(budgetLimits[f.key], f.unit)}.
                      </>
                    }
                    change={(value) =>
                      setNumber('budgets.' + f.key, { budgets: { ...form.budgets, [f.key]: value } })
                    }
                  />
                ))}
              </div>
            </div>
          </section>
        )}
        {advanced && (
          <>
            <section className="panel" aria-label="Pulling">
              <div className="panel-heading">
                <div className="inline">
                  <ShieldCheck size={17} />
                  <h2>Pulling</h2>
                </div>
              </div>
              <div className="panel-body stack">
                <p className="hint">
                  CodePull opens each page for you in your own signed-in session, reads the section,
                  checks it and saves it. It keeps to the pacing below and stops whenever the site asks
                  for sign-in, a human check or a subscription. It never buys, starts a trial or signs up
                  for anything, and never moves a pull to another account by itself.
                </p>
                <label className="checkline">
                  <input
                    type="checkbox"
                    name="showBrowser"
                    checked={form.showBrowser}
                    onChange={(e) => set({ showBrowser: e.target.checked })}
                  />
                  Show the account window while CodePull is pulling
                </label>
                <label className="checkline">
                  <input
                    type="checkbox"
                    name="includeAdoptionTable"
                    checked={form.includeAdoptionTable}
                    onChange={(e) => set({ includeAdoptionTable: e.target.checked })}
                  />
                  Capture the adopting-agency table and print it in documents, when a section has one
                </label>
              </div>
            </section>
            <section className="panel" aria-label="Pacing">
              <div className="panel-heading">
                <div className="inline">
                  <Gauge size={17} />
                  <h2>Pacing</h2>
                </div>
              </div>
              <div className="panel-body stack">
                <p className="hint">
                  Automated pulls load pages about as often as one person reading the site. Every limit
                  below is counted for each account by itself. The hard limits are built in and cannot be
                  passed by any setting, plan or request.
                </p>
                {fast.length > 0 && (
                  <Notice tone="warn">
                    <strong>Faster than the defaults.</strong> {fast.map((f) => f.label).join(', ')}
                    {fast.length === 1 ? ' is' : ' are'} set to load pages more often than CodePull ships
                    with. Slower is safer: a site may limit or close an account that loads pages quickly.
                  </Notice>
                )}
                <div className="grid-two">
                  {pacingFields.map((f) => (
                    <NumberField
                      key={f.key}
                      name={'pacing.' + f.key}
                      label={f.label}
                      value={form.pacing[f.key]}
                      limit={pacingLimits[f.key]}
                      error={errors['pacing.' + f.key]}
                      note={
                        <>
                          {f.hard} Allowed: {limitNote(pacingLimits[f.key], f.unit)}. {f.help}
                        </>
                      }
                      change={(value) =>
                        setNumber('pacing.' + f.key, { pacing: { ...form.pacing, [f.key]: value } })
                      }
                    />
                  ))}
                </div>
              </div>
            </section>
            <section className="panel" aria-label="Library">
              <div className="panel-heading">
                <div className="inline">
                  <Database size={17} />
                  <h2>Library</h2>
                </div>
              </div>
              <div className="panel-body stack">
                <div className="grid-two">
                  <NumberField
                    name="stalenessDays"
                    label="Days until a pull counts as stale"
                    value={form.stalenessDays}
                    limit={libraryLimits.stalenessDays}
                    error={errors.stalenessDays}
                    note={`${range(libraryLimits.stalenessDays)} days. 0 means a saved section never goes stale.`}
                    change={(stalenessDays) => setNumber('stalenessDays', { stalenessDays })}
                  />
                  <NumberField
                    name="keepVersions"
                    label="Earlier versions kept for each section"
                    value={form.keepVersions}
                    limit={libraryLimits.keepVersions}
                    error={errors.keepVersions}
                    note={`${range(libraryLimits.keepVersions)}. Prune history in the Library removes older ones.`}
                    change={(keepVersions) => setNumber('keepVersions', { keepVersions })}
                  />
                </div>
                <label className="checkline">
                  <input
                    type="checkbox"
                    name="autoRefreshStale"
                    checked={form.autoRefreshStale}
                    onChange={(e) => set({ autoRefreshStale: e.target.checked })}
                  />
                  Pull a section again when the saved copy is stale
                </label>
              </div>
            </section>
          </>
        )}
        <div className="save-bar">
          <span className="hint" role="status">
            {problemCount
              ? (problemCount === 1 ? '1 value is' : problemCount + ' values are') +
                ' outside the limits. Nothing was saved.'
              : dirty
                ? 'You have unsaved changes.'
                : 'Everything is saved.'}
          </span>
          <div className="actions">
            {dirty && (
              <button
                type="button"
                className="button"
                disabled={!!busy}
                onClick={() => {
                  setForm(saved);
                  setErrors({});
                }}
              >
                Discard changes
              </button>
            )}
            <button className="button primary" type="submit" disabled={!!busy}>
              <Save size={14} />
              Save settings
            </button>
          </div>
        </div>
        {advanced && (
          <section className="panel" aria-label="Data and diagnostics">
            <div className="panel-heading">
              <div className="inline">
                <Wrench size={17} />
                <h2>Data and diagnostics</h2>
              </div>
            </div>
            <div className="panel-body stack">
              <div className="row-between">
                <div className="grow">
                  <strong>Export diagnostics</strong>
                  <p className="hint">
                    Saves a ZIP that shows what each run did: how every pull ended and why, where its
                    time went, what Claude did and cost, and every problem logged, with a summary to read
                    first. It holds no code text, nothing you typed, no passwords and no API key.
                  </p>
                </div>
                <button
                  type="button"
                  className="button"
                  disabled={!!busy}
                  onClick={() =>
                    void run('Exporting diagnostics…', async () => {
                      if (await window.codepull.diagnostics('export')) notify('Diagnostics saved.');
                    })
                  }
                >
                  Export diagnostics
                </button>
              </div>
              <div className="rule" />
              <div className="row-between">
                <div className="grow">
                  <strong>Delete all content</strong>
                  <p className="hint">
                    Deletes every pull and document, every plan, the pull queue, every request and the
                    activity log. Keeps your settings, your API key, your accounts with their saved
                    passwords and sign-ins, and the code lists CodePull has read. Files you exported
                    elsewhere are not touched. CodePull keeps running.
                  </p>
                </div>
                <button
                  type="button"
                  className="button danger"
                  disabled={!!busy}
                  onClick={() => {
                    setClearWord('');
                    setClear(true);
                  }}
                >
                  <Trash2 size={14} />
                  Delete all content…
                </button>
              </div>
              <div className="rule" />
              <div className="row-between">
                <div className="grow">
                  <strong>Wipe all data</strong>
                  <p className="hint">
                    Deletes every pull and document, every plan, the activity log, your saved API key and
                    the browser sessions of all accounts, then restarts CodePull. Files you exported
                    elsewhere are not touched.
                  </p>
                </div>
                <button
                  type="button"
                  className="button danger"
                  disabled={!!busy}
                  onClick={() => {
                    setWipeWord('');
                    setWipe(true);
                  }}
                >
                  <Trash2 size={14} />
                  Wipe all data…
                </button>
              </div>
            </div>
          </section>
        )}
        <section className="panel" aria-label="About">
          <div className="panel-heading">
            <div className="inline">
              <Info size={17} />
              <h2>About</h2>
            </div>
          </div>
          <div className="panel-body stack">
            <dl className="metadata about">
              <div>
                <dt>CodePull version</dt>
                <dd>{state.version}</dd>
              </div>
              <div>
                <dt>UpCodes reader version</dt>
                <dd>{state.automation.adapterVersion}</dd>
              </div>
            </dl>
            <Updates />
            <div className="rule" />
            <h3>What leaves this computer</h3>
            <ul className="list-clean">
              <li>
                <strong>Requests to UpCodes</strong>, made in your own signed-in session: the pages
                opened to pull a section, at the pace in the advanced settings.
              </li>
              <li>
                <strong>Anthropic API calls</strong>, only when you use Claude: your request, your
                project notes and details of each step Claude takes, such as code names and section
                numbers. What it may see from a page follows the text-sharing setting, now “
                {sharing.find((s) => s.value === state.settings.textSharing)?.title}”.
                {state.settings.visualFallback
                  ? ' When CodePull cannot find a section on a page, it also sends screenshots of that page, which show code text. You can turn that off in the advanced settings.'
                  : ' Screenshots of a page are not sent: looking at the page is turned off.'}
              </li>
              <li>
                <strong>One request to GitHub</strong>, only when you choose Check for updates: it asks
                for the latest CodePull release and carries this version number, as any web request
                carries your network address.
              </li>
            </ul>
            <p className="hint">
              Nothing else is sent, and there is no usage tracking. Pulled text, documents, the activity
              log and your sign-in sessions stay on this computer. Your UpCodes password is typed only
              into the UpCodes page.
            </p>
          </div>
        </section>
      </form>
      {removeKey && (
        <Confirm
          title="Remove the API key?"
          label="Remove key"
          keep="Keep key"
          close={() => setRemoveKey(false)}
          action={async () => {
            await window.codepull.key('remove');
            notify('API key removed.');
          }}
        >
          Plain-language requests and project plans will need a new key. Your library, exact section
          requests and the queue keep working.
        </Confirm>
      )}
      {clear && (
        <Modal title="Delete all content?" close={() => setClear(false)}>
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              if (clearWord !== 'DELETE') return;
              void run('Deleting all content…', async () => {
                await window.codepull.clearContent('DELETE');
                setClear(false);
                notify('All content deleted. Settings, accounts and sign-ins are kept.');
              });
            }}
          >
            <p className="hint">
              This deletes every pull, document and plan, the pull queue, every request and the activity
              log. Pulls in progress stop. It cannot be undone. Your settings, API key, accounts, saved
              passwords and sign-ins stay, and so does this month&rsquo;s Claude usage.
            </p>
            <label className="field">
              Type DELETE to confirm
              <input
                autoFocus
                autoComplete="off"
                spellCheck={false}
                value={clearWord}
                onChange={(e) => setClearWord(e.target.value)}
              />
            </label>
            {error && <Notice tone="error">{error}</Notice>}
            <div className="actions">
              <button type="button" className="button" onClick={() => setClear(false)}>
                Keep my content
              </button>
              <button
                type="submit"
                className="button danger"
                disabled={!!busy || clearWord !== 'DELETE'}
              >
                Delete all content
              </button>
            </div>
          </form>
        </Modal>
      )}
      {wipe && (
        <Modal title="Wipe all data?" close={() => setWipe(false)}>
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              if (wipeWord !== 'WIPE') return;
              void run('Wiping all data…', () => window.codepull.wipeAll('WIPE'));
            }}
          >
            <p className="hint">
              This deletes every pull, document and plan, the activity log, your saved API key and the
              browser sessions of all accounts on this computer. It cannot be undone. CodePull restarts
              when it is done.
            </p>
            <label className="field">
              Type WIPE to confirm
              <input
                autoFocus
                autoComplete="off"
                spellCheck={false}
                value={wipeWord}
                onChange={(e) => setWipeWord(e.target.value)}
              />
            </label>
            {error && <Notice tone="error">{error}</Notice>}
            <div className="actions">
              <button type="button" className="button" onClick={() => setWipe(false)}>
                Keep my data
              </button>
              <button type="submit" className="button danger" disabled={!!busy || wipeWord !== 'WIPE'}>
                Wipe everything and restart
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
