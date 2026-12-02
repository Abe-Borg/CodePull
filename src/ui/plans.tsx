import {
  ArrowLeft,
  ArrowRight,
  Check,
  Download,
  Edit3,
  Eye,
  FileArchive,
  FileText,
  FolderKanban,
  FolderOpen,
  Plus,
  RefreshCcw,
  RotateCw,
  Save,
  Trash2,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Fact, KnownReference, Plan, PlanItem } from '../shared/bridge';
import { quotedIn } from '../shared/quotes';
import { harvestEstimate } from '../shared/harvest';
import { Badge, Busy, dateTime, Empty, Modal, Notice, PageTitle, ProgressBar } from './components';
import { useWorkspace } from './context';
import {
  basisLabel,
  confidence,
  duration,
  jobStatus,
  originLabel,
  plainReason,
  planKind,
  planStatus,
  plural,
  progress,
  sameTarget,
  scopeLabel,
  sectionLabel,
} from './format';
import { referenceCaps } from './limits';
import { PullReviewDetails } from './pull-review';
import { PlanClaude } from './claude-cost';
import { AccountSelect, blankTarget, SourceUrlField, TargetFields } from './request';
import { RunPanel } from './run';

function ZipBundleButton({ planId }: { planId: string }) {
  const { run, busy, notify } = useWorkspace();
  return (
    <button
      className="button"
      disabled={!!busy}
      onClick={() =>
        void run('Creating ZIP…', async () => {
          if (await window.codepull.zipBundle(planId)) notify('Bundle ZIP saved.');
        })
      }
    >
      <FileArchive size={14} />
      Save ZIP
    </button>
  );
}

/** Render the delivered documents again from their saved captures, into a new bundle beside them. */
function ReissueButton({ planId, onDone }: { planId: string; onDone?: (path: string) => void }) {
  const { run, busy, notify } = useWorkspace();
  return (
    <button
      className="button"
      disabled={!!busy}
      title="Render every document of the last bundle again from its saved capture, with no page loads. Only documents that changed are rebuilt; the delivered bundle stays as it is."
      onClick={() =>
        void run('Reissuing documents…', async () => {
          const path = await window.codepull.reissue(planId);
          onDone?.(path);
          notify('Reissued bundle written to ' + path + '. INDEX.md says which documents changed.');
        })
      }
    >
      <RefreshCcw size={14} />
      Reissue documents
    </button>
  );
}

