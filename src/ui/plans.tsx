import {
  ArrowLeft,
  ArrowRight,
  Check,
  Download,
  Edit3,
  FileText,
  FileArchive,
  FolderKanban,
  FolderOpen,
  Plus,
  RotateCw,
  Save,
  Trash2,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Fact, KnownReference, Plan, PlanItem, Target } from '../shared/bridge';
import { Badge, Busy, dateTime, Empty, Modal, Notice, PageTitle } from './components';
import { useWorkspace } from './context';
import { AccountSelect, blankTarget, SourceUrlField, TargetFields } from './request';
import { PullReviewDetails } from './pull-review';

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

function sameTarget(a: Target, b: Target) {
  return (
    a.codeId === b.codeId &&
    a.edition === b.edition &&
    a.jurisdiction === b.jurisdiction &&
    a.section === b.section &&
    a.scope === b.scope &&
    (a.scope !== 'custom' || JSON.stringify(a.selection) === JSON.stringify(b.selection))
  );
}
export function PlansPage() {
  const { state, navigate, openPlan, run, busy } = useWorkspace();
  return (
    <>
      <PageTitle
        title="Project plans"
        subtitle="Review draft targets and export project bundles."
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
            Create a request to review its section targets and source account.
          </Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Plan</th>
                  <th>Targets</th>
                  <th>Created</th>
                  <th>Status</th>
                  <th>Bundle</th>
                </tr>
              </thead>
              <tbody>
                {state.plans.map((p) => (
                  <tr key={p.id}>
                    <td>
                      <button className="plain-title" onClick={() => openPlan(p)}>
                        {p.title}
                      </button>
                      <small>{p.mode === 'quick' ? 'Quick pull' : 'Project plan'}</small>
                    </td>
                    <td>{p.items.filter((i) => i.included).length}</td>
                    <td>{dateTime(p.createdAt)}</td>
                    <td>
                      <Badge value={p.status} />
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
                            Reveal
                          </button>
                          <ZipBundleButton planId={p.id} />
                        </div>
                      ) : (
                        '—'
                      )}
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
export function PlanReview({ initial, back }: { initial: Plan; back: () => void }) {
  const { state, busy, run, draft, notify, navigate, openPlan } = useWorkspace();
  const [plan, setPlan] = useState<Plan>(initial);
  const [editItem, setEdit] = useState<PlanItem | null>(null);
  const [answers, setAnswers] = useState('');
  const [editingFacts, setEditingFacts] = useState(false);
  const patch = (changes: Partial<Plan>) => setPlan((p) => ({ ...p, ...changes }));
  const isDraft = plan.status === 'draft';
  const projectReview = isDraft && plan.mode === 'project';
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
          setPreview({ items, references: [], error: 'Unable to read references from the library.' });
      });
    return () => {
      active = false;
    };
  }, [projectReview, plan.items, previewAttempt]);
  const previewReady = !projectReview || (preview?.items === plan.items && !preview.error);
  const followNewReferences = (plan.maxXrefDepth ?? 0) > 0 && (plan.maxXrefTotal ?? 15) > 0;
  const count = plan.items.filter((i) => i.included).length;
  const visibleItems = isDraft ? plan.items : plan.items.filter((i) => i.included);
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
  const planJobs = new Map(state.jobs.filter((j) => j.planId === plan.id).map((j) => [j.itemId, j]));
  const reuse = isDraft
    ? plan.items.filter((i) => i.included && !i.forceRefresh && libraryMatch(i)).length
    : [...planJobs.values()].filter((j) => j.fromCache && j.pull).length;
  const updateFact = (index: number, changes: Partial<Fact>) =>
    patch({ facts: plan.facts.map((f, i) => (i === index ? { ...f, ...changes } : f)) });
  function replan() {
    void run('Revising plan…', async () => {
      await window.codepull.savePlan(plan);
      const request = [
        plan.request,
        answers.trim(),
        plan.facts.length
          ? 'Reviewed facts\n' +
            plan.facts.map((f) => f.label + ' = ' + f.value + ' (' + f.confidence + ')').join('\n')
          : '',
      ]
        .filter(Boolean)
        .join('\n\n');
      const revised = await draft({
        request,
        mode: plan.mode,
        accountId: plan.accountId,
        includeDocx: plan.includeDocx,
        forceRefresh: plan.items.some((i) => i.forceRefresh),
        previousPlanId: plan.id,
      });
      setPlan(revised);
      setAnswers('');
      openPlan(revised);
      notify('Revised draft saved.');
    });
  }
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
          action={<Badge value={plan.status} />}
        />
      </div>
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
            Include DOCX with PDF
          </label>
          {plan.mode === 'project' && (
            <details className="details">
              <summary>Cross-reference limits</summary>
              <div className="stack-small">
                <label className="checkline">
                  <input
                    type="checkbox"
                    disabled={!isDraft}
                    checked={followNewReferences}
                    onChange={(e) =>
                      patch({
                        maxXrefDepth: e.target.checked ? plan.maxXrefDepth || 1 : 0,
                        maxXrefTotal: plan.maxXrefTotal || 15,
                      })
                    }
                  />
                  Automatically add newly discovered references after capture
                </label>
                <p className="hint">
                  Only same-code references are eligible. Set either limit to 0 to turn this off.
                </p>
                <div className="grid-two">
                  <label className="field">
                    Maximum depth
                    <input
                      type="number"
                      min={0}
                      max={2}
                      disabled={!isDraft}
                      value={plan.maxXrefDepth ?? 0}
                      onChange={(e) =>
                        patch({
                          maxXrefDepth: Math.min(2, Math.max(0, Math.floor(Number(e.target.value)))),
                        })
                      }
                    />
                  </label>
                  <label className="field">
                    Maximum added targets
                    <input
                      type="number"
                      min={0}
                      max={40}
                      disabled={!isDraft}
                      value={plan.maxXrefTotal ?? 15}
                      onChange={(e) =>
                        patch({
                          maxXrefTotal: Math.min(40, Math.max(0, Math.floor(Number(e.target.value)))),
                        })
                      }
                    />
                  </label>
                </div>
              </div>
            </details>
          )}
          {plan.facts.length > 0 && (
            <details className="details">
              <summary>Project facts ({plan.facts.length})</summary>
              <div className="stack-small">
                {isDraft && (
                  <button className="plain-link" onClick={() => setEditingFacts(!editingFacts)}>
                    <Edit3 size={13} />
                    {editingFacts ? 'Finish editing' : 'Edit facts'}
                  </button>
                )}
                {plan.facts.map((f, index) => (
                  <div className="card-entry stack-small" key={f.id}>
                    {editingFacts ? (
                      <div className="grid-two">
                        <label className="field">
                          {f.label}
                          <input
                            value={f.value}
                            onChange={(e) => updateFact(index, { value: e.target.value })}
                          />
                        </label>
                        <label className="field">
                          Confidence
                          <select
                            value={f.confidence}
                            onChange={(e) =>
                              updateFact(index, { confidence: e.target.value as Fact['confidence'] })
                            }
                          >
                            <option>stated</option>
                            <option>inferred</option>
                            <option>unknown</option>
                          </select>
                        </label>
                      </div>
                    ) : (
                      <div className="row-between">
                        <span>
                          <strong>{f.label}</strong> · {f.value}
                        </span>
                        <Badge value={f.confidence} />
                      </div>
                    )}
                    {f.quote && <q className="muted">{f.quote}</q>}
                  </div>
                ))}
              </div>
            </details>
          )}
          {!!plan.questions.length && (
            <div className="stack-small">
              <h3>Open questions</h3>
              <ul className="list-clean">
                {plan.questions.map((q, i) => (
                  <li key={i}>{q}</li>
                ))}
              </ul>
              {isDraft && (
                <label className="field">
                  Clarification
                  <textarea
                    value={answers}
                    onChange={(e) => setAnswers(e.target.value)}
                    placeholder="Add the missing information, then revise the plan."
                  />
                </label>
              )}
            </div>
          )}
        </div>
      </div>
      {projectReview && !previewReady && (
        <Notice error={!!preview?.error && preview.items === plan.items}>
          {preview?.error && preview.items === plan.items ? (
            <>
              {preview.error}{' '}
              <button className="plain-link" onClick={() => setPreviewAttempt((n) => n + 1)}>
                Retry
              </button>
            </>
          ) : (
            'Checking saved sections for references…'
          )}
        </Notice>
      )}
      {projectReview && previewReady && !!preview?.references.length && (
        <section className="panel">
          <div className="panel-heading">
            <h2>References in saved sections</h2>
          </div>
          <div className="panel-body stack-small">
            <p className="hint">Check a reference to include it in this plan.</p>
            {preview.references.map(({ key, target, fromSection }) => {
              const existing = plan.items.find((i) => sameTarget(i, target));
              const label = (target.scope === 'article' ? 'Article ' : '§ ') + target.section;
              return (
                <label className="checkline" key={key}>
                  <input
                    type="checkbox"
                    checked={!!existing?.included}
                    disabled={!!busy}
                    onChange={(e) => {
                      const included = e.target.checked;
                      patch({
                        items: existing
                          ? plan.items.map((i) => (i.id === existing.id ? { ...i, included } : i))
                          : [
                              ...plan.items,
                              {
                                ...target,
                                id: crypto.randomUUID(),
                                included,
                                forceRefresh: false,
                                reason: 'Referenced by § ' + fromSection + '.',
                              },
                            ],
                      });
                    }}
                  />
                  {label} · {target.codeId} · cited by § {fromSection}
                </label>
              );
            })}
          </div>
        </section>
      )}
      <div className="panel">
        <div className="panel-heading">
          <h2>
            Pull targets <span className="count">{count}</span>
          </h2>
          {isDraft && (
            <button
              className="button"
              onClick={() =>
                setEdit({
                  ...blankTarget(),
                  id: crypto.randomUUID(),
                  included: true,
                  forceRefresh: false,
                  reason: '',
                })
              }
            >
              <Plus size={14} />
              Add target
            </button>
          )}
        </div>
        {!visibleItems.length ? (
          <Empty icon={FileText} title="No targets yet">
            Add a section explicitly or clarify the request and revise the plan.
          </Empty>
        ) : (
          visibleItems.map((i) => {
            const job = planJobs.get(i.id);
            const capture = isDraft ? (!i.forceRefresh && libraryMatch(i)) || undefined : job?.pull;
            let sourceLabel = isDraft && i.forceRefresh ? 'Will refresh' : 'Requires source capture';
            if (capture) {
              const source = isDraft
                ? 'In library'
                : job?.fromCache
                  ? 'Reused from library'
                  : 'Captured';
              sourceLabel = source + ' · ' + dateTime(capture.pulledAt);
            } else if (!isDraft && job) {
              sourceLabel = job.detail || job.status;
            }
            return (
              <div className="list-row target-row" key={i.id}>
                {isDraft && (
                  <input
                    type="checkbox"
                    aria-label={'Include ' + i.codeId + ' ' + i.section}
                    checked={i.included}
                    onChange={(e) =>
                      patch({
                        items: plan.items.map((x) =>
                          x.id === i.id ? { ...x, included: e.target.checked } : x,
                        ),
                      })
                    }
                  />
                )}
                <div className="grow stack-small">
                  <div className="inline">
                    <strong>{i.codeId || 'Code needed'}</strong>
                    <span className="section-number">§ {i.section || '—'}</span>
                  </div>
                  <div className="muted">
                    {[
                      i.jurisdiction,
                      i.edition,
                      i.scope,
                      i.textBasis === 'model_via_unamended_page'
                        ? 'Unamended page required'
                        : 'Jurisdiction adopted',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                  <p className="hint">{i.reason}</p>
                  <div className="muted">{sourceLabel}</div>
                  {capture && <PullReviewDetails key={capture.id} pull={capture} />}
                </div>
                {isDraft && (
                  <div className="actions">
                    <button
                      className="icon-button"
                      aria-label={'Edit target ' + i.section}
                      onClick={() => setEdit({ ...i })}
                    >
                      <Edit3 size={15} />
                    </button>
                    <button
                      className="icon-button danger"
                      aria-label={'Remove target ' + i.section}
                      onClick={() => patch({ items: plan.items.filter((x) => x.id !== i.id) })}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                )}
              </div>
            );
          })
        )}
        <div className="form-footer">
          <span className="hint">
            {count} selected · {reuse} {isDraft ? 'matching' : 'reused'} library{' '}
            {reuse === 1 ? 'pull' : 'pulls'}
            {isDraft && plan.mode === 'project' && (
              <>
                <br />
                {followNewReferences
                  ? `Fresh captures can add up to ${plan.maxXrefTotal ?? 15} additional references, to depth ${plan.maxXrefDepth}.`
                  : 'Approval includes only the selected targets.'}
              </>
            )}
          </span>
          {isDraft ? (
            <div className="actions">
              <button
                className="button"
                disabled={!!busy}
                onClick={() =>
                  void run('Saving draft…', async () => {
                    setPlan(await window.codepull.savePlan(plan));
                    notify('Draft saved.');
                  })
                }
              >
                <Save size={14} />
                Save draft
              </button>
              <button className="button" disabled={!!busy || !state.hasKey} onClick={replan}>
                <RotateCw size={14} />
                Revise with Claude
              </button>
              <button
                className="button primary"
                disabled={
                  !!busy ||
                  !previewReady ||
                  !count ||
                  !plan.title.trim() ||
                  !plan.accountId ||
                  !!plan.questions.length
                }
                onClick={() =>
                  void run('Approving plan…', async () => {
                    await window.codepull.approve(plan);
                    notify('Plan approved.');
                    navigate('Pull queue');
                  })
                }
              >
                {busy ? (
                  <Busy label={busy} />
                ) : (
                  <>
                    <Check size={15} />
                    Approve &amp; queue
                  </>
                )}
              </button>
            </div>
          ) : (
            <div className="actions">
              <button className="button" onClick={() => navigate('Pull queue')}>
                View queue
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
              {plan.bundlePath && <ZipBundleButton planId={plan.id} />}
            </div>
          )}
        </div>
      </div>
      {isDraft && !plan.accountId && (
        <Notice>
          Select a source account before approving live captures.{' '}
          <button className="plain-link" onClick={() => navigate('Accounts')}>
            Manage accounts <ArrowRight size={12} />
          </button>
        </Notice>
      )}
      {editItem && (
        <Modal
          title={plan.items.some((x) => x.id === editItem.id) ? 'Edit target' : 'Add target'}
          close={() => setEdit(null)}
        >
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              const updated = plan.items.some((x) => x.id === editItem.id)
                ? plan.items.map((x) => (x.id === editItem.id ? editItem : x))
                : [...plan.items, editItem];
              patch({ items: updated });
              setEdit(null);
            }}
          >
            <TargetFields value={editItem} change={(v) => setEdit({ ...editItem, ...v })} />
            <SourceUrlField
              value={editItem.sourceUrl || ''}
              change={(url) => setEdit({ ...editItem, sourceUrl: url || undefined })}
            />
            <label className="field">
              Reason
              <input
                required
                value={editItem.reason}
                onChange={(e) => setEdit({ ...editItem, reason: e.target.value })}
              />
            </label>
            <label className="checkline">
              <input
                type="checkbox"
                checked={editItem.forceRefresh}
                onChange={(e) => setEdit({ ...editItem, forceRefresh: e.target.checked })}
              />
              Refresh existing pull
            </label>
            <div className="actions">
              <button className="button" type="button" onClick={() => setEdit(null)}>
                Cancel
              </button>
              <button className="button primary" type="submit">
                Apply target
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
