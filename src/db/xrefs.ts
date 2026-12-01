import { randomUUID } from 'node:crypto';
import { findCrossReferences } from '../document/references';
import { sectionMarker, validateTree, type SectionTree } from '../document/tree';
import type { KnownReference, PlanItem, Target } from '../shared/bridge';
import { exactKey, now, scopeOf, type Store } from './store';

function limit(value: unknown, fallback: number, maximum: number): number {
  return value === undefined
    ? fallback
    : typeof value === 'number' && Number.isInteger(value)
      ? Math.min(maximum, Math.max(0, value))
      : 0;
}

/** The section headings a pull prints, as cache identifiers. Its own text needs no second pull. */
function heldSections(tree: SectionTree): Set<string> {
  const held = new Set<string>();
  for (const b of tree.blocks)
    if (b.type === 'heading') held.add(sectionMarker(b.marker.replace(/\*$/, '')).toUpperCase());
  return held;
}

function* referencedTargets(tree: SectionTree, parent: Target) {
  const held = heldSections(tree);
  for (const ref of findCrossReferences(tree)) {
    if (ref.kind !== 'section' || !ref.sameCode || !ref.canonical) continue;
    const section = ref.canonical;
    if (parent.scope === 'section' && section.startsWith(parent.section + '(')) continue;
    // A section printed in this pull, such as one a whole chapter refers to within itself, or a
    // lettered item of one, is already in it.
    const upper = section.toUpperCase();
    if (held.has(upper) || held.has(upper.replace(/\(.*$/, ''))) continue;
    const scope = /^Article\s/i.test(ref.raw)
      ? 'article'
      : section.includes('(')
        ? 'subsection'
        : 'section';
    const target: Target = {
      jurisdiction: parent.jurisdiction,
      codeId: parent.codeId,
      edition: parent.edition,
      textBasis: parent.textBasis,
      scope,
      section,
    };
    yield { target, key: exactKey(target), blockId: ref.blockId };
  }
}

export function knownReferences(store: Store, items: PlanItem[]): KnownReference[] {
  const references = new Map<string, KnownReference>();
  for (const item of items.filter((i) => i.included)) {
    // Even a stale or force-refreshed section can inform the review of its next capture.
    const pull = store.find(item);
    if (!pull || (item.textBasis === 'model_via_unamended_page' && !pull.is_model_text)) continue;
    const tree = validateTree(JSON.parse(String(pull.tree_json)));
    for (const { target, key } of referencedTargets(tree, item)) {
      if (!references.has(key)) references.set(key, { key, target, fromSection: item.section });
    }
  }
  return [...references.values()];
}

/** Called inside the owner's write transaction. The completed pull, its children, and the plan state commit together. */
export function expandReferences(store: Store, itemId: string, tree: SectionTree): void {
  const parent = store.one(
    `SELECT i.*,p.settings_json FROM pull_items i JOIN plans p ON p.id=i.plan_id
    WHERE i.id=? AND i.result='complete' AND i.user_state!='removed' AND p.mode='project'
    AND p.approved_at IS NOT NULL AND p.status IN ('approved','running','complete')`,
    itemId,
  );
  if (!parent || !parent.account_id || parent.site_id !== 'upcodes') return;
  const settings = JSON.parse(String(parent.settings_json)) as {
    maxXrefDepth?: unknown;
    maxXrefTotal?: unknown;
    maxXrefPerParent?: unknown;
    reviewedReferenceKeys?: string[];
  };
  const depth = Number(parent.xref_depth) + 1;
  const maxDepth = limit(settings.maxXrefDepth, 1, 2);
  if (depth > maxDepth) return;
  const planId = String(parent.plan_id);
  const counts = store.one(
    `SELECT COUNT(CASE WHEN origin='xref' THEN 1 END) AS xrefs, COUNT(CASE WHEN parent_item_id=? THEN 1 END) AS children,
    MAX(ordinal) AS last FROM pull_items WHERE plan_id=?`,
    itemId,
    planId,
  )!;
  let remaining = Math.min(
    limit(settings.maxXrefPerParent, 5, 10) - Number(counts.children),
    limit(settings.maxXrefTotal, 15, 40) - Number(counts.xrefs),
  );
  let ordinal = Number(counts.last);
  const account = String(parent.account_id);
  if (remaining <= 0) return;
  const reviewed = new Set(settings.reviewedReferenceKeys);
  const parentTarget: Target = {
    jurisdiction: String(parent.jurisdiction),
    codeId: String(parent.code_id),
    edition: String(parent.edition),
    section: String(parent.target_canonical),
    scope: parent.scope_kind as Target['scope'],
    textBasis:
      parent.text_basis === 'model_via_unamended_page'
        ? 'model_via_unamended_page'
        : 'jurisdiction_adopted',
  };
  const cachedChildren: { id: string; treeJson: string }[] = [];
  for (const { target, key: referenceKey, blockId } of referencedTargets(tree, parentTarget)) {
    if (!remaining) break;
    if (reviewed.has(referenceKey)) continue;
    const { section, scope } = target;
    // Respect explicit removals as well as targets already requested elsewhere in this plan.
    if (
      store.one(
        `SELECT id FROM pull_items WHERE plan_id=? AND site_id='upcodes' AND jurisdiction=? AND code_id=? AND edition=?
      AND target_canonical=? AND scope_kind=?`,
        planId,
        target.jurisdiction,
        target.codeId,
        target.edition,
        section,
        scope,
      )
    )
      continue;
    const itemIdNext = randomUUID(),
      ts = now();
    const cached = store.cache(target);
    const key = [exactKey(target), account, target.textBasis, 'reuse'].join('|');
    const open = cached
      ? undefined
      : store.one(
          "SELECT id FROM queue_jobs WHERE dedup_key=? AND status IN ('queued','searching','extracting','checking','blocked')",
          key,
        );
    const jobId = open ? String(open.id) : randomUUID();
    store.run(
      `INSERT INTO pull_items(id,plan_id,ordinal,origin,parent_item_id,xref_depth,site_id,jurisdiction,code_id,edition,target_canonical,
      scope_kind,scope_json,text_basis,reason,evidence_fact_ids_json,user_state,account_id,force_refresh,resolved_pull_id,satisfied_from_cache,result)
      VALUES(?,?,?,'xref',?,?,'upcodes',?,?,?,?,?,?,?,?,?,'approved',?,0,?,?,?)`,
      itemIdNext,
      planId,
      ++ordinal,
      itemId,
      depth,
      target.jurisdiction,
      target.codeId,
      target.edition,
      section,
      scope,
      JSON.stringify(scopeOf(target)),
      target.textBasis,
      'Referenced by § ' + parent.target_canonical + ' in source block ' + blockId + '.',
      String(parent.evidence_fact_ids_json ?? '[]'),
      account,
      cached ? String(cached.id) : null,
      cached ? 1 : 0,
      cached ? 'complete' : null,
    );
    if (!open)
      store.run(
        // The same number of tries as a job the user approved directly.
        `INSERT INTO queue_jobs(id,pull_item_id,account_id,dedup_key,status,max_attempts,blocked_detail,created_at,updated_at,finished_at)
      VALUES(?,?,?,?,?,3,?,?,?,?)`,
        jobId,
        itemIdNext,
        account,
        key,
        cached ? 'complete' : 'queued',
        cached
          ? 'Reused library pull.'
          : 'Open the referenced section in the original account and capture its source.',
        ts,
        ts,
        cached ? ts : null,
      );
    store.run('INSERT INTO job_items(job_id,item_id) VALUES(?,?)', jobId, itemIdNext);
    if (!cached)
      store.run(
        "UPDATE plans SET status='approved',completed_at=NULL WHERE id=? AND status='complete'",
        planId,
      );
    if (cached && depth < maxDepth)
      cachedChildren.push({ id: itemIdNext, treeJson: String(cached.tree_json) });
    remaining--;
  }
  // Expand the first generation before the next so remaining plan-wide limits are calculated from committed siblings.
  for (const child of cachedChildren)
    expandReferences(store, child.id, validateTree(JSON.parse(child.treeJson)));
}