export function PlansPage() {
  const { state, navigate, openPlan, run, busy } = useWorkspace();
  return (
    <>
      <PageTitle
        title="Project plans"
        subtitle="Review a drafted plan, follow its pulls and export the finished bundle."
        action={
          <button className="button primary" onClick={() => navigate('New request')}>
            <Plus size={15} />
            New request
          </button>
        }
      />
      <div className="panel">
        {!state.plans.length ? (
          <Empty icon={FolderKanban} title="No plans yet">
            Describe a project on the New request page. Claude drafts the plan and you approve it before
            anything is pulled.
          </Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Plan</th>
                  <th>Sections</th>
                  <th>Progress</th>
                  <th>Created</th>
                  <th>Status</th>
                  <th>Bundle</th>
                </tr>
              </thead>
              <tbody>
                {state.plans.map((p) => {
                  const status = planStatus[p.status];
                  const done = progress(state.jobs.filter((j) => j.planId === p.id));
                  return (
                    <tr key={p.id}>
                      <td>
                        <button className="plain-title" onClick={() => openPlan(p)}>
                          {p.title}
                        </button>
                        <small>{planKind(p)}</small>
                      </td>
                      <td>{p.items.filter((i) => i.included).length}</td>
                      <td>
                        {p.status === 'draft'
                          ? 'Waiting for your approval'
                          : `${done.done} of ${done.total} done` +
                            (done.stopped ? ` · ${done.stopped} need attention` : '')}
                      </td>
                      <td>{dateTime(p.createdAt)}</td>
                      <td>
                        <Badge value={status.label} tone={status.tone} />
                      </td>
                      <td>
                        {p.bundlePath ? (
                          <div className="actions">
                            <button
                              disabled={!!busy}
                              className="plain-link"
                              onClick={() =>
                                void run('Opening folder…', () => window.codepull.revealBundle(p.id))
                              }
                            >
                              <FolderOpen size={14} />
                              Show in folder
                            </button>
                            <ZipBundleButton planId={p.id} />
                            <ReissueButton planId={p.id} />
                          </div>
                        ) : (
                          '—'
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}

const clamp = (value: string, limit: { min: number; max: number }) =>
  Math.min(limit.max, Math.max(limit.min, Math.floor(Number(value)) || 0));

const contentsLabel = {
  text: 'To pull',
  reserved: 'Reserved',
  deleted: 'Deleted',
  gap: 'Cannot place',
} as const;
/** A whole-code plan: every chapter the contents list, and what each will become. */
function HarvestSummary({ plan }: { plan: Plan }) {
  const harvest = plan.harvest!;
  const count = (kind: keyof typeof contentsLabel) =>
    harvest.chapters.filter((c) => c.contents === kind && !c.unlinked).length;
  const unhosted = harvest.chapters.filter((c) => c.unlinked).length;
  return (
    <section className="panel" aria-label="Whole code">
      <div className="panel-heading">
        <h2>Whole code</h2>
      </div>
      <div className="panel-body stack-small">
        <p>
          The contents of {harvest.codeId} ({harvest.edition}) list{' '}
          {plural(harvest.chapters.length, 'chapter')} and appendices: {count('text')} to pull, one PDF
          each, in order; {count('reserved')} reserved, which get no document
          {count('deleted')
            ? `; ${count('deleted')} struck through as deleted from the code this jurisdiction adopted, which get no document and are not loaded`
            : ''}
          {count('gap') ? `; ${count('gap')} that CodePull cannot place` : ''}
          {unhosted
            ? `; ${unhosted} listed with no page, which the site does not host and which stay gaps`
            : ''}
          . Read {dateTime(harvest.readAt)}.
        </p>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>Chapter</th>
                <th>From the contents</th>
              </tr>
            </thead>
            <tbody>
              {harvest.chapters.map((c, i) => (
                <tr key={c.url + i}>
                  <td>{i + 1}</td>
                  <td>{c.title}</td>
                  <td>
                    <Badge
                      value={c.unlinked ? 'Not hosted' : contentsLabel[c.contents]}
                      tone={
                        c.contents === 'text'
                          ? 'good'
                          : c.contents === 'reserved' || c.contents === 'deleted'
                            ? 'plain'
                            : 'warn'
                      }
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}

export function PlanReview({ initial, back }: { initial: Plan; back: () => void }) {
  const { state, busy, run, notify, navigate, openPull } = useWorkspace();
  const [plan, setPlan] = useState<Plan>(initial);
  const [editItem, setEdit] = useState<PlanItem | null>(null);
  const [answers, setAnswers] = useState('');
  const [replanId, setReplanId] = useState('');
  // The facts as last drafted, to tell Claude which ones the user corrected.
  const drafted = useRef(new Map(initial.facts.map((f) => [f.id, f.value])));
  const handled = useRef('');
  const patch = (changes: Partial<Plan>) => setPlan((p) => ({ ...p, ...changes }));
  const isDraft = plan.status === 'draft';
  const project = plan.mode === 'project';
  const projectReview = isDraft && project;

  // An approved plan keeps changing while the queue works: follow the stored copy.
  const stored = state.plans.find((p) => p.id === plan.id);
  useEffect(() => {
    if (stored && stored.status !== 'draft') setPlan(stored);
  }, [stored]);

  const replanRun = replanId ? state.runs.find((r) => r.id === replanId) : undefined;
  const replanning =
    !!replanRun && (replanRun.status === 'running' || replanRun.status === 'awaiting_user');
  const replanStatus = replanRun?.status;
  useEffect(() => {
    if (!replanRun || replanning || handled.current === replanRun.id) return;
    handled.current = replanRun.id;
    // A run that drafted nothing leaves the plan as it is; its own summary says why.
    if (replanStatus !== 'complete' || !replanRun.planId) return;
    const revised = state.plans.find((p) => p.id === replanRun.planId);
    if (!revised) return;
    setPlan(revised);
    drafted.current = new Map(revised.facts.map((f) => [f.id, f.value]));
    setAnswers('');
    notify('Plan revised. Review it before you approve.');
    // Only the end of the run matters here, so the plans and the run are read as they are then.
  }, [replanStatus, replanning]);

  const [preview, setPreview] = useState<{
    items: PlanItem[];
    references: KnownReference[];
    error?: string;
  } | null>(null);
  const [previewAttempt, setPreviewAttempt] = useState(0);
  useEffect(() => {
    if (!projectReview) return;
    let active = true;
    const items = plan.items;
    void window.codepull
      .knownReferences(items)
      .then((references) => {
        if (!active) return;
        setPreview({ items, references });
        if (references.length)
          setPlan((current) => {
            if (current.items !== items) return current;
            const keys = new Set(current.reviewedReferenceKeys);
            const previousSize = keys.size;
            references.forEach((r) => keys.add(r.key));
            return keys.size === previousSize
              ? current
              : { ...current, reviewedReferenceKeys: [...keys] };
          });
      })
      .catch(() => {
        if (active)
          setPreview({
            items,
            references: [],
            error: 'The saved sections could not be read for cross-references.',
          });
      });
    return () => {
      active = false;
    };
  }, [projectReview, plan.items, previewAttempt]);
  const previewReady = !projectReview || (preview?.items === plan.items && !preview.error);

  // What applies when a plan carries no cap is decided by the queue; show the same numbers.
  const depth = plan.maxXrefDepth ?? referenceCaps.maxXrefDepth.initial;
  const total = plan.maxXrefTotal ?? referenceCaps.maxXrefTotal.initial;
  const perSection = plan.maxXrefPerParent ?? referenceCaps.maxXrefPerParent.initial;
  const follows = project && depth > 0 && total > 0 && perSection > 0;
  const effective = (): Plan =>
    project ? { ...plan, maxXrefDepth: depth, maxXrefTotal: total, maxXrefPerParent: perSection } : plan;

  const included = plan.items.filter((i) => i.included);
  const visibleItems = isDraft ? plan.items : included;
  const libraryMatch = (i: PlanItem) =>
    state.pulls.find(
      (p) =>
        !p.isSample &&
        sameTarget(i, p.target) &&
        (i.textBasis !== 'model_via_unamended_page' || p.isModelText) &&
        (!state.settings.autoRefreshStale ||
          !state.settings.stalenessDays ||
          Date.now() - Date.parse(p.pulledAt) <= state.settings.stalenessDays * 86400000),
    );
  const jobs = state.jobs.filter((j) => j.planId === plan.id);
  const planJobs = new Map(jobs.map((j) => [j.itemId, j]));
  const fromLibrary = included.filter((i) => !i.forceRefresh && libraryMatch(i)).length;
  const toBrowse = included.length - fromLibrary;
  const pace = state.settings.pacing;
  const perLoad = pace.minDelaySec + pace.jitterSec / 2;
  // The hourly and daily limits apply on top of the delay between page loads.
  const estimate = harvestEstimate(toBrowse, pace);
  const unit = plan.harvest ? 'chapter' : 'section';
  const done = progress(jobs);
  const uncertain = plan.facts.filter((f) => f.confidence !== 'stated').length;
  const factLabels = new Map(plan.facts.map((f) => [f.id, f.label]));

  const updateFact = (index: number, changes: Partial<Fact>) =>
    patch({ facts: plan.facts.map((f, i) => (i === index ? { ...f, ...changes } : f)) });
  function replan() {
    void run('Starting the re-plan…', async () => {
      const saved = await window.codepull.savePlan(effective());
      setPlan(saved);
      const corrected = saved.facts.filter(
        (f) => f.value.trim() && drafted.current.get(f.id) !== f.value,
      );
      const request = [
        saved.request,
        corrected.length
          ? 'Corrections from me:\n' + corrected.map((f) => f.label + ': ' + f.value).join('\n')
          : '',
        answers.trim() ? 'More from me:\n' + answers.trim() : '',
      ]
        .filter(Boolean)
        .join('\n\n');
      handled.current = '';
      setReplanId(
        await window.codepull.startRun({
          mode: 'project',
          request,
          accountId: saved.accountId,
          includeDocx: saved.includeDocx,
          forceRefresh: saved.items.length > 0 && saved.items.every((i) => i.forceRefresh),
          previousPlanId: saved.id,
        }),
      );
    });
  }
  const status = planStatus[plan.status];
  return (
    <div className="stack">
      <div>
        <button className="plain-link back-link" onClick={back}>
          <ArrowLeft size={14} />
          All plans
        </button>
        <PageTitle
          title={isDraft ? 'Review plan' : 'Plan details'}
          subtitle={plan.request.length > 220 ? plan.request.slice(0, 220) + '…' : plan.request}
          action={<Badge value={status.label} tone={status.tone} />}
        />
      </div>
      {plan.harvest && <HarvestSummary plan={plan} />}
      {replanRun && (
        <div className="stack-small">
          <RunPanel run={replanRun} planLink={false} />
          {!replanning && (
            <button className="plain-link" onClick={() => setReplanId('')}>
              Hide the re-plan progress
            </button>
          )}
        </div>
      )}
      {!isDraft && done.total > 0 && (
        <section className="panel" aria-label="Plan progress">
          <div className="panel-body stack-small">
            <div className="row-between">
              <strong role="status">
                {done.done} of {done.total} done
                {done.stopped ? ` · ${done.stopped} need attention` : ''}
              </strong>
              <button className="plain-link" onClick={() => navigate('Pull queue')}>
                Open queue <ArrowRight size={12} />
              </button>
            </div>
            <ProgressBar {...done} label={'Progress of ' + plan.title} />
          </div>
        </section>
      )}
      <fieldset className="plain-fieldset stack" disabled={replanning}>
        <div className="panel">
          <div className="panel-body stack">
            <div className="grid-two">
              <label className="field">
                Plan title
                <input
                  required
                  disabled={!isDraft}
                  value={plan.title}
                  onChange={(e) => patch({ title: e.target.value })}
                />
              </label>
              {isDraft ? (
                <AccountSelect value={plan.accountId} change={(accountId) => patch({ accountId })} />
              ) : (
                <div className="field">
                  Source account
                  <span>{state.accounts.find((a) => a.id === plan.accountId)?.label || '—'}</span>
                </div>
              )}
            </div>
            <label className="checkline">
              <input
                disabled={!isDraft}
                type="checkbox"
                checked={plan.includeDocx}
                onChange={(e) => patch({ includeDocx: e.target.checked })}
              />
              Make a Word document as well as the PDF
            </label>
          </div>
        </div>
        {plan.facts.length > 0 && (
          <section className="panel" aria-label="Project facts">
            <div className="panel-heading">
              <h2>
                Project facts <span className="count">{plan.facts.length}</span>
              </h2>
            </div>
            <div className="panel-body stack-small">
              <p className="hint">
                {isDraft
                  ? 'Claude read these from your notes, and the plan below follows from them. Correct anything that is wrong, fill in what you know, then choose Re-plan.'
                  : 'The facts this plan was drafted from.'}
              </p>
              {isDraft && uncertain > 0 && (
                <Notice tone="warn" live={false}>
                  {uncertain === 1
                    ? '1 fact is inferred or unknown.'
                    : uncertain + ' facts are inferred or unknown.'}{' '}
                  Check {uncertain === 1 ? 'it' : 'them'} before you approve.
                </Notice>
              )}
            </div>
            <div className="table-wrap">
              <table className="facts-table">
                <thead>
                  <tr>
                    <th scope="col">Fact</th>
                    <th scope="col">Value</th>
                    <th scope="col">Basis</th>
                    <th scope="col">Your words</th>
                  </tr>
                </thead>
                <tbody>
                  {plan.facts.map((f, index) => {
                    const basis = confidence[f.confidence];
                    return (
                      <tr
                        key={f.id}
                        data-confidence={f.confidence}
                        className={f.confidence === 'stated' ? '' : 'row-attention'}
                      >
                        <th scope="row">{f.label}</th>
                        <td>
                          {isDraft ? (
                            <input
                              aria-label={'Value for ' + f.label}
                              value={f.value}
                              placeholder={f.confidence === 'unknown' ? 'Not in your notes' : ''}
                              onChange={(e) =>
                                // A value the user types is the user's own statement.
                                updateFact(index, { value: e.target.value, confidence: 'stated' })
                              }
                            />
                          ) : (
                            f.value || '—'
                          )}
                        </td>
                        <td>
                          <div className="stack-small">
                            {isDraft ? (
                              <select
                                aria-label={'Basis for ' + f.label}
                                value={f.confidence}
                                onChange={(e) =>
                                  updateFact(index, {
                                    confidence: e.target.value as Fact['confidence'],
                                  })
                                }
                              >
                                <option value="stated">Stated</option>
                                <option value="inferred">Inferred</option>
                                <option value="unknown">Unknown</option>
                              </select>
                            ) : (
                              <Badge value={basis.label} tone={basis.tone} />
                            )}
                            {f.confidence !== 'stated' && (
                              <small className="basis-hint">
                                {isDraft && <Badge value={basis.label} tone={basis.tone} />} {basis.hint}
                              </small>
                            )}
                          </div>
                        </td>
                        <td>
                          {!f.quote ? (
                            <span className="muted">Not quoted from your notes</span>
                          ) : quotedIn(plan.request, f.quote) ? (
                            <q>{f.quote}</q>
                          ) : (
                            <span className="muted">
                              Claude gave “{f.quote}”, which is not in your notes
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        )}
        {(!!plan.questions.length || projectReview) && (
          <section className="panel" aria-label="More for Claude">
            <div className="panel-body stack-small">
              {!!plan.questions.length && (
                <>
                  <h3>Open questions</h3>
                  <ul className="list-clean">
                    {plan.questions.map((q, i) => (
                      <li key={i}>{q}</li>
                    ))}
                  </ul>
                </>
              )}
              {isDraft && (
                <label className="field">
                  Anything to add before a re-plan
                  <textarea
                    value={answers}
                    onChange={(e) => setAnswers(e.target.value)}
                    placeholder="Answers, missing details or sections you expected to see. Sent to the Anthropic API with your notes when you choose Re-plan."
                  />
                </label>
              )}
            </div>
          </section>
        )}
        {projectReview && !previewReady && (
          <Notice tone={preview?.error && preview.items === plan.items ? 'error' : 'info'}>
            {preview?.error && preview.items === plan.items ? (
              <>
                {preview.error}{' '}
                <button className="plain-link" onClick={() => setPreviewAttempt((n) => n + 1)}>
                  Try again
                </button>
              </>
            ) : (
              'Checking saved sections for cross-references…'
            )}
          </Notice>
        )}
        {projectReview && previewReady && !!preview?.references.length && (
          <section className="panel">
            <div className="panel-heading">
              <h2>Cross-references in saved sections</h2>
            </div>
            <div className="panel-body stack-small">
              <p className="hint">
                Sections in this plan that are already in your library cite these. Tick one to add it to
                the plan.
              </p>
              {preview.references.map(({ key, target, fromSection }) => {
                const existing = plan.items.find((i) => sameTarget(i, target));
                return (
                  <label className="checkline" key={key}>
                    <input
                      type="checkbox"
                      checked={!!existing?.included}
                      disabled={!!busy}
                      onChange={(e) => {
                        const on = e.target.checked;
                        patch({
                          items: existing
                            ? plan.items.map((i) => (i.id === existing.id ? { ...i, included: on } : i))
                            : [
                                ...plan.items,
                                {
                                  ...target,
                                  id: crypto.randomUUID(),
                                  included: on,
                                  forceRefresh: false,
                                  reason: 'Referenced by § ' + fromSection + '.',
                                  origin: 'xref',
                                },
                              ],
                        });
                      }}
                    />
                    {sectionLabel(target)} · {target.codeId} · cited by § {fromSection}
                  </label>
                );
              })}
            </div>
          </section>
        )}
        <div className="panel">
          <div className="panel-heading">
            <h2>
              Sections to pull <span className="count">{included.length}</span>
            </h2>
            {isDraft && (
              <button
                className="button"
                onClick={() => {
                  const like = plan.items[0];
                  setEdit({
                    ...blankTarget(),
                    ...(like
                      ? {
                          jurisdiction: like.jurisdiction,
                          codeId: like.codeId,
                          edition: like.edition,
                        }
                      : {}),
                    id: crypto.randomUUID(),
                    included: true,
                    forceRefresh: false,
                    reason: '',
                    origin: 'user',
                  });
                }}
              >
                <Plus size={14} />
                Add section
              </button>
            )}
          </div>
          {!visibleItems.length ? (
            <Empty icon={FileText} title="No sections yet">
              Add a section yourself, or add detail above and choose Re-plan.
            </Empty>
          ) : (
            <div className="table-wrap">
              <table className="items-table">
                <thead>
                  <tr>
                    {isDraft && <th scope="col">Include</th>}
                    <th scope="col">Section</th>
                    <th scope="col">Code</th>
                    <th scope="col">Edition</th>
                    <th scope="col">Jurisdiction</th>
                    <th scope="col">Scope</th>
                    <th scope="col">Why</th>
                    <th scope="col">Library</th>
                    <th scope="col">Text basis</th>
                    {isDraft && (
                      <th scope="col">
                        <span className="sr-only">Change</span>
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {visibleItems.map((i) => {
                    const job = planJobs.get(i.id);
                    const saved = isDraft ? libraryMatch(i) : undefined;
                    const facts = (i.factIds ?? []).flatMap((id) => factLabels.get(id) ?? []);
                    const progressLabel = job && jobStatus[job.status];
                    return (
                      <tr key={i.id} className={i.included ? '' : 'row-off'}>
                        {isDraft && (
                          <td>
                            <input
                              type="checkbox"
                              aria-label={'Include ' + i.codeId + ' ' + sectionLabel(i)}
                              checked={i.included}
                              onChange={(e) =>
                                patch({
                                  items: plan.items.map((x) =>
                                    x.id === i.id ? { ...x, included: e.target.checked } : x,
                                  ),
                                })
                              }
                            />
                          </td>
                        )}
                        <td>
                          <span className="section-number">{sectionLabel(i)}</span>
                        </td>
                        <td className="wrap">{i.codeId || 'Code needed'}</td>
                        <td>{i.edition}</td>
                        <td>{i.jurisdiction}</td>
                        <td>{scopeLabel[i.scope]}</td>
                        <td className="cell-reason">
                          {plainReason(i.reason)}
                          <small>
                            {i.origin ? originLabel[i.origin] : 'Added by you'}
                            {facts.length ? ': ' + facts.join(', ') : ''}
                          </small>
                        </td>
                        <td>
                          {isDraft ? (
                            i.forceRefresh ? (
                              <>
                                <Badge value="Will be pulled again" tone="plain" />
                                {saved && <small>Saved copy pulled {dateTime(saved.pulledAt)}</small>}
                              </>
                            ) : saved ? (
                              <>
                                <Badge value="In library" tone="good" />
                                <small>Pulled {dateTime(saved.pulledAt)}</small>
                                <PullReviewDetails key={saved.id} pull={saved} />
                              </>
                            ) : (
                              <Badge value="Will be pulled" tone="plain" />
                            )
                          ) : job && progressLabel ? (
                            <>
                              <span role="status">
                                <Badge value={progressLabel.label} tone={progressLabel.tone} />
                              </span>
                              <small>{job.detail}</small>
                              {job.pull && (
                                <>
                                  <button
                                    className="plain-link"
                                    onClick={() => void openPull(job.pull!.id)}
                                  >
                                    <Eye size={12} />
                                    Open pull
                                  </button>
                                  <PullReviewDetails key={job.pull.id} pull={job.pull} />
                                </>
                              )}
                            </>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td>
                          <Badge
                            value={basisLabel[i.textBasis]}
                            tone={i.textBasis === 'model_via_unamended_page' ? 'info' : 'plain'}
                          />
                        </td>
                        {isDraft && (
                          <td>
                            <div className="actions">
                              <button
                                className="icon-button"
                                aria-label={'Edit ' + sectionLabel(i)}
                                onClick={() => setEdit({ ...i })}
                              >
                                <Edit3 size={15} />
                              </button>
                              <button
                                className="icon-button danger"
                                aria-label={'Remove ' + sectionLabel(i)}
                                onClick={() => patch({ items: plan.items.filter((x) => x.id !== i.id) })}
                              >
                                <Trash2 size={14} />
                              </button>
                            </div>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
        {project && (
          <section className="panel" aria-label="Cross-references">
            <div className="panel-heading">
              <h2>Cross-references</h2>
            </div>
            <div className="panel-body stack-small">
              <p className="hint">
                A pulled section often cites others in the same code. CodePull can add those to this plan
                by itself, within these limits. Set the first number to 0 to add none. References to
                other standards are listed in each pull and never followed.
              </p>
              <div className="grid-three">
                <label className="field">
                  Levels to follow
                  <input
                    type="number"
                    name="maxXrefDepth"
                    min={referenceCaps.maxXrefDepth.min}
                    max={referenceCaps.maxXrefDepth.max}
                    disabled={!isDraft}
                    value={depth}
                    onChange={(e) =>
                      patch({ maxXrefDepth: clamp(e.target.value, referenceCaps.maxXrefDepth) })
                    }
                  />
                  <small>0 to 2. One level means sections cited by your sections.</small>
                </label>
                <label className="field">
                  Most sections added in all
                  <input
                    type="number"
                    name="maxXrefTotal"
                    min={referenceCaps.maxXrefTotal.min}
                    max={referenceCaps.maxXrefTotal.max}
                    disabled={!isDraft}
                    value={total}
                    onChange={(e) =>
                      patch({ maxXrefTotal: clamp(e.target.value, referenceCaps.maxXrefTotal) })
                    }
                  />
                  <small>0 to 40 for the whole plan.</small>
                </label>
                <label className="field">
                  Most added from one section
                  <input
                    type="number"
                    name="maxXrefPerParent"
                    min={referenceCaps.maxXrefPerParent.min}
                    max={referenceCaps.maxXrefPerParent.max}
                    disabled={!isDraft}
                    value={perSection}
                    onChange={(e) =>
                      patch({
                        maxXrefPerParent: clamp(e.target.value, referenceCaps.maxXrefPerParent),
                      })
                    }
                  />
                  <small>0 to 10.</small>
                </label>
              </div>
            </div>
          </section>
        )}
        <div className="panel">
          <div className="form-footer">
            <div className="hint estimate" role="status">
              {isDraft ? (
                <>
                  <strong>
                    {plural(included.length, unit)} selected · {fromLibrary} already in your library
                  </strong>
                  <br />
                  {!toBrowse
                    ? 'Nothing needs a page load.'
                    : `${plural(toBrowse, unit)} will be read from UpCodes: about ${duration(estimate.seconds)} at your pacing, one page load about every ${Math.round(perLoad)} seconds` +
                      (estimate.hourBound ? `, and no more than ${pace.maxPerHour} an hour.` : '.') +
                      (estimate.days > 1
                        ? ` It runs over ${estimate.days} days: at most ${pace.maxPerDay} page loads a day.`
                        : '')}
                  {project && (
                    <>
                      <br />
                      {follows
                        ? `Cross-references can add up to ${total} more, about ${duration(total * perLoad)} more at most.`
                        : 'Only the selected sections are pulled.'}
                    </>
                  )}
                  <br />
                  <PlanClaude plan={plan} jobs={jobs} pulls={toBrowse} unit={unit} />
                </>
              ) : (
                <>
                  {plural(included.length, 'section')} ·{' '}
                  {jobs.filter((j) => j.fromCache && j.pull).length} served from your library
                  <br />
                  <PlanClaude plan={plan} jobs={jobs} pulls={0} unit={unit} />
                </>
              )}
            </div>
            {isDraft ? (
              <div className="actions">
                <button
                  className="button"
                  disabled={!!busy}
                  onClick={() =>
                    void run('Saving draft…', async () => {
                      setPlan(await window.codepull.savePlan(effective()));
                      notify('Draft saved.');
                    })
                  }
                >
                  <Save size={14} />
                  Save draft
                </button>
                {project && (
                  <button
                    className="button"
                    disabled={!!busy || !state.hasKey}
                    title={
                      state.hasKey
                        ? 'Claude drafts the plan again from your notes and corrected facts'
                        : 'Add an Anthropic API key in Settings to re-plan'
                    }
                    onClick={replan}
                  >
                    <RotateCw size={14} />
                    Re-plan
                  </button>
                )}
                <button
                  className="button primary"
                  disabled={
                    !!busy || !previewReady || !included.length || !plan.title.trim() || !plan.accountId
                  }
                  onClick={() =>
                    void run('Approving plan…', async () => {
                      await window.codepull.approve(effective());
                      notify('Plan approved. Its pulls are running in the queue.');
                      navigate('Pull queue');
                    })
                  }
                >
                  {busy === 'Approving plan…' ? (
                    <Busy label={busy} />
                  ) : (
                    <>
                      <Check size={15} />
                      Approve &amp; run
                    </>
                  )}
                </button>
              </div>
            ) : (
              <div className="actions">
                <button className="button" onClick={() => navigate('Pull queue')}>
                  Open queue
                  <ArrowRight size={14} />
                </button>
                <button
                  className="button primary"
                  disabled={!!busy}
                  onClick={() =>
                    void run('Exporting bundle…', async () => {
                      const path = await window.codepull.bundle(plan.id);
                      if (path) {
                        patch({ bundlePath: path });
                        notify('Bundle exported to ' + path);
                      }
                    })
                  }
                >
                  <Download size={14} />
                  Export bundle
                </button>
                {plan.bundlePath && (
                  <>
                    <button
                      className="button"
                      disabled={!!busy}
                      onClick={() =>
                        void run('Opening folder…', () => window.codepull.revealBundle(plan.id))
                      }
                    >
                      <FolderOpen size={14} />
                      Show in folder
                    </button>
                    <ZipBundleButton planId={plan.id} />
                    <ReissueButton planId={plan.id} onDone={(path) => patch({ bundlePath: path })} />
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </fieldset>
      {isDraft && !plan.accountId && (
        <Notice tone="warn">
          Choose a source account before you approve.{' '}
          <button className="plain-link" onClick={() => navigate('Accounts')}>
            Open accounts <ArrowRight size={12} />
          </button>
        </Notice>
      )}
      {editItem && (
        <Modal
          wide
          title={plan.items.some((x) => x.id === editItem.id) ? 'Edit section' : 'Add section'}
          close={() => setEdit(null)}
        >
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              const item: PlanItem = {
                ...editItem,
                jurisdiction: editItem.jurisdiction.trim().toLowerCase(),
                codeId: editItem.codeId.trim().toLowerCase(),
                section: editItem.section.trim(),
                reason: editItem.reason.trim(),
              };
              patch({
                items: plan.items.some((x) => x.id === item.id)
                  ? plan.items.map((x) => (x.id === item.id ? item : x))
                  : [...plan.items, item],
              });
              setEdit(null);
            }}
          >
            <TargetFields
              value={editItem}
              change={(v) => setEdit({ ...editItem, ...v })}
              accountId={plan.accountId}
            />
            <SourceUrlField
              value={editItem.sourceUrl || ''}
              change={(url) => setEdit({ ...editItem, sourceUrl: url || undefined })}
            />
            <label className="field">
              Why this section
              <input
                required
                maxLength={200}
                value={editItem.reason}
                onChange={(e) => setEdit({ ...editItem, reason: e.target.value })}
                placeholder="Kept with the plan and written to the bundle index"
              />
            </label>
            <label className="checkline">
              <input
                type="checkbox"
                checked={editItem.forceRefresh}
                onChange={(e) => setEdit({ ...editItem, forceRefresh: e.target.checked })}
              />
              Pull again even if it is already in the library
            </label>
            <div className="actions">
              <button className="button" type="button" onClick={() => setEdit(null)}>
                Cancel
              </button>
              <button className="button primary" type="submit">
                {plan.items.some((x) => x.id === editItem.id) ? 'Apply changes' : 'Add to plan'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
