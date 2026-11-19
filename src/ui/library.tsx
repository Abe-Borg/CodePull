import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  ClipboardCopy,
  Download,
  Eye,
  FileText,
  FolderOpen,
  History,
  LibraryBig,
  ListChecks,
  Plus,
  RefreshCw,
  Scissors,
  Search,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Check, Pull, PullDetail, Target } from '../shared/bridge';
import { Badge, Confirm, dateTime, Empty, Modal, Notice, PageTitle } from './components';
import { useWorkspace } from './context';
import { isOpen, jobStatus, sameTarget, scopeLabel, sectionLabel } from './format';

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
export function LibraryPage() {
  const { state, busy, run, notify, openPull, openSample } = useWorkspace();
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<Pull[]>([]);
  const [queryError, setQueryError] = useState('');
  const [resultQuery, setResultQuery] = useState('');
  const [filter, setFilter] = useState('');
  const [jurisdiction, setJurisdiction] = useState('');
  const [confirm, setConfirm] = useState<'prune' | 'emptyTrash' | null>(null);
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
  const rows = (query.trim() ? matches : state.pulls).filter(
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
            <button className="button" disabled={!!busy} onClick={() => setConfirm('emptyTrash')}>
              <Trash2 size={14} />
              Empty trash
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
                <option key={j}>{j}</option>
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
                  <th scope="col">Section</th>
                  <th scope="col">Jurisdiction</th>
                  <th scope="col">Pulled</th>
                  <th scope="col">Status</th>
                  <th scope="col">PDF</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => (
                  <tr key={p.id}>
                    <td>
                      <button className="plain-title" onClick={() => void openPull(p.id)}>
                        {p.title || p.target.codeId}
                      </button>
                      <small>
                        {sectionLabel(p.target)} · {p.target.edition}
                      </small>
                    </td>
                    <td>{p.target.jurisdiction}</td>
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
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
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
          ones. The current version of every section stays. This cannot be undone.
        </Confirm>
      )}
      {confirm === 'emptyTrash' && (
        <Confirm
          title="Empty the trash?"
          label="Empty trash"
          close={() => setConfirm(null)}
          action={async () => {
            await window.codepull.library('emptyTrash', '');
            notify('Trash emptied.');
          }}
        >
          This deletes the documents of pulls you removed from the library. Their entries stay readable
          in plans and history. This cannot be undone.
        </Confirm>
      )}
    </>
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
    ['Jurisdiction', pull.target.jurisdiction],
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
      await window.codepull.library(action, pull.id);
      if (action === 'delete') {
        setRemove(false);
        back();
        notify('Pull removed from the library.');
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
        <Modal title="Remove this pull?" close={() => setRemove(false)}>
          <div className="stack">
            <p className="hint">
              Remove {pull.target.codeId} {sectionLabel(pull.target)} from the library. Its documents
              stay on disk until you empty the trash.
            </p>
            <div className="actions">
              <button className="button" onClick={() => setRemove(false)}>
                Keep pull
              </button>
              <button className="button danger" disabled={!!busy} onClick={() => op('delete')}>
                Remove pull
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
