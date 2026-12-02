import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { randomUUID, createHash } from 'node:crypto';
import { copyFileSync, existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import type {
  Account,
  ClaudeOutlook,
  ClaudeSpend,
  Job,
  Model,
  Plan,
  PlanItem,
  Pull,
  PullReview,
  Settings,
  Target,
  TrashedPull,
} from '../shared/bridge';
import { HISTORY_PULLS } from '../shared/claude-cost';
import { completedPullDetail } from '../shared/pull-status';
import { defaultSettings, readSettings } from '../shared/validation';
import { knownReferences } from './xrefs';
import type { SectionTree } from '../document';
import type { RunRecord, RunStore } from '../agent/services';

export const now = () => new Date().toISOString();
export const defaults: Settings = defaultSettings;
type Row = Record<string, unknown>;
const str = (r: Row, k: string) => String(r[k] ?? '');
const obj = <T>(r: Row, k: string, defaultValue: T): T =>
  r[k] == null ? defaultValue : (JSON.parse(String(r[k])) as T);
/** Tokens as the screens count them: input, cached or not, and output. */
const RUN_TOKENS = 'input_tokens+cache_read_tokens+cache_write_tokens+output_tokens';
/** Claude spend from the `claude_*` columns of an aggregate over `agent_runs`. Nothing when no run was made. */
function readSpend(r: Row): ClaudeSpend | undefined {
  if (!Number(r.claude_runs ?? 0)) return undefined;
  return {
    estCostUsd: Number(r.claude_cost ?? 0),
    tokens: Number(r.claude_tokens ?? 0),
    unpricedTokens: Number(r.claude_unpriced ?? 0),
    running: Number(r.claude_active ?? 0) > 0,
  };
}
/**
 * A run that used tokens and was costed at nothing ran on a model the price list does not have
 * (`estimateCost` prices an unknown model at 0). Its cost is unknown.
 */
const UNPRICED = `CASE WHEN est_cost_usd<=0 THEN ${RUN_TOKENS} ELSE 0 END`;
const spendColumns = `COUNT(*) claude_runs,SUM(est_cost_usd) claude_cost,SUM(${RUN_TOKENS}) claude_tokens,
  SUM(${UNPRICED}) claude_unpriced,SUM(status='running') claude_active`;
export const scopeOf = (t: Target) =>
  t.scope === 'custom'
    ? { kind: 'custom', ...t.selection }
    : t.scope === 'subsection'
      ? { kind: t.scope, marker: t.section.slice(t.section.indexOf('(')) }
      : { kind: t.scope };
export const scopeHash = (t: Target) =>
  t.scope === 'section'
    ? 'FULL'
    : createHash('sha256')
        .update(JSON.stringify(scopeOf(t)))
        .digest('hex');
export function exactKey(t: Target, site = 'upcodes') {
  return [site, t.jurisdiction, t.codeId, t.edition, t.section, t.scope, scopeHash(t)].join('|');
}
/** Two plan items with this key wait on one job: the same section, account, text and freshness. */
function dedupKey(item: PlanItem, accountId: string) {
  return [exactKey(item), accountId, item.textBasis, item.forceRefresh ? 'refresh' : 'reuse'].join('|');
}
function readTarget(r: Row): Target {
  return {
    selection: r.custom_scope_json ? obj(r, 'custom_scope_json', undefined) : undefined,
    jurisdiction: str(r, 'jurisdiction'),
    codeId: str(r, 'code_id'),
    edition: str(r, 'edition'),
    section: str(r, 'target_canonical'),
    scope: str(r, 'scope_kind') as Target['scope'],
    textBasis:
      r.text_basis === 'model_via_unamended_page' ? 'model_via_unamended_page' : 'jurisdiction_adopted',
  };
}
export interface Artifact {
  kind: string;
  relative: string;
  sha: string;
  bytes: number;
}
export interface StoredResult {
  id: string;
  target: Target;
  tree: SectionTree;
  rawLines: string[];
  report: { status: string; warnings: unknown[] };
  accountId: string | null;
  accountLabel: string;
  isSample: boolean;
  derivedFrom?: string;
  adapterVersion?: string;
  /** A remark shown beside the pull. Never rendered into a document. */
  note?: string;
  /** The parsed adopting-agency table, when the captured range included one. */
  adoptionTable?: unknown;
  artifacts: Artifact[];
  appVersion: string;
}
const active = "status='active' AND verify_status IN ('verified','verified_with_warnings')";
/** What a list of pulls reads of each row (`Store.summary`). */
const listed = `id, pulled_at, needs_review, reviewed_at, jurisdiction, code_id, edition,
  target_canonical, scope_kind, custom_scope_json, text_basis, code_title, header_line, source_url,
  account_id, account_label, is_sample, is_model_text, verify_status, text_changed, dismissed_at,
  coalesce(json_extract(verify_report_json, '$.stats.gaps'), 0) AS gap_count`;
/** The columns that make a pull's exact key (rule 7), and the condition that matches one. */
const keyColumns = [
  'site_id',
  'jurisdiction',
  'code_id',
  'edition',
  'target_canonical',
  'scope_kind',
  'scope_hash',
] as const;
const sameKey = keyColumns.map((c) => c + '=?').join(' AND ');
function readPullReview(r: Row, id: string): PullReview {
  return {
    id,
    pulledAt: str(r, 'pulled_at'),
    needsReview: !!r.needs_review,
    reviewedAt: r.reviewed_at ? str(r, 'reviewed_at') : undefined,
    gapCount: Number(
      r.gap_count ?? obj(r, 'verify_report_json', { stats: { gaps: 0 } }).stats?.gaps ?? 0,
    ),
  };
}
/**
 * The database steps in `folder`, in the order they run. Each needs its own number: a data folder
 * records only the highest number applied, so a start could not tell which of two steps sharing a
 * number had run. Two branches that each add the next step must not both be merged as they are;
 * the one merged second takes the next free number. Refused before the database is opened.
 */
export function migrationScripts(folder: string): string[] {
  const scripts = readdirSync(folder)
    .filter((f) => /^\d+_.+\.sql$/.test(f))
    .sort();
  const seen = new Map<number, string>();
  for (const script of scripts) {
    const version = parseInt(script);
    const other = seen.get(version);
    if (other)
      throw Error(
        `Two database steps share the number ${version}: ${other} and ${script}. Give the one added later the next free number.`,
      );
    seen.set(version, script);
  }
  return scripts;
}
/** A job the queue still owes: waiting, running, or stopped for the user. One per dedup key. */
const OPEN_JOB = "('queued','searching','extracting','checking','blocked')";
/** Settings keys that hold the facts a plan run gathered from the user's notes, one per run. */
export const RUN_FACTS_PREFIX = 'run_facts:';
/** What opening the database found and did, for the activity log's first line. */
export interface StoreOpened {
  /** The highest database step applied before, and now. */
  schemaFrom: number;
  schemaTo: number;
  /** A copy of the database was made before new steps were applied. */
  backedUp: boolean;
  /** Pulls that were running when the app last closed: back in the queue, or failed for good. */
  jobsRequeued: number;
  jobsFailed: number;
  /** Claude runs that were working when the app last closed. */
  runsInterrupted: number;
}
export class Store {
  db: DatabaseSync;
  readonly opened: StoreOpened;
  constructor(
    /** The database file. Its backups, `<file>.bak-<n>`, sit beside it. */
    readonly file: string,
    migrations: string,
  ) {
    const all = migrationScripts(migrations);
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;');
    const initialized = !!this.one("SELECT name FROM sqlite_master WHERE name='schema_migrations'");
    const current = initialized
      ? Number(this.one('SELECT MAX(version) v FROM schema_migrations')?.v ?? 0)
      : 0;
    const scripts = all.filter((f) => parseInt(f) > current);
    let backedUp = false;
    if (current && scripts.length && file !== ':memory:' && existsSync(file)) {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      copyFileSync(file, file + '.bak-' + current);
      backedUp = true;
    }
    this.tx(() => {
      for (const script of scripts) {
        this.db.exec(readFileSync(path.join(migrations, script), 'utf8'));
        this.run('INSERT INTO schema_migrations VALUES(?,?)', parseInt(script), now());
      }
    });
    let jobsRequeued = 0,
      jobsFailed = 0;
    this.tx(() => {
      const interrupted = this.all(
        "SELECT id,attempt,max_attempts FROM queue_jobs WHERE status IN ('searching','extracting','checking')",
      );
      for (const job of interrupted) {
        if (Number(job.attempt) >= Number(job.max_attempts)) {
          jobsFailed++;
          this.finish(String(job.id), 'failed', 'Interrupted more than once. Retry to run it again.');
        } else {
          jobsRequeued++;
          this.run(
            "UPDATE queue_jobs SET status='queued',blocked_detail='Interrupted when the app closed. Waiting in the queue.',updated_at=? WHERE id=?",
            now(),
            String(job.id),
          );
        }
      }
    });
    const runs = this.run(
      "UPDATE agent_runs SET status='failed',updated_at=? WHERE status='running'",
      now(),
    );
    this.opened = {
      schemaFrom: current,
      schemaTo: Number(this.one('SELECT MAX(version) v FROM schema_migrations')?.v ?? 0),
      backedUp,
      jobsRequeued,
      jobsFailed,
      runsInterrupted: Number(runs.changes),
    };
  }
  run(sql: string, ...args: SQLInputValue[]) {
    return this.db.prepare(sql).run(...args);
  }
  one(sql: string, ...args: SQLInputValue[]): Row | undefined {
    return this.db.prepare(sql).get(...args);
  }
  all(sql: string, ...args: SQLInputValue[]): Row[] {
    return this.db.prepare(sql).all(...args);
  }
  tx<T>(f: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = f();
      this.db.exec('COMMIT');
      return result;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  get<T>(key: string, fallback: T): T {
    const r = this.one('SELECT value_json FROM settings WHERE key=?', key);
    return r ? obj(r, 'value_json', fallback) : fallback;
  }
  set(key: string, value: unknown) {
    this.run(
      'INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json',
      key,
      JSON.stringify(value),
    );
  }
  settings(): Settings {
    return readSettings(this.get('preferences', {}));
  }
  /** The Claude models the saved key can use, as last read from the Models API. */
  models(): Model[] {
    const saved = this.get<unknown>('models', []);
    return Array.isArray(saved)
      ? saved.filter(
          (m): m is Model => !!m && typeof m === 'object' && typeof (m as Model).id === 'string',
        )
      : [];
  }
  /**
   * Save the model list. A model the user picked by hand that is no longer offered goes back to
   * automatic (an empty pick), which follows the shipped role defaults. No model ID is fixed in
   * source, and none is written here: the automatic choice is worked out when it is used.
   */
  setModels(models: Model[]) {
    const settings = this.settings();
    const keep = (current: string) => (models.some((m) => m.id === current) ? current : '');
    this.tx(() => {
      this.set('models', models);
      this.set('preferences', {
        ...settings,
        model: keep(settings.model),
        plannerModel: keep(settings.plannerModel),
      });
    });
  }
  accounts(): Account[] {
    return this.all(
      "SELECT a.*,s.state AS session_state,s.last_checked_at,s.last_signed_in_at,s.last_failure_reason FROM accounts a LEFT JOIN sessions s ON s.account_id=a.id WHERE status!='disabled' ORDER BY is_default DESC,created_at",
    ).map((r) => ({
      id: str(r, 'id'),
      siteId: str(r, 'site_id'),
      label: str(r, 'label'),
      isDefault: !!r.is_default,
      // "Not confirmed" is a signed-in account whose page gave no proof. An account that is known
      // to need a sign-in stays that way until a page shows otherwise.
      status: r.session_state === 'unknown' && r.status === 'ok' ? 'unconfirmed' : str(r, 'status'),
      checkedAt: r.last_checked_at ? str(r, 'last_checked_at') : undefined,
      confirmedAt:
        r.session_state === 'signed_in' && r.last_signed_in_at ? str(r, 'last_signed_in_at') : undefined,
      sessionCheckReason: r.session_state === 'unknown' ? str(r, 'last_failure_reason') : undefined,
      hasSavedPassword: !!r.has_saved_password,
    }));
  }
  /** Record whether a site password is saved for the account. The password is never stored here. */
  setSavedPassword(id: string, saved: boolean) {
    this.account(id);
    this.run(
      'UPDATE accounts SET has_saved_password=?,updated_at=? WHERE id=?',
      Number(saved),
      now(),
      id,
    );
  }
  account(id: string) {
    const a = this.accounts().find((x) => x.id === id);
    if (!a) throw Error('Select an available UpCodes account.');
    return a;
  }
  addAccount(label: string) {
    const id = randomUUID(),
      ts = now();
    this.run(
      'INSERT INTO accounts(id,site_id,label,partition_name,is_default,created_at,updated_at) VALUES(?,?,?,?,?,?,?)',
      id,
      'upcodes',
      label,
      'persist:acct-' + id,
      Number(!this.accounts().length),
      ts,
      ts,
    );
    return id;
  }
  defaultAccount(id: string) {
    this.account(id);
    this.tx(() => {
      this.run('UPDATE accounts SET is_default=0');
      this.run('UPDATE accounts SET is_default=1 WHERE id=?', id);
    });
  }
  removeAccount(id: string) {
    this.account(id);
    if (
      this.one(
        "SELECT id FROM queue_jobs WHERE account_id=? AND status NOT IN ('complete','cancelled','failed')",
        id,
      )
    )
      throw Error('Cancel this account’s pending pulls before removing it.');
    this.tx(() => {
      this.run(
        "UPDATE accounts SET is_default=0,status='disabled',label=? WHERE id=?",
        'Removed ' + id,
        id,
      );
      if (!this.accounts().some((a) => a.isDefault)) {
        const next = this.accounts()[0];
        if (next) this.run('UPDATE accounts SET is_default=1 WHERE id=?', next.id);
      }
    });
  }
  /**
   * Record what a page showed about the account's sign-in. A page that proves nothing either way
   * (`unknown`) does not undo a sign-in that a page proved earlier, while nothing since has said
   * the account is signed out: a page showing a sign-in form records `signed_out`, a pull that met
   * one marks the account expired, and clearing its browser data passes `forget`. Most of the
   * site's pages hold no proof (its sign-out control sits in a closed menu), so without this every
   * check on a code page would take back a confirmed sign-in. A stop is not a sign-out, so a
   * stopped account keeps its proof for when the user resumes it.
   */
  session(id: string, state: string, reason: string, opts: { forget?: boolean } = {}) {
    if (
      state === 'unknown' &&
      !opts.forget &&
      this.one(
        "SELECT 1 FROM sessions s JOIN accounts a ON a.id=s.account_id WHERE s.account_id=? AND s.state='signed_in' AND a.status IN ('ok','blocked')",
        id,
      )
    )
      return;
    const ts = now();
    this.run(
      'INSERT INTO sessions(account_id,state,last_checked_at,last_signed_in_at,last_failure_reason) VALUES(?,?,?,?,?) ON CONFLICT(account_id) DO UPDATE SET state=excluded.state,last_checked_at=excluded.last_checked_at,last_signed_in_at=COALESCE(excluded.last_signed_in_at,sessions.last_signed_in_at),last_failure_reason=excluded.last_failure_reason',
      id,
      state,
      ts,
      state === 'signed_in' ? ts : null,
      reason,
    );
    // Reading a page says whether the account is signed in. It never clears a stop: an account
    // stopped on a paywall, a human check or a slow-down stays stopped until the user resumes it.
    if (state !== 'unknown')
      this.run(
        "UPDATE accounts SET status=?,updated_at=? WHERE id=? AND status!='blocked'",
        state === 'signed_in' ? 'ok' : 'needs_login',
        ts,
        id,
      );
  }
  plan(id: string): Plan {
    const r = this.one('SELECT * FROM plans WHERE id=?', id);
    if (!r) throw Error('Plan not found.');
    const config = obj<
      Pick<
        Plan,
        | 'accountId'
        | 'includeDocx'
        | 'maxXrefDepth'
        | 'maxXrefTotal'
        | 'maxXrefPerParent'
        | 'reviewedReferenceKeys'
        | 'harvest'
      >
    >(r, 'settings_json', {
      accountId: '',
      includeDocx: true,
      maxXrefDepth: 1,
      maxXrefTotal: 15,
    });
    const items = this.all('SELECT * FROM pull_items WHERE plan_id=? ORDER BY ordinal', id).map(
      (i): PlanItem => ({
        ...readTarget(i),
        id: str(i, 'id'),
        reason: str(i, 'reason'),
        included: i.user_state !== 'removed',
        forceRefresh: !!i.force_refresh,
        sourceUrl: i.source_url ? str(i, 'source_url') : undefined,
        factIds: obj(i, 'evidence_fact_ids_json', []),
        origin: str(i, 'origin') as PlanItem['origin'],
      }),
    );
    const bundle = this.one(
      'SELECT dir_path FROM bundles WHERE plan_id=? ORDER BY created_at DESC LIMIT 1',
      id,
    );
    return {
      id,
      title: str(r, 'title'),
      mode: str(r, 'mode') as Plan['mode'],
      request: str(r, 'request_text'),
      status:
        r.status === 'complete' ? 'complete' : r.status === 'awaiting_approval' ? 'draft' : 'approved',
      createdAt: str(r, 'created_at'),
      accountId: config.accountId,
      includeDocx: config.includeDocx,
      maxXrefDepth: config.maxXrefDepth ?? 1,
      maxXrefTotal: config.maxXrefTotal ?? 15,
      maxXrefPerParent: config.maxXrefPerParent ?? 5,
      reviewedReferenceKeys: config.reviewedReferenceKeys,
      ...(config.harvest && { harvest: config.harvest }),
      items,
      facts: obj(r, 'facts_json', []),
      questions: obj(r, 'questions_json', []),
      bundlePath: bundle ? str(bundle, 'dir_path') : undefined,
      claude: readSpend(
        this.one(`SELECT ${spendColumns} FROM agent_runs WHERE plan_id=? AND job_id IS NULL`, id) ?? {},
      ),
    };
  }
  plans() {
    return this.all('SELECT id FROM plans ORDER BY created_at DESC').map((r) => this.plan(str(r, 'id')));
  }
  writeDraft(p: Plan, insert = false) {
    const existing = this.one('SELECT status FROM plans WHERE id=?', p.id);
    if (!insert && !existing) throw Error('Draft not found.');
    if (existing && existing.status !== 'awaiting_approval')
      throw Error('This plan has already been approved.');
    if (new Set(p.items.map((i) => i.id)).size !== p.items.length)
      throw Error('Each plan item needs its own ID.');
    if (p.accountId) this.account(p.accountId);
    const settings = JSON.stringify({
      accountId: p.accountId,
      includeDocx: p.includeDocx,
      maxXrefDepth: p.maxXrefDepth ?? (p.mode === 'project' ? 1 : 0),
      maxXrefTotal: p.maxXrefTotal ?? 15,
      maxXrefPerParent: p.maxXrefPerParent ?? 5,
      reviewedReferenceKeys: p.reviewedReferenceKeys,
      harvest: p.harvest,
    });
    this.run(
      "INSERT INTO plans(id,title,status,settings_json,created_at,request_text,mode,facts_json,questions_json) VALUES(?,?,'awaiting_approval',?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,settings_json=excluded.settings_json,request_text=excluded.request_text,facts_json=excluded.facts_json,questions_json=excluded.questions_json",
      p.id,
      p.title,
      settings,
      p.createdAt,
      p.request,
      p.mode,
      JSON.stringify(p.facts),
      JSON.stringify(p.questions),
    );
    this.run('DELETE FROM pull_items WHERE plan_id=?', p.id);
    for (const [index, i] of p.items.entries())
      this.run(
        "INSERT INTO pull_items(id,plan_id,ordinal,origin,site_id,jurisdiction,code_id,edition,target_canonical,scope_kind,scope_json,text_basis,reason,evidence_fact_ids_json,user_state,account_id,force_refresh,source_url) VALUES(?,?,?,?,'upcodes',?,?,?,?,?,?,?,?,?,?,?,?,?)",
        i.id,
        p.id,
        index,
        i.origin === 'xref' ? 'user' : (i.origin ?? 'user'),
        i.jurisdiction,
        i.codeId,
        i.edition,
        i.section,
        i.scope,
        JSON.stringify(scopeOf(i)),
        i.textBasis,
        i.reason,
        JSON.stringify(i.factIds ?? []),
        i.included ? 'proposed' : 'removed',
        p.accountId || null,
        +i.forceRefresh,
        i.sourceUrl ?? null,
      );
  }
  find(t: Target, site = 'upcodes') {
    return this.one(
      `SELECT * FROM pulls WHERE ${active} AND site_id=? AND jurisdiction=? AND code_id=? AND edition=? AND target_canonical=? AND scope_kind=? AND scope_hash=?`,
      site,
      t.jurisdiction,
      t.codeId,
      t.edition,
      t.section,
      t.scope,
      scopeHash(t),
    );
  }
  cache(t: Target) {
    const r = this.find(t),
      s = this.settings();
    if (!r || (t.textBasis === 'model_via_unamended_page' && !r.is_model_text)) return;
    if (
      s.autoRefreshStale &&
      s.stalenessDays &&
      Date.now() - Date.parse(str(r, 'pulled_at')) > s.stalenessDays * 86400000
    )
      return;
    return r;
  }
  /** The job still open for this item and account, which approving it would wait on. */
  pendingJob(item: PlanItem, accountId: string): string | undefined {
    const row = this.one(
      "SELECT id FROM queue_jobs WHERE dedup_key=? AND status IN ('queued','searching','checking','extracting','blocked')",
      dedupKey(item, accountId),
    );
    return row ? str(row, 'id') : undefined;
  }
  approve(p: Plan) {
    this.tx(() => {
      // A reference already available for review must stay excluded unless it became a selected item.
      const reviewedReferenceKeys =
        p.mode === 'project'
          ? [
              ...new Set([
                ...(p.reviewedReferenceKeys ?? []),
                ...knownReferences(this, p.items).map((r) => r.key),
              ]),
            ]
          : undefined;
      this.writeDraft({ ...p, reviewedReferenceKeys });
      const items = p.items.filter((i) => i.included);
      if (!items.length) throw Error('Select at least one plan item.');
      if (p.questions.length)
        throw Error('Resolve the open questions and revise the draft before approval.');
      this.account(p.accountId);
      for (const item of items) {
        const cached = !item.forceRefresh && this.cache(item);
        const key = dedupKey(item, p.accountId);
        const pending = !cached && this.pendingJob(item, p.accountId);
        const id = pending || randomUUID(),
          ts = now();
        if (!pending)
          this.run(
            'INSERT INTO queue_jobs(id,pull_item_id,account_id,dedup_key,status,max_attempts,blocked_detail,created_at,updated_at,finished_at) VALUES(?,?,?,?,?,3,?,?,?,?)',
            id,
            item.id,
            p.accountId,
            key,
            cached ? 'complete' : 'queued',
            cached
              ? completedPullDetail(readPullReview(cached, str(cached, 'id')), true)
              : 'Waiting in the queue.',
            ts,
            ts,
            cached ? ts : null,
          );
        this.run('INSERT INTO job_items(job_id,item_id) VALUES(?,?)', id, item.id);
        this.run(
          "UPDATE pull_items SET user_state='approved',result=?,resolved_pull_id=?,satisfied_from_cache=? WHERE id=?",
          cached ? 'complete' : null,
          cached ? str(cached, 'id') : null,
          cached ? 1 : 0,
          item.id,
        );
      }
      this.run("UPDATE plans SET status='approved',approved_at=? WHERE id=?", now(), p.id);
      this.reconcile();
    });
  }
  reconcile() {
    this.run(
      "UPDATE plans SET status='complete',completed_at=? WHERE status='approved' AND NOT EXISTS(SELECT 1 FROM pull_items p WHERE p.plan_id=plans.id AND p.user_state!='removed' AND (p.result IS NULL OR p.result='blocked'))",
      now(),
    );
  }
  /**
   * Every job with its plan item. `at` is the time a deferred job's wait is judged against: the
   * queue's own clock, which is the system clock outside tests.
   */
  jobs(at = now()): Job[] {
    return this.all(
      `SELECT i.*,j.id AS job_id,j.account_id,j.status,j.blocked_detail,j.blocked_reason,j.attempt,
              j.max_attempts,j.not_before,j.note AS job_note,j.updated_at,
              p.id AS available_pull_id,p.pulled_at,p.reviewed_at,p.needs_review,
              json_extract(p.verify_report_json,'$.stats.gaps') AS gap_count,
              c.claude_runs,c.claude_cost,c.claude_tokens,c.claude_unpriced,c.claude_active
       FROM queue_jobs j JOIN job_items l ON l.job_id=j.id JOIN pull_items i ON i.id=l.item_id
       LEFT JOIN pulls p ON p.id=i.resolved_pull_id AND p.status!='deleted'
       LEFT JOIN (SELECT job_id,${spendColumns} FROM agent_runs WHERE job_id IS NOT NULL GROUP BY job_id) c
         ON c.job_id=j.id
       ORDER BY j.created_at DESC,i.ordinal`,
    ).map((r) => {
      const pull = r.available_pull_id ? readPullReview(r, str(r, 'available_pull_id')) : undefined;
      const job: Job = {
        id: str(r, 'job_id'),
        planId: str(r, 'plan_id'),
        itemId: str(r, 'id'),
        accountId: str(r, 'account_id'),
        status: str(r, 'status') as Job['status'],
        blockedReason: r.blocked_reason ? (str(r, 'blocked_reason') as Job['blockedReason']) : undefined,
        target: readTarget(r),
        reason: str(r, 'reason'),
        note: r.job_note ? str(r, 'job_note') : undefined,
        origin: str(r, 'origin') as Job['origin'],
        maxAttempts: Number(r.max_attempts ?? 0),
        notBefore:
          r.not_before && r.status === 'queued' && str(r, 'not_before') > at
            ? str(r, 'not_before')
            : undefined,
        detail:
          pull && r.status === 'complete'
            ? completedPullDetail(pull, !!r.satisfied_from_cache)
            : r.status === 'complete' && r.resolved_pull_id
              ? 'Pull removed from library.'
              : str(r, 'blocked_detail'),
        pullId: r.resolved_pull_id ? str(r, 'resolved_pull_id') : undefined,
        pull,
        fromCache: !!r.satisfied_from_cache,
        attempt: Number(r.attempt),
        updatedAt: str(r, 'updated_at'),
      };
      const claude = readSpend(r);
      return claude ? { ...job, claude } : job;
    });
  }
  /**
   * What Claude has cost in the calendar month of `monthStart` (any ISO date in it), by the price
   * list. The month's spending limit is checked against this, and it is the same figure the top bar
   * shows. Each reply is counted in the month it was recorded (`claude_months`, kept by
   * `runs.save`), so a run begun last month and continued in this one counts here for what it
   * costs here. Deleting content does not touch it.
   */
  monthSpend(monthStart: string): { input: number; output: number; estCostUsd: number } {
    const r = this.one(
      'SELECT input_tokens i,output_tokens o,est_cost_usd c FROM claude_months WHERE month=?',
      monthStart.slice(0, 7),
    );
    return { input: Number(r?.i ?? 0), output: Number(r?.o ?? 0), estCostUsd: Number(r?.c ?? 0) };
  }
  /**
   * The last finished pulls, newest first: how many there were, how many Claude was asked to help
   * with, and what it cost on them. The queue projects what is still to run from this. A pull whose
   * Claude cost is unknown (a model with no listed price) is left out rather than counted as free.
   */
  claudeHistory(limit = HISTORY_PULLS): ClaudeOutlook['history'] {
    const r = this.one(
      `SELECT COUNT(*) pulls,COALESCE(SUM(runs>0),0) helped,COALESCE(SUM(cost),0) cost FROM (
         SELECT (SELECT COUNT(*) FROM agent_runs r WHERE r.job_id=j.id) runs,
                (SELECT COALESCE(SUM(est_cost_usd),0) FROM agent_runs r WHERE r.job_id=j.id) cost,
                (SELECT COALESCE(SUM(${UNPRICED}),0) FROM agent_runs r WHERE r.job_id=j.id) unpriced
         FROM queue_jobs j WHERE j.status IN ('complete','blocked','failed')
         ORDER BY j.updated_at DESC LIMIT ?)
       WHERE unpriced=0`,
      limit,
    );
    return {
      pulls: Number(r?.pulls ?? 0),
      helped: Number(r?.helped ?? 0),
      estCostUsd: Number(r?.cost ?? 0),
    };
  }
  job(id: string) {
    const j = this.jobs().find((j) => j.id === id);
    if (!j) throw Error('Job not found.');
    return j;
  }
  finish(
    id: string,
    status: 'complete' | 'failed' | 'blocked' | 'cancelled',
    detail: string,
    reason: string | null = null,
    pull: string | null = null,
  ) {
    this.run(
      'UPDATE queue_jobs SET status=?,blocked_detail=?,blocked_reason=?,updated_at=?,finished_at=? WHERE id=?',
      status,
      detail,
      reason,
      now(),
      now(),
      id,
    );
    this.run(
      'UPDATE pull_items SET result=?,result_detail=?,resolved_pull_id=? WHERE id IN (SELECT item_id FROM job_items WHERE job_id=?)',
      status,
      detail,
      pull,
      id,
    );
    this.reconcile();
  }
  summary(r: Row): Pull {
    return {
      ...readPullReview(r, str(r, 'id')),
      target: readTarget(r),
      title: str(r, 'code_title'),
      headerLine: str(r, 'header_line'),
      sourceUrl: str(r, 'source_url'),
      accountId: str(r, 'account_id'),
      accountLabel: str(r, 'account_label'),
      isSample: !!r.is_sample,
      isModelText: !!r.is_model_text,
      status: str(r, 'verify_status'),
      changed: !!r.text_changed,
      dismissed: !!r.dismissed_at,
    };
  }
  pulls(query = '') {
    const words = [...new Set(query.match(/[\p{L}\p{N}]+/gu))];
    const select = `SELECT ${listed} FROM pulls WHERE ${active}`;
    return (
      words.length
        ? this.all(
            `${select} AND id IN (SELECT pull_id FROM pulls_fts WHERE pulls_fts MATCH ?) ORDER BY pulled_at DESC`,
            // FTS5 combines adjacent prefix terms with an implicit AND.
            words.map((w) => '"' + w + '"*').join(' '),
          )
        : this.all(`${select} ORDER BY pulled_at DESC`)
    ).map((r) => this.summary(r));
  }
  /**
   * Take a request or a pull off the home screen's recent list, or every one when no ID is given.
   * Nothing else changes. A request still working or waiting for an answer stays on the list.
   */
  dismiss(list: 'requests' | 'pulls', id?: string) {
    const at = now();
    if (list === 'pulls') {
      if (id) this.run('UPDATE pulls SET dismissed_at=? WHERE id=? AND dismissed_at IS NULL', at, id);
      else this.run('UPDATE pulls SET dismissed_at=? WHERE dismissed_at IS NULL', at);
      return;
    }
    const finished = "status NOT IN ('running','awaiting_user') AND dismissed_at IS NULL";
    if (!id) {
      this.run(`UPDATE agent_runs SET dismissed_at=? WHERE ${finished}`, at);
      return;
    }
    const row = this.one('SELECT status FROM agent_runs WHERE id=?', id);
    if (!row) throw Error('Request not found.');
    if (row.status === 'running' || row.status === 'awaiting_user')
      throw Error('This request is still working. Stop it first.');
    this.run(`UPDATE agent_runs SET dismissed_at=? WHERE id=? AND ${finished}`, at, id);
  }
  /**
   * Delete everything the user pulled, planned, queued or asked, and the activity log. Accounts and
   * their session records, settings and the site catalog stay. A request's row keeps only its token
   * counts and cost, so this month's usage stays true; rows without request text are not listed.
   *
   * The rows go in one transaction. After it, what still holds their text goes too, as far as it
   * can: the copies of the database made before an update (`<file>.bak-<n>`), and the pages the
   * deleted rows leave behind in the file. Neither can fail the deletion. Resolves to the backup
   * files that could not be removed, as when another program has one open.
   */
  clearContent(): string[] {
    this.tx(() => {
      for (const sql of [
        // The facts a plan run gathered from the user's notes, kept under one key per run.
        `DELETE FROM settings WHERE substr(key,1,${RUN_FACTS_PREFIX.length})='${RUN_FACTS_PREFIX}'`,
        'DELETE FROM job_items',
        'DELETE FROM queue_jobs',
        'DELETE FROM reissues',
        'DELETE FROM artifacts',
        'DELETE FROM bundles',
        `UPDATE agent_runs SET request_text=NULL, plan_id=NULL, messages_json='[]',
           pending_question_json=NULL, log_json='[]', summary=NULL,
           result_json='{"pullIds":[],"jobIds":[]}', options_json='{"includeDocx":false,"forceRefresh":false}',
           dismissed_at=NULL,
           status=CASE WHEN status IN ('running','awaiting_user') THEN 'cancelled' ELSE status END`,
        'DELETE FROM pull_items',
        'DELETE FROM plans',
        'DELETE FROM projects',
        'DELETE FROM pulls_fts',
        'UPDATE pulls SET superseded_by=NULL, derived_from=NULL',
        'DELETE FROM pulls',
        'DELETE FROM logs',
      ])
        this.db.exec(sql);
    });
    const left = this.removeBackups();
    try {
      // Deleted rows stay readable in the file's free pages and in its write-ahead log until the
      // file is rebuilt. Rebuild it, then empty the log.
      this.db.exec('VACUUM');
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } catch {
      // No room to rebuild, or the file is busy: the rows are gone all the same.
    }
    return left;
  }
  /**
   * Remove the copies of the database made before an update. Each holds every pull's text as of
   * that update. One that cannot be removed is left and named in the result; never throws.
   * `remove` is replaceable for tests.
   */
  removeBackups(
    remove: (file: string) => void = (file) =>
      // `recursive` is what makes Node try again while another program holds the file.
      rmSync(file, { force: true, recursive: true, maxRetries: 3, retryDelay: 100 }),
  ): string[] {
    if (this.file === ':memory:') return [];
    const folder = path.dirname(this.file),
      prefix = path.basename(this.file) + '.bak-';
    const left: string[] = [];
    let names: string[] = [];
    try {
      names = readdirSync(folder).filter((name) => name.startsWith(prefix));
    } catch {
      // No folder to read: nothing to remove.
    }
    for (const name of names) {
      try {
        remove(path.join(folder, name));
      } catch {
        left.push(name);
      }
    }
    return left;
  }
  /**
   * The runs the screens are given: the newest `recent` of any kind, and every run that is still
   * working or waiting for the user's answer, however many newer ones there are. The queue's own
   * runs can outnumber the user's, and a question must never drop out of sight. Newest first.
   */
  shownRuns(recent = 12): RunRecord[] {
    return this.all(
      `SELECT * FROM agent_runs WHERE request_text IS NOT NULL AND (
         status IN ('running','awaiting_user') OR id IN (
           SELECT id FROM agent_runs WHERE request_text IS NOT NULL ORDER BY created_at DESC LIMIT ?))
       ORDER BY created_at DESC`,
      recent,
    ).map(readRun);
  }
  /** Requests the user took off the home screen's recent list. */
  dismissedRuns(): Set<string> {
    return new Set(
      this.all('SELECT id FROM agent_runs WHERE dismissed_at IS NOT NULL').map((r) => str(r, 'id')),
    );
  }
  pullRow(id: string) {
    const r = this.one("SELECT * FROM pulls WHERE id=? AND status!='deleted'", id);
    if (!r) throw Error('Pull not found.');
    return r;
  }
  /**
   * Remove a pull from the library. When it was the current revision of its exact key, the newest
   * earlier revision of that key that is still kept becomes current again, in the same step: the
   * library and reuse fall back to it instead of holding nothing. Resolves to that revision's ID.
   * The pull's documents stay on disk, in the trash, until the user empties it.
   */
  deletePull(id: string): string | undefined {
    return this.tx(() => {
      const row = this.pullRow(id);
      this.run("UPDATE pulls SET status='deleted',removed_at=? WHERE id=?", now(), id);
      if (row.status !== 'active') return undefined;
      const earlier = this.one(
        `SELECT id FROM pulls WHERE status='superseded' AND verify_status IN ('verified','verified_with_warnings')
         AND ${sameKey}
         ORDER BY (superseded_by IS ?) DESC, pulled_at DESC LIMIT 1`,
        ...keyColumns.map((c) => str(row, c)),
        // The revision this one replaced comes first; otherwise the newest that is left.
        id,
      );
      if (!earlier) return undefined;
      this.run("UPDATE pulls SET status='active',superseded_by=NULL WHERE id=?", str(earlier, 'id'));
      return str(earlier, 'id');
    });
  }
  /**
   * The trash: pulls removed from the library whose documents are still on disk, the one removed
   * last first. Emptying the trash deletes those documents (`Library.emptyTrash`); until then each
   * can be put back (`putBack`).
   */
  trash(): TrashedPull[] {
    return this.all(
      `SELECT ${listed}, removed_at FROM pulls p WHERE status='deleted'
       AND EXISTS (SELECT 1 FROM artifacts a WHERE a.pull_id=p.id)
       ORDER BY removed_at IS NULL, removed_at DESC, pulled_at DESC`,
    ).map((r) => ({
      ...this.summary(r),
      removedAt: r.removed_at ? str(r, 'removed_at') : undefined,
    }));
  }
  /**
   * Put a pull from the trash back in the library. It is the current pull of its section again
   * when it is newer than the one that is current now, or when the section has none; the one it
   * takes over from becomes an earlier version, as when a newer pull is saved. Otherwise it comes
   * back as an earlier version. Its documents were never touched, so nothing is made again.
   */
  putBack(id: string): { current: boolean } {
    return this.tx(() => {
      const row = this.one("SELECT * FROM pulls WHERE id=? AND status='deleted'", id);
      if (!row) throw Error('This pull is not in the trash.');
      if (!this.one('SELECT 1 FROM artifacts WHERE pull_id=?', id))
        throw Error(
          'The documents of this pull were deleted when the trash was emptied. Pull the section again.',
        );
      const current = this.one(
        `SELECT id, pulled_at FROM pulls WHERE status='active' AND ${sameKey}`,
        ...keyColumns.map((c) => str(row, c)),
      );
      const verified = ['verified', 'verified_with_warnings'].includes(str(row, 'verify_status'));
      if (verified && (!current || str(row, 'pulled_at') > str(current, 'pulled_at'))) {
        // Exactly one pull of a key is current: the one it takes over from steps down first.
        if (current)
          this.run(
            "UPDATE pulls SET status='superseded',superseded_by=? WHERE id=?",
            id,
            str(current, 'id'),
          );
        this.run("UPDATE pulls SET status='active',superseded_by=NULL,removed_at=NULL WHERE id=?", id);
        return { current: true };
      }
      this.run(
        "UPDATE pulls SET status='superseded',superseded_by=coalesce(superseded_by,?),removed_at=NULL WHERE id=?",
        current ? str(current, 'id') : null,
        id,
      );
      return { current: false };
    });
  }
  artifact(id: string, kind: string) {
    const r = this.one('SELECT path FROM artifacts WHERE pull_id=? AND kind=?', id, kind);
    if (!r) throw Error('Artifact unavailable.');
    return str(r, 'path');
  }
  saveResult(s: StoredResult) {
    const t = s.target,
      m = s.tree.meta,
      raw = s.rawLines.join('\n'),
      site = s.isSample ? 'reference' : 'upcodes',
      old = this.find(t, site);
    if (
      !s.accountLabel.trim() ||
      !m.sourceUrl ||
      !m.pulledAt ||
      !m.extractorVersion ||
      !m.headerLine ||
      !m.codeTitle ||
      !s.appVersion ||
      !['verified', 'verified_with_warnings'].includes(s.report.status)
    )
      throw Error('A verified document and complete provenance are required.');
    const model = /^Adopts Without Amendments(?:\s|$)/im.test(m.adoptionBannerRaw ?? '');
    if (t.textBasis === 'model_via_unamended_page' && !model)
      throw Error('The source lacks a confirmed unamended adoption banner.');
    if (old) this.run("UPDATE pulls SET status='superseded' WHERE id=?", str(old, 'id'));
    this.run(
      `INSERT INTO pulls(id,site_id,jurisdiction,code_id,edition,target_canonical,scope_kind,scope_hash,source_url,pulled_at,account_id,account_label,adoption_banner_raw,is_model_text,code_title,header_line,app_version,extractor_version,adapter_version,tree_json,raw_text,raw_line_count,verify_status,verify_report_json,needs_review,is_sample,text_changed,derived_from,custom_scope_json,text_basis,note,adoption_table_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      s.id,
      site,
      t.jurisdiction,
      t.codeId,
      t.edition,
      t.section,
      t.scope,
      scopeHash(t),
      m.sourceUrl,
      m.pulledAt,
      s.accountId,
      s.accountLabel,
      m.adoptionBannerRaw ?? null,
      +model,
      m.codeTitle,
      m.headerLine,
      s.appVersion,
      m.extractorVersion,
      s.adapterVersion ?? (s.isSample ? 'legacy-reference' : m.extractorVersion),
      JSON.stringify(s.tree),
      raw,
      s.rawLines.length,
      s.report.status,
      JSON.stringify(s.report),
      +(s.report.status === 'verified_with_warnings'),
      +s.isSample,
      +(!!old && old.raw_text !== raw),
      s.derivedFrom ?? null,
      t.scope === 'custom' ? JSON.stringify(t.selection) : null,
      t.textBasis,
      s.note ?? null,
      s.adoptionTable ? JSON.stringify(s.adoptionTable) : null,
    );
    if (old) this.run('UPDATE pulls SET superseded_by=? WHERE id=?', s.id, str(old, 'id'));
    for (const a of s.artifacts)
      this.run(
        'INSERT INTO artifacts(id,pull_id,kind,path,sha256,bytes,created_at) VALUES(?,?,?,?,?,?,?)',
        randomUUID(),
        s.id,
        a.kind,
        a.relative,
        a.sha,
        a.bytes,
        now(),
      );
  }

  // ───────── Queue (automated mode) ─────────
  /** Accounts that are signed in and hold a job that may start now. */
  runnableAccounts(at = now()): string[] {
    return this.all(
      `SELECT DISTINCT j.account_id FROM queue_jobs j JOIN accounts a ON a.id=j.account_id
       WHERE j.status='queued' AND a.status='ok' AND (j.not_before IS NULL OR j.not_before<=?)
       ORDER BY j.priority,j.created_at`,
      at,
    ).map((r) => str(r, 'account_id'));
  }
  /** Queued jobs an account may start now, in scheduling order. */
  queuedJobs(accountId: string, at = now()): Job[] {
    const ids = this.all(
      `SELECT id FROM queue_jobs WHERE account_id=? AND status='queued' AND (not_before IS NULL OR not_before<=?)
       ORDER BY priority,created_at`,
      accountId,
      at,
    ).map((r) => str(r, 'id'));
    const all = this.jobs(at);
    return ids.map((id) => all.find((j) => j.id === id)).filter((j): j is Job => !!j);
  }
  /** The next time a deferred job becomes runnable, if any. */
  nextWake(at = now()): string | undefined {
    const r = this.one(
      "SELECT MIN(not_before) AS t FROM queue_jobs WHERE status='queued' AND not_before>?",
      at,
    );
    return r?.t ? str(r, 't') : undefined;
  }
  /** Compare-and-swap a job's state. A crash or a second scheduler can never apply a stale transition. */
  moveJob(
    id: string,
    from: Job['status'],
    to: Job['status'],
    detail: string,
    countAttempt = false,
  ): boolean {
    // A failed job is closed, so another job for the same pull may have been queued since.
    if (from === 'failed') this.requireNoOpenSibling(id);
    const result = this.run(
      `UPDATE queue_jobs SET status=?,blocked_detail=?,blocked_reason=NULL,updated_at=?,
       attempt=attempt+?,started_at=COALESCE(started_at,?) WHERE id=? AND status=?`,
      to,
      detail,
      now(),
      countAttempt ? 1 : 0,
      now(),
      id,
      from,
    );
    return Number(result.changes) === 1;
  }
  /** Return a running job to the queue, optionally not before a later time. */
  requeue(id: string, detail: string, notBefore?: string, refundAttempt = false) {
    this.run(
      `UPDATE queue_jobs SET status='queued',blocked_reason=NULL,blocked_detail=?,not_before=?,updated_at=?,
       attempt=MAX(attempt-?,0) WHERE id=? AND status IN ('queued','searching','extracting','checking')`,
      detail,
      notBefore ?? null,
      now(),
      refundAttempt ? 1 : 0,
      id,
    );
  }
  /** Small resumable facts about a job, e.g. that a search for its page was already tried. */
  jobCheckpoint(id: string, patch?: Record<string, unknown>): Record<string, unknown> {
    const row = this.one('SELECT checkpoint_json FROM queue_jobs WHERE id=?', id);
    const current = row ? obj<Record<string, unknown>>(row, 'checkpoint_json', {}) : {};
    if (!patch) return current;
    const next = { ...current, ...patch };
    this.run('UPDATE queue_jobs SET checkpoint_json=? WHERE id=?', JSON.stringify(next), id);
    return next;
  }
  jobNote(id: string, note: string | undefined) {
    this.run('UPDATE queue_jobs SET note=? WHERE id=?', note ?? null, id);
  }
  /**
   * The queue holds one open job for a pull (the same section, account, text basis and refresh
   * choice). A failed job is closed, so a later request may have queued the same pull again; the
   * failed one cannot then be opened beside it. Say so in words, before the database refuses.
   */
  requireNoOpenSibling(id: string) {
    const sibling = this.one(
      `SELECT s.status FROM queue_jobs j JOIN queue_jobs s ON s.dedup_key=j.dedup_key AND s.id!=j.id
       WHERE j.id=? AND s.status IN ${OPEN_JOB} LIMIT 1`,
      id,
    );
    if (!sibling) return;
    const state =
      sibling.status === 'blocked'
        ? 'stopped and waiting for you'
        : sibling.status === 'queued'
          ? 'waiting'
          : 'running';
    throw Error(
      `This pull is already in the queue as another job, which is ${state}. Use that job, or cancel it and try this one again.`,
    );
  }
  /** Put a stopped job back in the queue for the same account. */
  retryJob(id: string) {
    this.requireNoOpenSibling(id);
    this.tx(() => this.resetJob(id));
  }
  /** Inside the caller's transaction. */
  private resetJob(id: string) {
    this.run(
      "UPDATE queue_jobs SET status='queued',attempt=0,blocked_reason=NULL,not_before=NULL,finished_at=NULL,checkpoint_json='{}',updated_at=?,blocked_detail='Waiting in the queue.' WHERE id=?",
      now(),
      id,
    );
    this.run(
      "UPDATE plans SET status='approved',completed_at=NULL WHERE id IN (SELECT plan_id FROM pull_items WHERE id IN (SELECT item_id FROM job_items WHERE job_id=?))",
      id,
    );
    this.run(
      'UPDATE pull_items SET result=NULL,result_detail=NULL WHERE id IN (SELECT item_id FROM job_items WHERE job_id=?)',
      id,
    );
  }
  /**
   * Move a stopped job to another of the user's accounts. Only ever called for an explicit user
   * action: nothing in the app reassigns work on its own.
   */
  reassignJob(id: string, accountId: string) {
    this.account(accountId);
    const row = this.one('SELECT dedup_key,account_id,status FROM queue_jobs WHERE id=?', id);
    if (!row) throw Error('Job not found.');
    if (!['blocked', 'failed'].includes(str(row, 'status')))
      throw Error('Only a blocked or failed job can be moved to another account.');
    const key = str(row, 'dedup_key').split('|');
    // exact key (7 parts) | account | text basis | refresh
    key[7] = accountId;
    if (
      this.one(
        "SELECT id FROM queue_jobs WHERE dedup_key=? AND id!=? AND status IN ('queued','searching','extracting','checking','blocked')",
        key.join('|'),
        id,
      )
    )
      throw Error('That account already has this pull waiting.');
    // One step: the job either moves and returns to the queue, or nothing changes.
    this.tx(() => {
      this.run(
        'UPDATE queue_jobs SET account_id=?,dedup_key=? WHERE id=?',
        accountId,
        key.join('|'),
        id,
      );
      this.run(
        'UPDATE pull_items SET account_id=? WHERE id IN (SELECT item_id FROM job_items WHERE job_id=?)',
        accountId,
        id,
      );
      this.resetJob(id);
    });
  }
  /** Hold every waiting pull of an account until a time, e.g. while the network is down. */
  deferAccount(accountId: string, until: string) {
    this.run(
      "UPDATE queue_jobs SET not_before=?,updated_at=? WHERE account_id=? AND status='queued' AND (not_before IS NULL OR not_before<?)",
      until,
      now(),
      accountId,
      until,
    );
  }
  setAccountStatus(id: string, status: 'needs_login' | 'ok' | 'expired' | 'blocked') {
    this.run('UPDATE accounts SET status=?,updated_at=? WHERE id=?', status, now(), id);
  }
  log(entry: {
    level: 'info' | 'warn' | 'error';
    component: string;
    event: string;
    jobId?: string;
    pullId?: string;
    accountId?: string;
    runId?: string;
    data?: string;
  }) {
    this.run(
      'INSERT INTO logs(ts,level,component,event,job_id,pull_id,account_id,run_id,data_json) VALUES(?,?,?,?,?,?,?,?,?)',
      now(),
      entry.level,
      entry.component,
      entry.event,
      entry.jobId ?? null,
      entry.pullId ?? null,
      entry.accountId ?? null,
      entry.runId ?? null,
      entry.data ?? null,
    );
  }
  logs(limit = 5000): Row[] {
    return this.all('SELECT * FROM logs ORDER BY id DESC LIMIT ?', limit);
  }
  trimLogs(keep = 20_000) {
    this.run('DELETE FROM logs WHERE id <= (SELECT MAX(id) FROM logs) - ?', keep);
  }

  // ───────── Site catalog ─────────
  catalogGet(siteId: string, kind: string, key: string) {
    const r = this.one(
      'SELECT value_json,fetched_at FROM catalog WHERE site_id=? AND kind=? AND key=?',
      siteId,
      kind,
      key,
    );
    return r
      ? { value: JSON.parse(str(r, 'value_json')) as unknown, fetchedAt: str(r, 'fetched_at') }
      : undefined;
  }
  catalogSet(siteId: string, kind: string, key: string, value: unknown) {
    this.run(
      `INSERT INTO catalog(site_id,kind,key,value_json,fetched_at) VALUES(?,?,?,?,?)
       ON CONFLICT(site_id,kind,key) DO UPDATE SET value_json=excluded.value_json,fetched_at=excluded.fetched_at`,
      siteId,
      kind,
      key,
      JSON.stringify(value),
      now(),
    );
  }
  catalogList(siteId: string, kind: string, prefix = '') {
    return this.all(
      "SELECT key,value_json,fetched_at FROM catalog WHERE site_id=? AND kind=? AND key LIKE ? ESCAPE '\\' ORDER BY key",
      siteId,
      kind,
      prefix.replace(/[\\%_]/g, '\\$&') + '%',
    ).map((r) => ({
      key: str(r, 'key'),
      value: JSON.parse(str(r, 'value_json')) as unknown,
      fetchedAt: str(r, 'fetched_at'),
    }));
  }

  /** Claude runs. The transcript column is opaque JSON owned by the agent runtime. */
  readonly runs: RunStore = {
    create: (r) => {
      this.run(
        'INSERT INTO agent_runs(id,kind,status,messages_json,model,created_at,updated_at) VALUES(?,?,?,?,?,?,?)',
        r.id,
        r.kind,
        r.status,
        '[]',
        r.model,
        r.createdAt,
        r.updatedAt,
      );
      this.runs.save(r);
    },
    save: (r) => {
      const plan = r.result.planId && this.one('SELECT id FROM plans WHERE id=?', r.result.planId);
      // What this save adds to the run's usage is counted in the month it is recorded in. A run's
      // usage only grows; a smaller figure than the one stored adds nothing.
      const before = this.one(
        'SELECT input_tokens+cache_read_tokens+cache_write_tokens i,output_tokens o,est_cost_usd c FROM agent_runs WHERE id=?',
        r.id,
      );
      const grown = (now: number, was: unknown) => Math.max(0, now - Number(was ?? 0));
      const added = {
        input: grown(r.usage.input + r.usage.cacheRead + r.usage.cacheWrite, before?.i),
        output: grown(r.usage.output, before?.o),
        cost: grown(r.usage.estCostUsd, before?.c),
      };
      if (added.input || added.output || added.cost)
        this.run(
          `INSERT INTO claude_months(month,input_tokens,output_tokens,est_cost_usd) VALUES(?,?,?,?)
           ON CONFLICT(month) DO UPDATE SET input_tokens=input_tokens+excluded.input_tokens,
             output_tokens=output_tokens+excluded.output_tokens,
             est_cost_usd=est_cost_usd+excluded.est_cost_usd`,
          r.updatedAt.slice(0, 7),
          added.input,
          added.output,
          added.cost,
        );
      this.run(
        `UPDATE agent_runs SET status=?,request_text=?,plan_id=?,messages_json=?,pending_question_json=?,model=?,
         iterations=?,input_tokens=?,output_tokens=?,cache_read_tokens=?,cache_write_tokens=?,est_cost_usd=?,
         log_json=?,summary=?,result_json=?,options_json=?,prompt_hash=?,job_id=?,updated_at=? WHERE id=?`,
        r.status,
        r.request,
        plan ? r.result.planId! : null,
        JSON.stringify(r.messages),
        r.question ? JSON.stringify(r.question) : null,
        r.model,
        r.usage.iterations,
        r.usage.input,
        r.usage.output,
        r.usage.cacheRead,
        r.usage.cacheWrite,
        r.usage.estCostUsd,
        JSON.stringify(r.log.slice(-200)),
        r.summary ?? null,
        JSON.stringify(r.result),
        JSON.stringify(r.options),
        r.promptHash,
        r.jobId ?? null,
        r.updatedAt,
        r.id,
      );
    },
    get: (id) => {
      const row = this.one('SELECT * FROM agent_runs WHERE id=?', id);
      return row ? readRun(row) : undefined;
    },
    // A row without request text was recorded by 0.1.x. It counts toward usage and is not a
    // request this version can show.
    list: (limit) =>
      this.all(
        'SELECT * FROM agent_runs WHERE request_text IS NOT NULL ORDER BY created_at DESC LIMIT ?',
        limit,
      ).map(readRun),
  };
}
/** The question as this version records it. Anything else in the column is not a question. */
function readQuestion(r: Row): RunRecord['question'] {
  const value = obj<unknown>(r, 'pending_question_json', undefined);
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const { text, options, allowFreeText, kind } = value as Record<string, unknown>;
  if (typeof text !== 'string' || !Array.isArray(options)) return undefined;
  const offered = options.filter((option): option is string => typeof option === 'string');
  return {
    text,
    options: offered,
    allowFreeText: allowFreeText === true || !offered.length,
    kind: kind === 'budget' ? 'budget' : 'question',
  };
}
function readLog(r: Row): RunRecord['log'] {
  const value = obj<unknown>(r, 'log_json', []);
  if (!Array.isArray(value)) return [];
  return value.filter(
    (line): line is RunRecord['log'][number] =>
      !!line && typeof line.at === 'string' && typeof line.text === 'string',
  );
}
function readRun(r: Row): RunRecord {
  const result = obj<Partial<RunRecord['result']>>(r, 'result_json', {});
  const options = obj<Partial<RunRecord['options']>>(r, 'options_json', {});
  const messages = obj<unknown>(r, 'messages_json', []);
  return {
    id: str(r, 'id'),
    kind: str(r, 'kind') as RunRecord['kind'],
    status: str(r, 'status') as RunRecord['status'],
    request: str(r, 'request_text'),
    model: str(r, 'model'),
    messages: Array.isArray(messages) ? messages : [],
    question: readQuestion(r),
    log: readLog(r),
    summary: r.summary ? str(r, 'summary') : undefined,
    result: {
      planId: result.planId ?? (r.plan_id ? str(r, 'plan_id') : undefined),
      pullIds: result.pullIds ?? [],
      jobIds: result.jobIds ?? [],
    },
    options: {
      ...options,
      includeDocx: !!options.includeDocx,
      forceRefresh: !!options.forceRefresh,
    },
    usage: {
      iterations: Number(r.iterations ?? 0),
      input: Number(r.input_tokens ?? 0),
      output: Number(r.output_tokens ?? 0),
      cacheRead: Number(r.cache_read_tokens ?? 0),
      cacheWrite: Number(r.cache_write_tokens ?? 0),
      estCostUsd: Number(r.est_cost_usd ?? 0),
    },
    ...(r.job_id ? { jobId: str(r, 'job_id') } : {}),
    promptHash: str(r, 'prompt_hash'),
    createdAt: str(r, 'created_at'),
    updatedAt: str(r, 'updated_at'),
  };
}
