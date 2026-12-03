import {
  ArrowDown,
  ArrowDownUp,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  BookOpen,
  ClipboardCopy,
  Clock,
  Download,
  Eye,
  FileText,
  Files,
  FolderOpen,
  GripVertical,
  History,
  LibraryBig,
  ListChecks,
  LoaderCircle,
  Plus,
  RefreshCw,
  Scissors,
  Search,
  ShieldCheck,
  Trash2,
  TriangleAlert,
  Undo2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import type { Check, Job, Pull, PullDetail, Target, TrashedPull } from '../shared/bridge';
import {
  codeOrder,
  containedIn,
  type CombineOrder,
  type CombinePreview,
  type CombineResult,
} from '../shared/combine';
import { Badge, Confirm, dateTime, Empty, Modal, Notice, PageTitle } from './components';
import { useWorkspace } from './context';
import {
  blockReason,
  isOpen,
  isRunning,
  jobStatus,
  keepPlaces,
  type Places,
  undoable,
  plural,
  putBackNotice,
  readable,
  removedNotice,
  sameTarget,
  scopeLabel,
  sectionLabel,
} from './format';

/**
 * A jurisdiction as the library shows it: in capitals, its words apart (NORTH CAROLINA for
 * `north_carolina`). The stored short name is unchanged.
 */
const place = (jurisdiction: string) => jurisdiction.replace(/_/g, ' ').toUpperCase();

function isStale(p: Pull, days: number) {
  return days > 0 && (Date.now() - Date.parse(p.pulledAt)) / 86400000 > days;
}
const checkTone = (status: string) =>
  status === 'pass' ? 'good' : status === 'warning' ? 'warn' : status === 'fail' ? 'bad' : 'plain';
function VerificationRows({ rows }: { rows: Check[] }) {
  return (
    <div className="stack-small">
      {rows.map((check) => (
        <div key={check.id}>
          <strong>{check.label}</strong> <Badge value={check.status} tone={checkTone(check.status)} />
          {check.count && check.count > 1 ? (
            <span className="hint"> · {check.count} occurrences</span>
          ) : null}
          {check.detail && <p className="hint">{check.detail}</p>}
          {!!check.locations?.length && (
            <ul className="list-clean">
              {check.locations.map((location, i) => (
                <li key={i}>{location}</li>
              ))}
            </ul>
          )}
        </div>
      ))}
    </div>
  );
}
/** Everything a reader should know about a pull before trusting it. */
function PullBadges({ pull, days }: { pull: Pull; days: number }) {
  return (
    <div className="actions">
      {pull.isSample && <Badge value="Sample" tone="plain" />}
      {pull.target.scope === 'custom' && <Badge value="Partial" tone="plain" />}
      {pull.isModelText && <Badge value="Model text" tone="info" />}
      {pull.changed && <Badge value="Text changed" tone="warn" />}
      {isStale(pull, days) && <Badge value="Stale" tone="warn" />}
      {pull.reviewedAt ? (
        <Badge value="Reviewed" tone="good" />
      ) : pull.needsReview ? (
        <Badge value="Needs review" tone="warn" />
      ) : (
        <Badge value="Verified" tone="good" />
      )}
    </div>
  );
}
/** Where a library row's section is in the queue, or the button that pulls it again. */
function PullAgain({
  pull,
  job,
  mine,
  pullAgain,
  undo,
}: {
  pull: Pull;
  /** The open job for this section, if there is one. */
  job?: Job;
  /** The job was put in the queue from this screen and no other plan waits on it (`undoable`). */
  mine: boolean;
  pullAgain: () => void;
  undo: () => void;
}) {
  const { state, busy, navigate } = useWorkspace();
  const name = (pull.title || pull.target.codeId) + ' ' + sectionLabel(pull.target);
  if (pull.isSample)
    return (
      <span className="again-none" title="A sample has nothing to pull.">
        Not for a sample
      </span>
    );
  if (pull.target.scope === 'custom')
    return (
      <span
        className="again-none"
        title="A partial pull is made from a whole section. Pull the whole section again, then keep only some parts again."
      >
        Not for a partial pull
      </span>
    );
  if (job?.status === 'blocked')
    return (
      <button
        className="plain-link again-stopped"
        title="Open the pull queue"
        onClick={() => navigate('Pull queue')}
      >
        <TriangleAlert size={12} />
        {job.blockedReason ? blockReason[job.blockedReason] : jobStatus.blocked.label}
        <ArrowRight size={12} />
      </button>
    );
  if (job && isRunning(job.status))
    return (
      <span className="badge badge-info">
        <LoaderCircle size={12} className="spin" />
        {jobStatus[job.status].label}
      </span>
    );
  if (job)
    return (
      <>
        <span className="badge">
          <Clock size={12} />
          {state.paused || state.automation.sitePaused ? 'Waiting · queue paused' : 'Waiting'}
        </span>
        {mine && (
          <button
            className="plain-link"
            disabled={!!busy}
            aria-label={'Take ' + name + ' out of the queue'}
            onClick={undo}
          >
            <Undo2 size={12} />
            Undo
          </button>
        )}
      </>
    );
  const removed = !state.accounts.some((a) => a.id === pull.accountId);
  return (
    <button
      className="button"
      disabled={!!busy || removed}
      title={
        removed
          ? 'The account this was pulled with was removed. Start a new request to pull it with another account.'
          : undefined
      }
      aria-label={'Pull again: ' + name}
      onClick={pullAgain}
    >
      <RefreshCw size={13} />
      Pull again
    </button>
  );
}
export function LibraryPage() {
  const { state, busy, run, notify, openPull, openSample } = useWorkspace();
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<Pull[]>([]);
  const [queryError, setQueryError] = useState('');
  const [resultQuery, setResultQuery] = useState('');
  const [filter, setFilter] = useState('');
  const [jurisdiction, setJurisdiction] = useState('');
  const [confirm, setConfirm] = useState<'prune' | null>(null);
  const [showTrash, setShowTrash] = useState(false);
  // Ticked pulls, in the order they were ticked. They stay ticked through searches and filters.
  const [picked, setPicked] = useState<string[]>([]);
  const lastTicked = useRef('');
  const tickAll = useRef<HTMLInputElement>(null);
  const [combining, setCombining] = useState(false);
  const [combined, setCombined] = useState<CombineResult | null>(null);
  const live = new Map(state.pulls.filter((p) => p.status !== 'deleted').map((p) => [p.id, p]));
  // The rows as this screen shows them: a section pulled again keeps its row's place.
  const shownBefore = useRef<Places<Pull>>(undefined);
  const places = useMemo(
    () =>
      keepPlaces(
        shownBefore.current,
        state.pulls.filter((p) => p.status !== 'deleted'),
      ),
    [state.pulls],
  );
  // Jobs put in the queue from this screen, which Undo can take back out.
  const [mine, setMine] = useState<string[]>([]);
  // Rows whose new pull arrived while the screen was open. They light up once.
  const [arrived, setArrived] = useState<string[]>([]);
  // A pull pulled again stays ticked as its new pull; one removed from the library is no longer ticked.
  useEffect(() => {
    shownBefore.current = places;
    const moved = (id: string) => places.replaced.get(id) ?? id;
    lastTicked.current = moved(lastTicked.current);
    if (places.replaced.size) setArrived((before) => [...before, ...places.replaced.values()]);
    setPicked((before) => {
      const after = before.map(moved).filter((id) => live.has(id));
      return after.length === before.length && after.every((id, i) => id === before[i]) ? before : after;
    });
    // `live` is derived from the same pulls as `places`.
  }, [places]);
  useEffect(() => {
    if (!query.trim()) return;
    let active = true;
    const timer = setTimeout(() => {
      void window.codepull
        .search(query.trim())
        .then((result) => {
          if (active) {
            setMatches(result);
            setResultQuery(query);
            setQueryError('');
          }
        })
        .catch((e: unknown) => {
          if (active) {
            setQueryError(e instanceof Error ? e.message : 'The search did not work.');
            setMatches([]);
            setResultQuery(query);
          }
        });
    }, 180);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [query, state.pulls]);
  const days = state.settings.stalenessDays;
  const searching = !!query.trim() && resultQuery !== query;
  const slot = new Map(places.rows.map((p, i) => [p.id, i]));
  const byPlace = (list: Pull[]) =>
    [...list].sort((a, b) => (slot.get(a.id) ?? -1) - (slot.get(b.id) ?? -1));
  const rows = (query.trim() ? byPlace(matches) : places.rows).filter(
    (p) =>
      p.status !== 'deleted' &&
      (!jurisdiction || p.target.jurisdiction === jurisdiction) &&
      (!filter ||
        (filter === 'review'
          ? p.needsReview && !p.reviewedAt
          : filter === 'stale'
            ? isStale(p, days)
            : filter === 'changed'
              ? p.changed
              : filter === 'model'
                ? p.isModelText
                : p.isSample)),
  );
  const ticked = picked.filter((id) => live.has(id));
  const openJob = (p: Pull) =>
    state.jobs.find((j) => isOpen(j.status) && sameTarget(j.target, p.target));
  const pullAgain = (p: Pull) =>
    void run('Putting the pull in the queue…', async () => {
      const outcome = await window.codepull.library('refresh', p.id);
      // A job something else queued is never this screen's to undo.
      const jobId = outcome && !outcome.alreadyWaiting ? outcome.jobId : undefined;
      if (jobId) setMine((before) => (before.includes(jobId) ? before : [...before, jobId]));
    });
  const undo = (job: Job) =>
    void run('Taking the pull out of the queue…', () => window.codepull.job('cancel', job.id));
  const shownTicked = rows.filter((p) => ticked.includes(p.id)).length;
  const hiddenTicked = ticked.length - shownTicked;
  useEffect(() => {
    if (tickAll.current) tickAll.current.indeterminate = shownTicked > 0 && shownTicked < rows.length;
  });
  /** Tick or untick one row, or with Shift every row shown between it and the row ticked last. */
  const tick = (id: string, on: boolean, range: boolean) => {
    const shown = rows.map((p) => p.id);
    const from = shown.indexOf(lastTicked.current),
      to = shown.indexOf(id);
    const changed =
      range && from >= 0 && to >= 0 ? shown.slice(Math.min(from, to), Math.max(from, to) + 1) : [id];
    setPicked((before) =>
      on
        ? [...before, ...changed.filter((x) => !before.includes(x))]
        : before.filter((x) => !changed.includes(x)),
    );
    lastTicked.current = id;
  };
  return (
    <>
      <PageTitle
        title="Library"
        subtitle="Every section you have pulled, with its source, pull date and checks."
        action={
          <div className="actions">
            <button
              className="button"
              disabled={!!busy || !state.pulls.length}
              onClick={() =>
                void run('Exporting index…', async () => {
                  if (await window.codepull.exportIndex()) notify('Library index exported.');
                })
              }
            >
              <Download size={14} />
              Export index
            </button>
            <button className="button" disabled={!!busy} onClick={() => setConfirm('prune')}>
              <Scissors size={14} />
              Prune history
            </button>
            <button
              className="button"
              disabled={!!busy}
              title="Pulls you removed, waiting to be put back or deleted"
              onClick={() => setShowTrash(true)}
            >
              <Trash2 size={14} />
              {state.trash.length ? `Trash (${state.trash.length})` : 'Trash'}
            </button>
          </div>
        }
      />
      <div className="panel">
        <div className="filter-bar">
          <label className="search-field">
            <Search size={15} />
            <input
              aria-label="Search the library"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by code, section or words in the text…"
            />
          </label>
          <select
            aria-label="Filter by jurisdiction"
            value={jurisdiction}
            onChange={(e) => setJurisdiction(e.target.value)}
          >
            <option value="">Every jurisdiction</option>
            {Array.from(new Set(state.pulls.map((p) => p.target.jurisdiction)))
              .sort()
              .map((j) => (
                <option key={j} value={j}>
                  {place(j)}
                </option>
              ))}
          </select>
          <select
            aria-label="Filter by status"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          >
            <option value="">Every pull</option>
            <option value="review">Needs review</option>
            <option value="stale">Stale</option>
            <option value="changed">Text changed</option>
            <option value="model">Model text</option>
            <option value="sample">Samples</option>
          </select>
        </div>
        {queryError && query.trim() && <Notice tone="error">{queryError}</Notice>}
        {combined && (
          <div className="combined-banner">
            <Notice>
              <div className="banner-row">
                <span>
                  <strong>Saved {combined.path.split(/[\\/]/).pop()}.</strong>{' '}
                  {plural(combined.sections, 'section')}, {plural(combined.pages, 'page')}, each page
                  checked against its section’s own verified PDF.
                </span>
                <span className="actions">
                  <button
                    className="button"
                    disabled={!!busy}
                    onClick={() => void run('Opening folder…', () => window.codepull.revealCombined())}
                  >
                    <FolderOpen size={14} />
                    Show in folder
                  </button>
                  <button className="icon-button" aria-label="Dismiss" onClick={() => setCombined(null)}>
                    <X size={14} />
                  </button>
                </span>
              </div>
            </Notice>
          </div>
        )}
        {searching ? (
          <Empty icon={Search} title="Searching…" />
        ) : !rows.length ? (
          <Empty icon={LibraryBig} title={state.pulls.length ? 'Nothing matches' : 'Nothing pulled yet'}>
            {state.pulls.length ? (
              'Try other words or change the filters.'
            ) : (
              <>
                Finished pulls are kept here with their checks. The library works without an API key.
                {state.sampleAvailable && (
                  <>
                    <br />
                    <button className="button" disabled={!!busy} onClick={() => void openSample()}>
                      <BookOpen size={14} />
                      Open sample pull
                    </button>
                  </>
                )}
              </>
            )}
          </Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col" className="cell-check">
                    <input
                      ref={tickAll}
                      type="checkbox"
                      aria-label="Tick every pull shown"
                      checked={!!rows.length && shownTicked === rows.length}
                      onChange={(e) => {
                        const on = e.target.checked;
                        const shown = rows.map((p) => p.id);
                        setPicked((before) =>
                          on
                            ? [...before, ...shown.filter((x) => !before.includes(x))]
                            : before.filter((x) => !shown.includes(x)),
                        );
                      }}
                    />
                  </th>
                  <th scope="col">Section</th>
                  <th scope="col">Jurisdiction</th>
                  <th scope="col">Pulled</th>
                  <th scope="col">Status</th>
                  <th scope="col">PDF</th>
                  <th scope="col" className="cell-again">
                    <span className="sr-only">Pull again</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => {
                  const job = openJob(p);
                  return (
                    <tr
                      key={p.id}
                      data-pull={p.id}
                      className={
                        [
                          ticked.includes(p.id) ? 'row-picked' : '',
                          arrived.includes(p.id) ? 'row-fresh' : '',
                        ]
                          .join(' ')
                          .trim() || undefined
                      }
                    >
                      <td className="cell-check">
                        <input
                          type="checkbox"
                          aria-label={
                            'Tick ' + (p.title || p.target.codeId) + ' ' + sectionLabel(p.target)
                          }
                          checked={ticked.includes(p.id)}
                          // Handled on click, which says whether Shift was held.
                          onChange={() => undefined}
                          onClick={(e: MouseEvent<HTMLInputElement>) =>
                            tick(p.id, e.currentTarget.checked, e.shiftKey)
                          }
                        />
                      </td>
                      <td>
                        <button className="plain-title" onClick={() => void openPull(p.id)}>
                          {p.title || p.target.codeId}
                        </button>
                        <small>
                          {sectionLabel(p.target)} · {p.target.edition}
                        </small>
                      </td>
                      <td>{place(p.target.jurisdiction)}</td>
                      <td>{dateTime(p.pulledAt)}</td>
                      <td>
                        <PullBadges pull={p} days={days} />
                      </td>
                      <td>
                        <button
                          disabled={!!busy}
                          className="icon-button"
                          aria-label={'Export PDF for ' + (p.title || p.target.codeId)}
                          onClick={() =>
                            void run('Exporting PDF…', async () => {
                              if (await window.codepull.exportPull(p.id, 'pdf')) notify('PDF exported.');
                            })
                          }
                        >
                          <Download size={16} />
                        </button>
                      </td>
                      <td className="cell-again">
                        <span className="again">
                          <PullAgain
                            pull={p}
                            job={job}
                            mine={!!job && undoable(job, state.jobs, mine)}
                            pullAgain={() => pullAgain(p)}
                            undo={() => job && undo(job)}
                          />
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {ticked.length > 0 && (
        <div className="save-bar library-bar" role="region" aria-label="Ticked pulls">
          <div className="library-bar-count">
            <strong>{plural(ticked.length, 'pull')} ticked</strong>
            <span className="hint">
              {hiddenTicked
                ? hiddenTicked + ' not shown by the search or filters · '
                : ticked.length < 2
                  ? 'Tick at least two to combine them · '
                  : ''}
              Shift-click ticks a range
            </span>
          </div>
          <div className="actions">
            <button className="plain-link" onClick={() => setPicked([])}>
              Clear
            </button>
            <button
              className="button primary"
              disabled={!!busy || ticked.length < 2}
              onClick={() => setCombining(true)}
            >
              <Files size={14} />
              Combine into one PDF…
            </button>
          </div>
        </div>
      )}
      {combining && (
        <CombineDialog
          pulls={ticked.map((id) => live.get(id)!)}
          untick={(ids) => setPicked((before) => before.filter((id) => !ids.includes(id)))}
          close={() => setCombining(false)}
          saved={(result) => {
            setCombining(false);
            setCombined(result);
          }}
        />
      )}
      {confirm === 'prune' && (
        <Confirm
          title="Prune history?"
          label="Prune history"
          close={() => setConfirm(null)}
          action={async () => {
            await window.codepull.library('prune', '');
            notify('Older versions pruned.');
          }}
        >
          For each section, CodePull keeps the newest {state.settings.keepVersions} earlier{' '}
          {state.settings.keepVersions === 1 ? 'version' : 'versions'} and deletes the documents of older
          ones. The current version of every section stays, and the trash is left as it is. This cannot
          be undone.
        </Confirm>
      )}
      {showTrash && <TrashDialog close={() => setShowTrash(false)} />}
    </>
  );
}
/**
 * The trash: pulls the user removed from the library, with their documents still on disk. Each can
 * be put back. Emptying it deletes those documents and nothing else.
 */
function TrashDialog({ close }: { close: () => void }) {
  const { state, busy, run, notify } = useWorkspace();
  const [emptying, setEmptying] = useState(false);
  const [problem, setProblem] = useState('');
  const trash = state.trash;
  const name = (p: TrashedPull) => (p.title || p.target.codeId) + ' ' + sectionLabel(p.target);
  const putBack = (p: TrashedPull) =>
    void run('Putting the pull back…', async () => {
      setProblem('');
      try {
        notify(putBackNotice(await window.codepull.library('putBack', p.id)));
      } catch (e) {
        setProblem(readable(e));
      }
    });
  if (emptying)
    return (
      <Confirm
        title="Empty the trash?"
        label="Empty trash"
        keep="Keep them"
        close={() => setEmptying(false)}
        action={async () => {
          await window.codepull.library('emptyTrash', '');
          notify('Trash emptied.');
        }}
      >
        This deletes the PDF and Word files of the {plural(trash.length, 'pull')} in the trash, and they
        can no longer be put back. Pulls in your library are not touched, and the removed ones stay
        readable in plans and history. This cannot be undone.
      </Confirm>
    );
  return (
    <Modal title="Trash" wide close={close}>
      <div className="stack">
        <p className="hint">
          When you remove a pull from the library, it waits here with its PDF and Word files. Put it back
          if you removed it by mistake. Emptying the trash deletes these files for good; it never touches
          the pulls in your library or files you exported.
        </p>
        {problem && <Notice tone="error">{problem}</Notice>}
        {!trash.length ? (
          <Empty icon={Trash2} title="The trash is empty">
            Nothing has been removed from the library, or the trash was emptied.
          </Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">Section</th>
                  <th scope="col">Jurisdiction</th>
                  <th scope="col">Pulled</th>
                  <th scope="col">Removed</th>
                  <th scope="col" className="cell-action">
                    <span className="sr-only">Put back</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {trash.map((p) => (
                  <tr key={p.id} data-trashed={p.id}>
                    <td>
                      <strong>{p.title || p.target.codeId}</strong>
                      <small>
                        {sectionLabel(p.target)} · {p.target.edition}
                      </small>
                    </td>
                    <td>{p.target.jurisdiction}</td>
                    <td>{dateTime(p.pulledAt)}</td>
                    <td>{dateTime(p.removedAt)}</td>
                    <td className="cell-action">
                      <button
                        className="button"
                        disabled={!!busy}
                        aria-label={'Put back ' + name(p)}
                        onClick={() => putBack(p)}
                      >
                        <Undo2 size={14} />
                        Put back
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="actions">
          <button className="button" onClick={close}>
            Close
          </button>
          <button
            className="button danger"
            disabled={!!busy || !trash.length}
            onClick={() => setEmptying(true)}
          >
            <Trash2 size={14} />
            Empty trash…
          </button>
        </div>
      </div>
    </Modal>
  );
}
export function Viewer({ pull, back }: { pull: PullDetail; back: () => void }) {
  const { state, busy, run, navigate, notify, openPull, startRun } = useWorkspace();
  const [remove, setRemove] = useState(false);
  const [metadata, setMetadata] = useState(true);
  const [selectingBlocks, setSelectingBlocks] = useState(false);
  // The exact identity of each cited section, as the library reads it from the saved text.
  const [cited, setCited] = useState<Map<string, Target>>(new Map());
  const followable = !pull.isSample && pull.target.scope !== 'custom';
  useEffect(() => {
    if (!followable || !pull.references.length) return;
    let active = true;
    void window.codepull
      .knownReferences([
        {
          ...pull.target,
          id: crypto.randomUUID(),
          reason: 'Cross-references of this pull',
          included: true,
          forceRefresh: false,
        },
      ])
      .then(
        (found) => active && setCited(new Map(found.map((r) => [r.target.section, r.target]))),
        () => {},
      );
    return () => {
      active = false;
    };
    // The pull shown never changes while this viewer is mounted.
  }, [followable, pull.id]);
  // A remark from the pull that made this version. It is never printed in a document.
  const note = state.jobs.find((j) => j.pullId === pull.id && j.note)?.note;
  const metadataRows: [string, string][] = [
    ['Jurisdiction', place(pull.target.jurisdiction)],
    ['Code', pull.target.codeId],
    ['Edition', pull.target.edition],
    ['Section', sectionLabel(pull.target)],
    ['Scope', scopeLabel[pull.target.scope]],
    [
      'Text basis',
      pull.target.textBasis === 'model_via_unamended_page'
        ? 'Model code text, read from a page without amendments'
        : pull.isModelText
          ? 'As adopted · this jurisdiction adopts the model text without amendments'
          : 'As adopted by the jurisdiction',
    ],
    ['Pulled', dateTime(pull.pulledAt)],
    ['Source account', pull.accountLabel],
    ['Adoption label on the page', pull.banner || 'None recorded'],
    [
      'Adopting-agency table',
      pull.hasAdoptionTable
        ? 'Captured with this section' +
          (state.settings.includeAdoptionTable ? '' : ' · left out of documents (see Settings)')
        : 'Not captured',
    ],
  ];
  const op = (action: 'review' | 'delete' | 'refresh' | 'reveal' | 'rerender') =>
    void run(action === 'rerender' ? 'Making the documents again…' : 'Updating library…', async () => {
      const outcome = await window.codepull.library(action, pull.id);
      if (action === 'delete') {
        setRemove(false);
        back();
        // Removing the current pull of a section may make its earlier version current again.
        notify(removedNotice(outcome));
      } else if (action === 'refresh') {
        navigate('Pull queue');
        notify('A fresh pull of this section is in the queue.');
      } else if (action !== 'reveal') {
        await openPull(pull.id);
        notify(action === 'review' ? 'Marked as reviewed.' : 'Documents made again and checked.');
      }
    });
  const exportFile = (fmt: 'pdf' | 'docx') =>
    void run('Exporting document…', async () => {
      if (await window.codepull.exportPull(pull.id, fmt))
        notify((fmt === 'pdf' ? 'PDF' : 'Word document') + ' exported.');
    });
  const queuePull = (target: Target) => {
    const account =
      state.accounts.find((a) => a.label === pull.accountLabel) ||
      state.accounts.find((a) => a.isDefault) ||
      state.accounts[0];
    void startRun({
      request: 'Cited by ' + pull.target.codeId + ' § ' + pull.target.section,
      mode: 'quick',
      target,
      accountId: account?.id ?? '',
      forceRefresh: false,
      includeDocx: false,
    }).then((id) => {
      if (id) notify(sectionLabel(target) + ' is in the pull queue.');
    });
  };
  return (
    <>
      <button className="plain-link back-link" onClick={back}>
        <ArrowLeft size={14} />
        Back to library
      </button>
      <PageTitle
        title={(pull.target.scope === 'article' ? 'Article ' : 'Section ') + pull.target.section}
        subtitle={pull.headerLine || pull.title}
        action={<PullBadges pull={pull} days={state.settings.stalenessDays} />}
      />
      <p className="pulled-line">
        Pulled {dateTime(pull.pulledAt)} · {pull.accountLabel}
        {pull.hasAdoptionTable ? ' · adopting-agency table captured' : ''}
      </p>
      {note && (
        <div className="banner">
          <Notice live={false}>
            <strong>Note on this pull:</strong> {note} Notes are never printed in the documents.
          </Notice>
        </div>
      )}
      <div className="viewer-toolbar actions">
        <button className="button primary" disabled={!!busy} onClick={() => exportFile('pdf')}>
          <Download size={14} />
          Export PDF
        </button>
        <button className="button" disabled={!!busy} onClick={() => exportFile('docx')}>
          <FileText size={14} />
          Export Word document
        </button>
        <button className="button" disabled={!!busy} onClick={() => op('reveal')}>
          <FolderOpen size={14} />
          Show files
        </button>
        {pull.target.scope === 'section' && pull.blocks?.some((block) => !block.required) && (
          <button className="button" disabled={!!busy} onClick={() => setSelectingBlocks(true)}>
            <ListChecks size={14} /> Keep only some parts…
          </button>
        )}
        <span className="spacer" />
        <button className="button" aria-pressed={metadata} onClick={() => setMetadata(!metadata)}>
          <Eye size={14} />
          {metadata ? 'Hide' : 'Show'} details
        </button>
      </div>
      <div className={metadata ? 'viewer-layout' : ''}>
        <section className="panel">
          <iframe
            sandbox=""
            title={'Read-only text of section ' + pull.target.section}
            srcDoc={pull.html}
            className="preview-frame"
          />
        </section>
        {metadata && (
          <div className="stack">
            <section className="panel">
              <div className="panel-heading">
                <h2>Source details</h2>
              </div>
              <div className="panel-body stack">
                <dl className="metadata">
                  {metadataRows.map(([label, value]) => (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd>{value || '—'}</dd>
                    </div>
                  ))}
                  {pull.derivedFrom && (
                    <div>
                      <dt>Made from</dt>
                      <dd>
                        <button className="plain-link" onClick={() => void openPull(pull.derivedFrom!)}>
                          Open the whole section <ArrowRight size={12} />
                        </button>
                      </dd>
                    </div>
                  )}
                  <div>
                    <dt>Source page</dt>
                    <dd>
                      {pull.sourceUrl || 'Sample file on this computer'}
                      {pull.sourceUrl.startsWith('https://') && (
                        <button
                          className="plain-link"
                          onClick={() =>
                            void run('Copying address…', async () => {
                              await navigator.clipboard.writeText(pull.sourceUrl);
                              notify('Source page address copied.');
                            })
                          }
                        >
                          <ClipboardCopy size={12} />
                          Copy address
                        </button>
                      )}
                    </dd>
                  </div>
                </dl>
                <details className="details" open>
                  <summary>Checks ({pull.checks.filter((c) => c.status !== 'warning').length})</summary>
                  <VerificationRows rows={pull.checks.filter((c) => c.status === 'warning' && !c.gap)} />
                  <VerificationRows rows={pull.checks.filter((c) => c.status !== 'warning')} />
                </details>
                <details className="details" open={pull.gaps.length > 0}>
                  <summary>Gaps ({pull.gaps.length})</summary>
                  {pull.gaps.length ? (
                    <VerificationRows rows={pull.checks.filter((c) => c.gap)} />
                  ) : (
                    <p className="hint">No gaps recorded.</p>
                  )}
                </details>
                {!!pull.references.length && (
                  <details className="details" open>
                    <summary>Cross-references ({pull.references.length})</summary>
                    <ul className="reference-list" aria-label="Cross-references in the same code">
                      {pull.references.map((section) => {
                        const target: Target = cited.get(section) ?? {
                          ...pull.target,
                          section,
                          scope: section.includes('(') ? 'subsection' : 'section',
                        };
                        const saved = state.pulls.find(
                          (p) => !p.isSample && sameTarget(p.target, target),
                        );
                        const job = state.jobs.find(
                          (j) => isOpen(j.status) && sameTarget(j.target, target),
                        );
                        // A citation of one of this section's own parts needs no pull.
                        const inside = section.startsWith(pull.target.section + '(');
                        return (
                          <li key={section} data-reference={section}>
                            <span className="grow">
                              {sectionLabel(target)}
                              {inside ? (
                                <small>Part of this pull</small>
                              ) : saved ? (
                                <small>In your library · pulled {dateTime(saved.pulledAt)}</small>
                              ) : (
                                job && <small>{jobStatus[job.status].label} in the queue</small>
                              )}
                            </span>
                            {inside ? null : saved ? (
                              <button className="plain-link" onClick={() => void openPull(saved.id)}>
                                Open pull
                                <ArrowRight size={12} />
                              </button>
                            ) : job ? (
                              <button className="plain-link" onClick={() => navigate('Pull queue')}>
                                Open queue
                                <ArrowRight size={12} />
                              </button>
                            ) : (
                              followable && (
                                <button
                                  disabled={!!busy}
                                  className="plain-link"
                                  aria-label={'Queue pull of ' + sectionLabel(target)}
                                  onClick={() => queuePull(target)}
                                >
                                  <Plus size={12} />
                                  Queue pull
                                </button>
                              )
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </details>
                )}
                {!!pull.extractLocators?.length && (
                  <details className="details">
                    <summary>
                      Source-standard pointers ({pull.extractLocators.length}) · not followed
                    </summary>
                    <p className="hint">
                      Bracketed pointers to the standard a passage was taken from. They are listed for
                      you and never pulled.
                    </p>
                    <ul className="list-clean">
                      {pull.extractLocators.map((r) => (
                        <li key={r}>{r}</li>
                      ))}
                    </ul>
                  </details>
                )}
                {!!pull.externalReferences?.length && (
                  <details className="details">
                    <summary>
                      Other standards cited ({pull.externalReferences.length}) · not followed
                    </summary>
                    <p className="hint">
                      CodePull follows cross-references inside the same code only. These are listed for
                      you and never pulled.
                    </p>
                    <ul className="list-clean">
                      {pull.externalReferences.map((r) => (
                        <li key={r}>{r}</li>
                      ))}
                    </ul>
                  </details>
                )}
                {!!pull.versions.length && (
                  <details className="details">
                    <summary>Versions ({pull.versions.length})</summary>
                    <div className="stack-small">
                      {pull.versions.map((v) => (
                        <button key={v.id} className="plain-link" onClick={() => void openPull(v.id)}>
                          <History size={13} />
                          Pulled {dateTime(v.pulledAt)}
                          {v.id === pull.id ? ' · showing' : ''}
                          {v.changed ? ' · text changed' : ''}
                        </button>
                      ))}
                    </div>
                  </details>
                )}
                <div className="actions">
                  {!pull.reviewedAt && (
                    <button className="button" disabled={!!busy} onClick={() => op('review')}>
                      <ShieldCheck size={14} />
                      Mark as reviewed
                    </button>
                  )}
                  {followable && (
                    <button className="button" disabled={!!busy} onClick={() => op('refresh')}>
                      <RefreshCw size={14} />
                      Pull again
                    </button>
                  )}
                  <button className="button" disabled={!!busy} onClick={() => op('rerender')}>
                    <FileText size={14} />
                    Make documents again
                  </button>
                  <button className="button danger" disabled={!!busy} onClick={() => setRemove(true)}>
                    <Trash2 size={14} />
                    Remove
                  </button>
                </div>
              </div>
            </section>
          </div>
        )}
      </div>
      {selectingBlocks && <PartialPullDialog pull={pull} close={() => setSelectingBlocks(false)} />}
      {remove && (
        <Modal title="Move this pull to the trash?" close={() => setRemove(false)}>
          <div className="stack">
            <p className="hint">
              {pull.target.codeId} {sectionLabel(pull.target)} leaves the library. Its PDF and Word files
              stay on disk, and you can put it back from the Library’s Trash until you empty it.
            </p>
            <div className="actions">
              <button className="button" onClick={() => setRemove(false)}>
                Keep pull
              </button>
              <button className="button danger" disabled={!!busy} onClick={() => op('delete')}>
                Move to trash
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}

function PartialPullDialog({ pull, close }: { pull: PullDetail; close: () => void }) {
  const { busy, run, openPull, notify, error } = useWorkspace();
  const blocks = pull.blocks ?? [];
  const [retained, setRetained] = useState(() => new Set(blocks.map((block) => block.id)));
  const [reason, setReason] = useState('');
  const omitted = blocks.length - retained.size;
  const save = () =>
    void run('Checking the partial pull…', async () => {
      const id = await window.codepull.derivePartial(
        pull.id,
        blocks.filter((block) => retained.has(block.id)).map((block) => block.id),
        reason.trim(),
      );
      close();
      await openPull(id);
      notify('Partial pull saved, with a record of what was left out.');
    });
  return (
    <Modal wide title="Keep only some parts" close={close}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <p className="hint">
          Choose what goes into a new, partial pull of § {pull.target.section}. Each part you leave out
          is marked as a gap in the document.
        </p>
        <div className="row-between">
          <strong className="muted">
            {retained.size} of {blocks.length} kept
          </strong>
          <div className="actions">
            <button
              className="plain-link"
              type="button"
              onClick={() => setRetained(new Set(blocks.map((b) => b.id)))}
            >
              Keep everything
            </button>
            <button
              className="plain-link"
              type="button"
              onClick={() => setRetained(new Set(blocks.filter((b) => b.required).map((b) => b.id)))}
            >
              Keep only what is required
            </button>
          </div>
        </div>
        <div className="block-choices">
          {blocks.map((block) => (
            <label key={block.id} className="checkline">
              <input
                type="checkbox"
                disabled={block.required || !!busy}
                checked={retained.has(block.id)}
                onChange={(e) => {
                  const selected = new Set(retained);
                  if (e.target.checked) selected.add(block.id);
                  else selected.delete(block.id);
                  setRetained(selected);
                }}
              />
              <span>
                {block.label || block.id}
                {block.required && <small> · Required</small>}
              </span>
            </label>
          ))}
        </div>
        <label className="field">
          Why these parts are left out
          <input
            required
            maxLength={600}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Kept with the pull, never printed in the document"
          />
        </label>
        {error && <Notice tone="error">{error}</Notice>}
        <div className="row-between">
          <span className="hint">
            {omitted ? omitted + ' left out' : 'Leave out at least one part.'}
          </span>
          <div className="actions">
            <button type="button" className="button" onClick={close}>
              Cancel
            </button>
            <button
              className="button primary"
              type="submit"
              disabled={!!busy || !omitted || !reason.trim()}
            >
              Save partial pull
            </button>
          </div>
        </div>
      </form>
    </Modal>
  );
}

const orderNames: Record<CombineOrder, string> = {
  code: 'By code and section number',
  ticked: 'In the order you ticked them',
  custom: 'Your order',
};
/** Today as the file name gives it: 2026-11-30. */
const today = () => {
  const d = new Date();
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()]
    .map((n) => String(n).padStart(2, '0'))
    .join('-');
};
/**
 * Ticked pulls in one PDF: the order they go in, what would print twice, and a picture of the
 * contents page. The PDF itself is made and checked in the main process.
 */
function CombineDialog({
  pulls,
  untick,
  close,
  saved,
}: {
  /** In the order they were ticked. */
  pulls: Pull[];
  untick: (ids: string[]) => void;
  close: () => void;
  saved: (result: CombineResult) => void;
}) {
  const { state, busy, run, error } = useWorkspace();
  const [preview, setPreview] = useState<(CombinePreview & { order: string }) | null>(null);
  const [problem, setProblem] = useState('');
  const [order, setOrder] = useState<CombineOrder>('code');
  const [custom, setCustom] = useState<string[]>([]);
  const [format, setFormat] = useState<'pdf' | 'folder'>('pdf');
  const [name, setName] = useState('Combined sections ' + today());
  const [dragging, setDragging] = useState('');
  const [dropAt, setDropAt] = useState('');
  const ids = pulls.map((p) => p.id);
  const entries = new Map(preview?.entries.map((e) => [e.pullId, e]));
  const parts = pulls.map((p) => ({ ...p, chapter: entries.get(p.id)?.chapter }));
  const byId = new Map(parts.map((p) => [p.id, p]));
  const ordered =
    order === 'code'
      ? [...parts].sort(codeOrder)
      : order === 'ticked'
        ? parts
        : [...custom.filter((id) => byId.has(id)), ...ids.filter((id) => !custom.includes(id))].map(
            (id) => byId.get(id)!,
          );
  const shown = ordered.map((p) => p.id).join(',');
  // What the contents page will say, and how many pages it takes in the order shown. Its rows are
  // never split across pages, so another order can fill them differently: count again on a change.
  useEffect(() => {
    const list = shown.split(',').filter(Boolean);
    if (list.length < 2) return;
    let active = true;
    const timer = setTimeout(() => {
      void window.codepull.combinePreview(list).then(
        (result) => {
          if (!active) return;
          setPreview({ ...result, order: shown });
          setProblem('');
        },
        (e: unknown) => active && setProblem(readable(e)),
      );
    }, 200);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [shown]);
  const ready = !!preview && ordered.every((p) => entries.has(p.id));
  const counted = preview?.order === shown;
  const contentsPages = preview?.contentsPages ?? 1;
  let next = contentsPages + 1;
  const starts = ordered.map((p) => {
    const start = next;
    next += entries.get(p.id)?.pages ?? 0;
    return start;
  });
  const sectionPages = next - contentsPages - 1;
  const reorder = (moved: string[]) => {
    setCustom(moved);
    setOrder('custom');
  };
  const move = (id: string, by: number) => {
    const list = ordered.map((p) => p.id);
    const at = list.indexOf(id);
    if (at + by < 0 || at + by >= list.length) return;
    [list[at], list[at + by]] = [list[at + by]!, list[at]!];
    reorder(list);
  };
  const drop = (onto: string, after: boolean) => {
    if (!dragging || dragging === onto) return;
    const list = ordered.map((p) => p.id).filter((id) => id !== dragging);
    list.splice(list.indexOf(onto) + (after ? 1 : 0), 0, dragging);
    reorder(list);
  };
  // Pulls whose text another ticked pull already holds, by the pull that holds them.
  const inside = new Map<string, typeof ordered>();
  for (const p of ordered) {
    const outer = containedIn(p, ordered);
    if (outer) inside.set(outer.id, [...(inside.get(outer.id) ?? []), p]);
  }
  const twice = [...inside.values()].flat();
  const days = state.settings.stalenessDays;
  const review = ordered.filter((p) => p.needsReview && !p.reviewedAt);
  const old = ordered.filter((p) => isStale(p, days));
  const jurisdictions = [...new Set(ordered.map((p) => place(p.target.jurisdiction)))];
  const named = (list: Pull[]) => list.map((p) => sectionLabel(p.target)).join(', ');
  const heading = (p: Pull) => entries.get(p.id)?.heading || sectionLabel(p.target);
  const save = () =>
    void run('Combining and checking pages…', async () => {
      const result = await window.codepull.combine({
        pullIds: ordered.map((p) => p.id),
        order,
        format,
        name: name.trim(),
      });
      if (result) saved(result);
    });
  let group = '';
  return (
    <Modal
      className="dialog-combine"
      title={'Combine ' + plural(ordered.length, 'pull') + ' into one PDF'}
      close={close}
    >
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <p className="hint">
          A contents page, then each section’s verified pages, unchanged. Every section keeps its own
          header line and page numbers.
        </p>
        <div className="combine-body">
          <div className="stack combine-main">
            <div className="order-head">
              <label className="inline-field">
                Order
                <select
                  value={order}
                  onChange={(e) => setOrder(e.target.value as CombineOrder)}
                  disabled={!!busy}
                >
                  {(['code', 'ticked', 'custom'] as const).map((value) => (
                    <option key={value} value={value} disabled={value === 'custom' && !custom.length}>
                      {orderNames[value]}
                    </option>
                  ))}
                </select>
              </label>
              {order === 'custom' ? (
                <button type="button" className="plain-link" onClick={() => setOrder('code')}>
                  <ArrowDownUp size={12} />
                  Sort by code and section again
                </button>
              ) : (
                <span className="hint">Drag a row or use its arrows to set your own order.</span>
              )}
            </div>
            {problem && <Notice tone="error">{problem}</Notice>}
            {[...inside].map(([outerId, held]) => {
              const outer = byId.get(outerId)!;
              const one = held.length === 1;
              return (
                <Notice key={outerId} tone="warn">
                  <strong>
                    {held.map((p) => sectionLabel(p.target)).join(' and ')} {one ? 'is' : 'are'} already
                    inside {sectionLabel(outer.target)}
                  </strong>{' '}
                  of the {outer.title || outer.target.codeId}, which is also in this PDF.{' '}
                  {one ? 'Its' : 'Their'} text would print twice.
                  <br />
                  <button
                    type="button"
                    className="plain-link"
                    onClick={() => untick(held.map((p) => p.id))}
                  >
                    <X size={12} />
                    Leave {one ? 'it' : 'them'} out
                  </button>
                </Notice>
              );
            })}
            {!!review.length && (
              <Notice tone="warn">
                {named(review)} {review.length === 1 ? 'still needs' : 'still need'} review.{' '}
                {review.length === 1 ? 'It is' : 'They are'} combined as{' '}
                {review.length === 1 ? 'it is' : 'they are'}, and the record beside the PDF says so.
              </Notice>
            )}
            {!!old.length && (
              <Notice tone="warn">
                {named(old)} {old.length === 1 ? 'was' : 'were'} pulled more than {plural(days, 'day')}{' '}
                ago.
              </Notice>
            )}
            {jurisdictions.length > 1 && (
              <Notice>
                From {jurisdictions.length} jurisdictions ({jurisdictions.join(', ')}). Every section
                prints its own header line, so each page names its code.
              </Notice>
            )}
            {!ready ? (
              <p className="hint">Reading the sections…</p>
            ) : (
              <ol className="combine-list" aria-label="Order in the PDF">
                {ordered.map((p, i) => {
                  const label = sectionLabel(p.target);
                  const code = place(p.target.jurisdiction) + ' · ' + (p.title || p.target.codeId);
                  const head =
                    order === 'code' && code !== group ? (
                      <li className="combine-group" key={'group:' + p.id}>
                        {code}
                      </li>
                    ) : null;
                  group = code;
                  return [
                    head,
                    <li
                      key={p.id}
                      data-pull={p.id}
                      draggable={!busy}
                      className={
                        'combine-row' +
                        (twice.includes(p) ? ' combine-twice' : '') +
                        (dragging === p.id ? ' combine-dragging' : '') +
                        (dropAt === p.id && dragging !== p.id ? ' combine-drop' : '')
                      }
                      onDragStart={(e) => {
                        setDragging(p.id);
                        e.dataTransfer.effectAllowed = 'move';
                        e.dataTransfer.setData('text/plain', p.id);
                      }}
                      onDragOver={(e) => {
                        if (!dragging) return;
                        e.preventDefault();
                        setDropAt(p.id);
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        const box = e.currentTarget.getBoundingClientRect();
                        drop(p.id, e.clientY > box.top + box.height / 2);
                        setDragging('');
                        setDropAt('');
                      }}
                      onDragEnd={() => {
                        setDragging('');
                        setDropAt('');
                      }}
                    >
                      <span className="combine-grip" aria-hidden="true">
                        <GripVertical size={15} />
                      </span>
                      <span className="combine-n">{i + 1}</span>
                      <span className="combine-text">
                        <strong>{heading(p)}</strong>
                        <small>
                          {order === 'code' ? '' : (p.title || p.target.codeId) + ' · '}
                          {plural(entries.get(p.id)?.pages ?? 0, 'page')} · starts on page {starts[i]}
                        </small>
                      </span>
                      <span className="combine-flags">
                        {p.isSample && <Badge value="Sample" tone="plain" />}
                        {p.target.scope === 'custom' && <Badge value="Partial" tone="plain" />}
                        {isStale(p, days) && <Badge value="Stale" tone="warn" />}
                        {p.needsReview && !p.reviewedAt && <Badge value="Needs review" tone="warn" />}
                      </span>
                      <span className="combine-moves">
                        <button
                          type="button"
                          className="icon-button"
                          aria-label={'Move ' + label + ' up'}
                          disabled={!!busy || i === 0}
                          onClick={() => move(p.id, -1)}
                        >
                          <ArrowUp size={15} />
                        </button>
                        <button
                          type="button"
                          className="icon-button"
                          aria-label={'Move ' + label + ' down'}
                          disabled={!!busy || i === ordered.length - 1}
                          onClick={() => move(p.id, 1)}
                        >
                          <ArrowDown size={15} />
                        </button>
                        <button
                          type="button"
                          className="icon-button"
                          aria-label={'Leave ' + label + ' out'}
                          disabled={!!busy}
                          onClick={() => untick([p.id])}
                        >
                          <X size={15} />
                        </button>
                      </span>
                    </li>,
                  ];
                })}
              </ol>
            )}
            <fieldset className="choice-group">
              <legend>Save as</legend>
              <div className="combine-formats">
                {(
                  [
                    [
                      'pdf',
                      'One PDF',
                      'With a .pull.json beside it that records every section’s source, pull date and checksums.',
                    ],
                    [
                      'folder',
                      'A folder',
                      'The combined PDF, each section’s own PDF and Word document, and INDEX.md, laid out like a plan’s bundle.',
                    ],
                  ] as const
                ).map(([value, title, detail]) => (
                  <label key={value} className={'choice' + (format === value ? ' choice-on' : '')}>
                    <input
                      type="radio"
                      name="combine-format"
                      value={value}
                      checked={format === value}
                      onChange={() => setFormat(value)}
                    />
                    <span>
                      <strong>{title}</strong>
                      <small>{detail}</small>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
            <label className="field">
              {format === 'pdf' ? 'File name' : 'Folder name'}
              <input required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
              <span className="hint">
                Only names the {format === 'pdf' ? 'file' : 'folder'}. Nothing you type here is printed
                in the PDF.
              </span>
            </label>
          </div>
          <aside className="combine-side" aria-label="Contents page">
            <span className="combine-side-label">Contents page, as it will print</span>
            <div className="combine-paper" aria-hidden="true">
              <h4>Contents</h4>
              <p>
                Page numbers below count the pages of this file. Each section keeps its own page numbers.
              </p>
              {ready && (
                <table>
                  <tbody>
                    {ordered.map((p, i) => (
                      <tr key={p.id}>
                        <td className="n">{i + 1}</td>
                        <td>
                          {heading(p)}
                          <div className="code">{entries.get(p.id)?.code}</div>
                        </td>
                        <td className="p">{starts[i]}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
            {ready && (
              <dl className="combine-facts">
                <div>
                  <dt>Contents</dt>
                  <dd>{plural(contentsPages, 'page')}</dd>
                </div>
                <div>
                  <dt>Sections</dt>
                  <dd>{plural(sectionPages, 'page')}</dd>
                </div>
                <div>
                  <dt>Bookmarks</dt>
                  <dd>{ordered.length + 1}</dd>
                </div>
              </dl>
            )}
            <p className="hint" role="status">
              {ready && !counted
                ? 'Counting the pages in this order…'
                : 'After saving, every page is compared with the section’s own verified PDF.'}
            </p>
          </aside>
        </div>
        {error && <Notice tone="error">{error}</Notice>}
        <div className="row-between combine-footer">
          <span className="hint">
            <strong>{plural(ordered.length, 'section')}</strong>
            {ready && <> · {plural(contentsPages + sectionPages, 'page')} in all</>}
            {!!twice.length && (
              <>
                {' '}
                · <strong>{plural(twice.length, 'section')}</strong> would print twice
              </>
            )}
          </span>
          <div className="actions">
            <button type="button" className="button" onClick={close}>
              Cancel
            </button>
            <button
              className="button primary"
              type="submit"
              disabled={!!busy || !ready || ordered.length < 2 || !name.trim()}
            >
              <Files size={14} />
              Combine and save…
            </button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
