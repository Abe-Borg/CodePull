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
  RefreshCw,
  Search,
  ListChecks,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Check, Pull, PullDetail } from '../shared/bridge';
import { Badge, dateTime, Empty, Modal, Notice, PageTitle } from './components';
import { useWorkspace } from './context';

function isStale(p: Pull, days: number) {
  return days > 0 && (Date.now() - Date.parse(p.pulledAt)) / 86400000 > days;
}
function VerificationRows({ rows }: { rows: Check[] }) {
  return (
    <div className="stack-small">
      {rows.map((check) => (
        <div key={check.id}>
          <strong>{check.label}</strong> <Badge value={check.status} />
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
function flags(p: Pull, days: number) {
  return (
    <div className="actions">
      {p.isSample && <Badge value="sample" />}
      {p.target.scope === 'custom' && <Badge value="partial" />}
      {p.isModelText && <Badge value="model text" />}
      {p.changed && <Badge value="text changed" />}
      {isStale(p, days) && <Badge value="stale" />}
      <Badge value={p.reviewedAt ? 'reviewed' : p.needsReview ? 'needs review' : 'verified'} />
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
            setQueryError(e instanceof Error ? e.message : 'Search failed.');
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
  const searching = !!query.trim() && resultQuery !== query;
  const rows = (query.trim() ? matches : state.pulls).filter(
    (p) =>
      p.status !== 'deleted' &&
      (!jurisdiction || p.target.jurisdiction === jurisdiction) &&
      (!filter ||
        (filter === 'review'
          ? p.needsReview && !p.reviewedAt
          : filter === 'stale'
            ? isStale(p, state.settings.stalenessDays)
            : p.isSample)),
  );
  return (
    <>
      <PageTitle
        title="Library"
        subtitle="Search saved sections, review source details and export documents."
        action={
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
        }
      />
      <div className="panel">
        <div className="filter-bar">
          <label className="search-field">
            <Search size={15} />
            <input
              aria-label="Search saved pulls"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search code, section or text…"
            />
          </label>
          <select
            aria-label="Filter by jurisdiction"
            value={jurisdiction}
            onChange={(e) => setJurisdiction(e.target.value)}
          >
            <option value="">All jurisdictions</option>
            {Array.from(new Set(state.pulls.map((p) => p.target.jurisdiction)))
              .sort()
              .map((j) => (
                <option key={j}>{j}</option>
              ))}
          </select>
          <select
            aria-label="Filter library status"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          >
            <option value="">All pulls</option>
            <option value="review">Needs review</option>
            <option value="stale">Stale</option>
            <option value="sample">Samples</option>
          </select>
        </div>
        {queryError && query.trim() && <Notice error>{queryError}</Notice>}
        {searching ? (
          <Empty icon={Search} title="Searching…" />
        ) : !rows.length ? (
          <Empty
            icon={LibraryBig}
            title={state.pulls.length ? 'No matching pulls' : 'Your library is ready'}
          >
            {state.pulls.length ? (
              'Try another search or adjust the filters.'
            ) : (
              <>
                Completed sections are saved here with their verification reports.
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
                  <th>Section</th>
                  <th>Jurisdiction</th>
                  <th>Pull date</th>
                  <th>Status</th>
                  <th>PDF</th>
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
                        § {p.target.section} · {p.target.edition}
                      </small>
                    </td>
                    <td>{p.target.jurisdiction}</td>
                    <td>{dateTime(p.pulledAt)}</td>
                    <td>{flags(p, state.settings.stalenessDays)}</td>
                    <td>
                      <button
                        disabled={!!busy}
                        className="icon-button"
                        aria-label={'Export PDF for ' + p.title}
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
    </>
  );
}
export function Viewer({ pull, back }: { pull: PullDetail; back: () => void }) {
  const { state, busy, run, navigate, notify, openPull, openPlan } = useWorkspace();
  const [remove, setRemove] = useState(false);
  const [metadata, setMetadata] = useState(true);
  const [selectingBlocks, setSelectingBlocks] = useState(false);
  const metadataRows: [string, string][] = [
    ['Jurisdiction', pull.target.jurisdiction],
    ['Code', pull.target.codeId],
    ['Edition', pull.target.edition],
    ['Section', '§ ' + pull.target.section],
    ['Scope', pull.target.scope],
    ['Pull date', dateTime(pull.pulledAt)],
    ['Source account', pull.accountLabel],
    ['Adoption banner', pull.banner || 'No banner recorded'],
  ];
  const op = (action: 'review' | 'delete' | 'refresh' | 'reveal' | 'rerender') =>
    void run(action === 'rerender' ? 'Verifying documents…' : 'Updating library…', async () => {
      await window.codepull.library(action, pull.id);
      if (action === 'delete') {
        setRemove(false);
        back();
        notify('Pull removed from library.');
      } else if (action === 'refresh') {
        navigate('Pull queue');
        notify('Refresh queued.');
      } else if (action !== 'reveal') {
        await openPull(pull.id);
        notify(action === 'review' ? 'Marked reviewed.' : 'Documents regenerated.');
      }
    });
  const exportFile = (fmt: 'pdf' | 'docx') =>
    void run('Exporting document…', async () => {
      if (await window.codepull.exportPull(pull.id, fmt)) notify(fmt.toUpperCase() + ' exported.');
    });
  const draftReference = (section: string) =>
    void run('Drafting referenced section…', async () => {
      const account =
        state.accounts.find((a) => a.label === pull.accountLabel) ||
        state.accounts.find((a) => a.isDefault);
      const target = {
        ...pull.target,
        section,
        scope: section.includes('(') ? ('subsection' as const) : ('section' as const),
      };
      const plan = await window.codepull.draft({
        request: 'Referenced from ' + pull.target.codeId + ' § ' + pull.target.section,
        mode: 'quick',
        target,
        accountId: account?.id ?? '',
        forceRefresh: false,
        includeDocx: false,
      });
      openPlan(plan);
    });
  return (
    <>
      <button className="plain-link back-link" onClick={back}>
        <ArrowLeft size={14} />
        Back to library
      </button>
      <PageTitle
        title={'Section ' + pull.target.section}
        subtitle={pull.headerLine || pull.title}
        action={flags(pull, state.settings.stalenessDays)}
      />
      <div className="viewer-toolbar actions">
        <button className="button primary" disabled={!!busy} onClick={() => exportFile('pdf')}>
          <Download size={14} />
          Export PDF
        </button>
        <button className="button" disabled={!!busy} onClick={() => exportFile('docx')}>
          <FileText size={14} />
          Export DOCX
        </button>
        <button className="button" disabled={!!busy} onClick={() => op('reveal')}>
          <FolderOpen size={14} />
          Reveal files
        </button>
        {pull.target.scope === 'section' && pull.blocks?.some((block) => !block.required) && (
          <button className="button" disabled={!!busy} onClick={() => setSelectingBlocks(true)}>
            <ListChecks size={14} /> Select blocks…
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
            title={'Read-only section ' + pull.target.section}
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
                      <dt>Derived from</dt>
                      <dd>
                        <button className="plain-link" onClick={() => void openPull(pull.derivedFrom!)}>
                          Open original pull <ArrowRight size={12} />
                        </button>
                      </dd>
                    </div>
                  )}
                  <div>
                    <dt>Source</dt>
                    <dd>
                      {pull.sourceUrl || 'Local reference'}
                      {pull.sourceUrl.startsWith('https://') && (
                        <button
                          className="plain-link"
                          onClick={() =>
                            void run('Copying source…', async () => {
                              await navigator.clipboard.writeText(pull.sourceUrl);
                              notify('Source URL copied.');
                            })
                          }
                        >
                          <ClipboardCopy size={12} />
                          Copy URL
                        </button>
                      )}
                    </dd>
                  </div>
                </dl>
                <details className="details" open>
                  <summary>
                    Verification ({pull.checks.filter((c) => c.status !== 'warning').length} checks)
                  </summary>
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
                  <details className="details">
                    <summary>Cross-references ({pull.references.length})</summary>
                    <div className="stack-small">
                      {pull.references.map((r, i) => {
                        const section = r.replace(/^(?:§+\s*|section\s+)/i, '').trim();
                        const usable = /^[a-z]*\d+[a-z]?(?:[.-]\d+[a-z]?)*(?:\([a-z0-9]+\))*$/i.test(
                          section,
                        );
                        return (
                          <div key={i} className="row-between">
                            <span>{r}</span>
                            {usable && pull.target.scope !== 'custom' && (
                              <button
                                disabled={!!busy}
                                className="plain-link"
                                onClick={() => draftReference(section)}
                              >
                                Draft pull
                                <ArrowRight size={12} />
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </details>
                )}
                {!!pull.versions.length && (
                  <details className="details">
                    <summary>Pull history ({pull.versions.length})</summary>
                    <div className="stack-small">
                      {pull.versions.map((v) => (
                        <button key={v.id} className="plain-link" onClick={() => void openPull(v.id)}>
                          <History size={13} />
                          {dateTime(v.pulledAt)}
                        </button>
                      ))}
                    </div>
                  </details>
                )}
                <div className="actions">
                  {!pull.reviewedAt && (
                    <button className="button" disabled={!!busy} onClick={() => op('review')}>
                      <ShieldCheck size={14} />
                      Mark reviewed
                    </button>
                  )}
                  {!pull.isSample && pull.target.scope !== 'custom' && (
                    <button className="button" disabled={!!busy} onClick={() => op('refresh')}>
                      <RefreshCw size={14} />
                      Refresh from site
                    </button>
                  )}
                  <button className="button" disabled={!!busy} onClick={() => op('rerender')}>
                    <FileText size={14} />
                    Re-render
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
              Remove {pull.target.codeId} § {pull.target.section} from the active library.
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
    void run('Verifying partial pull…', async () => {
      const id = await window.codepull.derivePartial(
        pull.id,
        blocks.filter((block) => retained.has(block.id)).map((block) => block.id),
        reason.trim(),
      );
      close();
      await openPull(id);
      notify('Partial pull saved with its omission record.');
    });
  return (
    <Modal wide title="Select blocks to keep" close={close}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <p className="hint">
          Choose the material to include in a new partial pull of § {pull.target.section}. Omitted ranges
          appear as gap markers in the document.
        </p>
        <div className="row-between">
          <strong className="muted">
            {retained.size} of {blocks.length} retained
          </strong>
          <div className="actions">
            <button
              className="plain-link"
              type="button"
              onClick={() => setRetained(new Set(blocks.map((b) => b.id)))}
            >
              Select all
            </button>
            <button
              className="plain-link"
              type="button"
              onClick={() => setRetained(new Set(blocks.filter((b) => b.required).map((b) => b.id)))}
            >
              Clear optional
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
          Reason for omissions
          <input
            required
            maxLength={600}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Explain the requested scope"
          />
        </label>
        {error && <Notice error>{error}</Notice>}
        <div className="row-between">
          <span className="hint">
            {omitted ? omitted + ' omitted' : 'Omit at least one optional block.'}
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
