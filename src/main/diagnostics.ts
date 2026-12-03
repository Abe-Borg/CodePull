import { toolTally } from '../agent/runtime';
import type { RunRecord } from '../agent/services';
import type { Store } from '../db/store';
import type { VerifyReport } from '../document/verify';
import type { Account, AccountPace, Job, Plan } from '../shared/bridge';
import { unitName } from '../shared/units';
import { quietMessage } from './log';

/**
 * The diagnostics export: what a run did, built from the database and the activity log. Every
 * file holds codes, counts, times, IDs, section numbers and page addresses without queries. None
 * holds code text, what the user typed, what Claude wrote, a password or the API key. Pure apart
 * from reading the store, so the tests build an export without a window or a dialog.
 */

/** What a saved pull's checks came to: codes, counts and block IDs, never a warning's words. */
export interface VerifySummary {
  status: VerifyReport['status'];
  /** Checks that did not pass, by ID. */
  failed?: string[];
  skipped?: string[];
  /** Each warning code and how often it was raised. */
  warnings: Record<string, number>;
  /** The first blocks each warning names. */
  blocks?: Record<string, string[]>;
  /** How the reader placed boundaries it could not confirm, as the reader's own names for it. */
  heuristics?: string[];
  stats: Record<string, number>;
  /** Tables printed smaller or on a landscape page. */
  layout?: { tables: number; scaled: number; landscape: number; whole: number; smallest?: number };
  verifier?: string;
}
const codeOf = (value: unknown) =>
  typeof value === 'string' && /^[\w.-]{1,60}$/.test(value) ? value : 'other';
const isId = (value: unknown): value is string =>
  typeof value === 'string' && /^[\w-]{1,60}$/.test(value);

export function verifySummary(report: VerifyReport): VerifySummary {
  const checks = Object.entries(report.checks ?? {});
  const failed = checks.filter(([, c]) => !c.ok).map(([id]) => codeOf(id));
  const skipped = checks.filter(([, c]) => c.ok && c.skipped).map(([id]) => codeOf(id));
  const warnings: Record<string, number> = {};
  const blocks: Record<string, string[]> = {};
  const heuristics: string[] = [];
  for (const w of report.warnings ?? []) {
    const code = codeOf(w.code);
    warnings[code] = (warnings[code] ?? 0) + 1;
    if (isId(w.blockId)) {
      const list = (blocks[code] ??= []);
      if (list.length < 8) list.push(w.blockId);
    }
    // A heuristic's message is the reader's own name for it, e.g. "visual_section_boundary".
    if (code === 'heuristic' && /^[a-z0-9_]{1,60}$/.test(w.message) && !heuristics.includes(w.message))
      heuristics.push(w.message);
  }
  const stats: Record<string, number> = {};
  for (const [key, value] of Object.entries(report.stats ?? {}))
    if (typeof value === 'number') stats[key] = value;
  const tables = Object.values(report.layout?.tables ?? {});
  const scales = tables.map((t) => t.scale).filter((n) => typeof n === 'number' && n < 1);
  return {
    status: report.status,
    ...(failed.length && { failed }),
    ...(skipped.length && { skipped }),
    warnings,
    ...(Object.keys(blocks).length && { blocks }),
    ...(heuristics.length && { heuristics }),
    stats,
    ...(tables.length && {
      layout: {
        tables: tables.length,
        scaled: scales.length,
        landscape: tables.filter((t) => t.landscape).length,
        whole: tables.filter((t) => t.whole).length,
        ...(scales.length && { smallest: Math.min(...scales) }),
      },
    }),
    ...(typeof report.verifierVersion === 'string' && { verifier: report.verifierVersion }),
  };
}

/** One line of the activity log, its data read back. */
export interface LogLine {
  id: number;
  ts: string;
  level: string;
  component: string;
  event: string;
  jobId?: string;
  pullId?: string;
  accountId?: string;
  runId?: string;
  data: Record<string, unknown>;
}
/** The store's log rows, newest first, as lines oldest first. */
export function logLines(rows: readonly Record<string, unknown>[]): LogLine[] {
  const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined);
  return rows
    .map((r) => {
      let data: Record<string, unknown> = {};
      try {
        const parsed = r.data_json ? JSON.parse(String(r.data_json)) : {};
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) data = parsed;
      } catch {
        // A line whose data does not read is kept without it.
      }
      return {
        id: Number(r.id),
        ts: String(r.ts),
        level: String(r.level),
        component: String(r.component),
        event: String(r.event),
        ...(text(r.job_id) && { jobId: text(r.job_id) }),
        ...(text(r.pull_id) && { pullId: text(r.pull_id) }),
        ...(text(r.account_id) && { accountId: text(r.account_id) }),
        ...(text(r.run_id) && { runId: text(r.run_id) }),
        data,
      };
    })
    .sort((a, b) => a.id - b.id);
}

/** Lines that end one run of a job, whichever way. Each carries the run's time and stages. */
const ENDS = new Set([
  'job.complete',
  'job.blocked',
  'job.error',
  'job.reserved',
  'job.chapter_deleted',
  'job.requeued',
  'job.stopped',
]);
const CLAUDE_STAGES = ['claude_search', 'claude_look'];

/** Where one job's time went, over every time it ran, from its log lines. */
export interface JobTimeline {
  /** How many times it started. */
  runs: number;
  /** Time from each start to its end, added up. */
  ms: number;
  stages: Record<string, number>;
  /** Waiting for pacing before its page loads, Claude's excepted. */
  pacingMs: number;
  /** Its page loads, from the request to the page being read in, Claude's excepted. */
  loadingMs: number;
  /** Scrolling through pages so all of them loaded. */
  scrollMs: number;
  /**
   * Pictures: waiting for those the page was still fetching, capturing figures, and capturing the
   * source of flagged blocks for review.
   */
  picturesMs: number;
  pageLoads: number;
  failedLoads: number;
  /** Scrolls that did not reach a page's end with nothing more loading. */
  scrollsIncomplete: number;
  /** Lines and reader signals of the last section read. */
  lines?: number;
  signals?: string[];
  /** Chapter pages opened that did not print the section. */
  misses: number;
  requeues: Record<string, number>;
  /** Page trouble met while it ran: failed loads, crashes, pages that stopped answering. */
  problems: Record<string, number>;
  reused?: boolean;
  /**
   * Its last run has no end line: it was still working when the export was made, or the app
   * stopped without closing it (a crash). Its time runs to the export, or to the app's next start.
   */
  unfinished?: 'running' | 'interrupted';
  firstAt?: string;
  lastAt?: string;
  /** The line that ended its last run. */
  end?: LogLine;
}
const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

export function timelines(
  lines: readonly LogLine[],
  /** When the export is made: a run still working is timed up to it. */
  now: Date = new Date(),
): Map<string, JobTimeline> {
  const out = new Map<string, JobTimeline>();
  /** Runs that have started and not yet ended, by job: when, and the stage they are in. */
  const open = new Map<
    string,
    { at: number; stage: string; stageAt: number; stages: Record<string, number> }
  >();
  /** The last time the app started. A run begun before it and never ended was cut off by it. */
  let appStarted = 0;
  /** Close a run that has no end line at `at`, so its time counts like any other run's. */
  const cutOff = (t: JobTimeline, jobId: string, at: number, why: 'running' | 'interrupted') => {
    const run = open.get(jobId)!;
    open.delete(jobId);
    const end = Math.max(at, run.at);
    run.stages[run.stage] = (run.stages[run.stage] ?? 0) + Math.max(0, end - run.stageAt);
    t.ms += end - run.at;
    for (const [stage, ms] of Object.entries(run.stages)) t.stages[stage] = (t.stages[stage] ?? 0) + ms;
    t.unfinished = why;
  };
  const of = (jobId: string) => {
    let t = out.get(jobId);
    if (!t)
      out.set(
        jobId,
        (t = {
          runs: 0,
          ms: 0,
          stages: {},
          pacingMs: 0,
          loadingMs: 0,
          scrollMs: 0,
          picturesMs: 0,
          pageLoads: 0,
          failedLoads: 0,
          scrollsIncomplete: 0,
          misses: 0,
          requeues: {},
          problems: {},
        }),
      );
    return t;
  };
  for (const line of lines) {
    if (line.component === 'app' && line.event === 'started') appStarted = Date.parse(line.ts) || 0;
    if (!line.jobId) continue;
    const t = of(line.jobId);
    const d = line.data;
    const at = Date.parse(line.ts) || 0;
    t.firstAt ??= line.ts;
    t.lastAt = line.ts;
    if (line.event === 'job.started') {
      // A run that never ended before this one began was cut off by a restart.
      if (open.has(line.jobId))
        cutOff(t, line.jobId, appStarted > open.get(line.jobId)!.at ? appStarted : at, 'interrupted');
      t.runs++;
      t.unfinished = undefined;
      open.set(line.jobId, { at, stage: 'searching', stageAt: at, stages: {} });
    } else if (line.event === 'job.stage') {
      const run = open.get(line.jobId);
      if (run) {
        run.stages[run.stage] = (run.stages[run.stage] ?? 0) + Math.max(0, at - run.stageAt);
        run.stage = codeOf(d.to);
        run.stageAt = at;
      }
    } else if (line.event === 'job.reused') {
      t.reused = true;
      t.end = line;
    } else if (ENDS.has(line.event)) {
      open.delete(line.jobId);
      t.unfinished = undefined;
      t.ms += num(d.ms);
      for (const [stage, ms] of Object.entries((d.stages as Record<string, unknown>) ?? {}))
        t.stages[stage] = (t.stages[stage] ?? 0) + num(ms);
      if (line.event === 'job.requeued') {
        const why = codeOf(d.why);
        t.requeues[why] = (t.requeues[why] ?? 0) + 1;
      }
      t.end = line;
    } else if (line.event === 'page.load') {
      t.pageLoads++;
      if (d.outcome !== 'loaded' && d.outcome !== 'cancelled') t.failedLoads++;
      // Claude's own loads are inside its stage's time.
      if (!CLAUDE_STAGES.includes(String(d.during))) {
        t.pacingMs += num(d.pacedMs);
        t.loadingMs += num(d.loadMs);
      }
    } else if (line.event === 'page.paced') {
      if (!CLAUDE_STAGES.includes(String(d.during))) t.pacingMs += num(d.pacedMs);
    } else if (line.event === 'page.scrolled') {
      t.scrollMs += num(d.seconds) * 1000;
      if (d.complete === false) t.scrollsIncomplete++;
    } else if (line.event === 'page.pictures') t.picturesMs += num(d.seconds) * 1000;
    else if (line.event === 'page.figures' || line.event === 'page.review_pictures')
      t.picturesMs += num(d.ms);
    else if (line.event === 'extract.section') {
      t.lines = num(d.lines);
      t.signals = Array.isArray(d.signals) ? d.signals.map(codeOf) : undefined;
    } else if (line.event === 'section_not_on_page') t.misses++;
    if (
      line.component === 'site' &&
      (line.level === 'warn' || line.level === 'error') &&
      line.event !== 'page.load'
    )
      t.problems[line.event] = (t.problems[line.event] ?? 0) + 1;
  }
  // Runs with no end line: cut off by the app's next start, or still working at the export.
  for (const [jobId, run] of [...open]) {
    const crashed = appStarted > run.at;
    cutOff(
      out.get(jobId)!,
      jobId,
      crashed ? appStarted : now.getTime(),
      crashed ? 'interrupted' : 'running',
    );
  }
  return out;
}

/** A job's time in the columns the summary shows. The parts add up to the whole. */
export function breakdown(t: JobTimeline) {
  const claude = CLAUDE_STAGES.reduce((sum, stage) => sum + (t.stages[stage] ?? 0), 0);
  const checking = t.stages.checking ?? 0;
  const known = t.pacingMs + t.loadingMs + t.scrollMs + t.picturesMs + checking + claude;
  return {
    total: t.ms,
    pacing: t.pacingMs,
    loading: t.loadingMs,
    scrolling: t.scrollMs,
    pictures: t.picturesMs,
    checking,
    claude,
    other: Math.max(0, t.ms - known),
  };
}

/** A duration as people read it: "<0.1s", "0.4s", "12s", "3m 05s", "1h 02m". */
export function duration(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms)) return '–';
  if (ms <= 0) return '0s';
  if (ms < 100) return '<0.1s';
  if (ms < 1000) return (ms / 1000).toFixed(1) + 's';
  const s = Math.round(ms / 1000);
  if (s < 60) return s + 's';
  const m = Math.floor(s / 60);
  if (m < 60) return m + 'm ' + String(s % 60).padStart(2, '0') + 's';
  return Math.floor(m / 60) + 'h ' + String(m % 60).padStart(2, '0') + 'm';
}
const counted = (counts: Record<string, number>) =>
  Object.entries(counts)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([key, n]) => (n > 1 ? key + ' ×' + n : key))
    .join(', ');
const cell = (value: string) => value.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim() || '–';
const plural = (n: number, word: string) => n + ' ' + word + (n === 1 ? '' : 's');
const money = (usd: number) => '$' + (usd < 0.01 && usd > 0 ? usd.toFixed(4) : usd.toFixed(2));

/** What the export knows of a pull, from its row. No text. */
export interface PullFacts {
  id: string;
  status: string;
  removed: boolean;
  target: {
    jurisdiction: string;
    codeId: string;
    edition: string;
    section: string;
    scope: string;
    textBasis: string;
  };
  pulledAt: string;
  appVersion: string;
  adapterVersion: string;
  extractorVersion: string;
  rawLines: number;
  textChanged: boolean;
  reviewed: boolean;
  modelText: boolean;
  sample: boolean;
  derived: boolean;
  hasNote: boolean;
  verify?: VerifySummary;
}
function pullFacts(r: Record<string, unknown>): PullFacts {
  let verify: VerifySummary | undefined;
  try {
    verify = verifySummary(JSON.parse(String(r.verify_report_json)) as VerifyReport);
  } catch {
    // An unreadable report is shown as missing.
  }
  return {
    id: String(r.id),
    status: String(r.status),
    removed: !!r.removed_at,
    target: {
      jurisdiction: String(r.jurisdiction),
      codeId: String(r.code_id),
      edition: String(r.edition),
      section: String(r.target_canonical),
      scope: String(r.scope_kind),
      textBasis: String(r.text_basis ?? ''),
    },
    pulledAt: String(r.pulled_at),
    appVersion: String(r.app_version),
    adapterVersion: String(r.adapter_version),
    extractorVersion: String(r.extractor_version),
    rawLines: Number(r.raw_line_count),
    textChanged: !!r.text_changed,
    reviewed: !!r.reviewed_at,
    modelText: !!r.is_model_text,
    sample: !!r.is_sample,
    derived: !!r.derived_from,
    hasNote: !!r.note,
    ...(verify && { verify }),
  };
}
const PULL_COLUMNS = `id,status,removed_at,jurisdiction,code_id,edition,target_canonical,scope_kind,
  text_basis,pulled_at,app_version,adapter_version,extractor_version,raw_line_count,text_changed,
  reviewed_at,is_model_text,is_sample,derived_from,note IS NOT NULL AS note,verify_report_json`;

/** What the export says of one Claude run. Never its request, its transcript's words or its summary. */
function runFacts(run: RunRecord, ended?: LogLine) {
  const [header] = run.messages as { role?: string; activeMs?: number; allowances?: number }[];
  const meta = header?.role === 'codepull.meta' ? header : undefined;
  const tally = toolTally(run.messages);
  return {
    id: run.id,
    kind: run.kind,
    status: run.status,
    model: run.model,
    ...(run.jobId && { jobId: run.jobId }),
    ...(run.result.planId && { planId: run.result.planId }),
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
    ...(ended && { endReason: codeOf(ended.data.reason) }),
    ...(run.question && { waitingFor: run.question.kind }),
    steps: run.usage.iterations,
    ...(meta && { activeMs: num(meta.activeMs), allowances: num(meta.allowances) }),
    tokens: {
      input: run.usage.input,
      output: run.usage.output,
      cacheRead: run.usage.cacheRead,
      cacheWrite: run.usage.cacheWrite,
    },
    costUsd: Math.round(run.usage.estCostUsd * 10_000) / 10_000,
    tools: tally.calls,
    ...(Object.keys(tally.errors).length && { toolErrors: tally.errors }),
    pulls: run.result.pullIds.length,
    jobs: run.result.jobIds.length,
  };
}

/** What the app knows about itself when the export is made. */
export interface DiagnosticsEnv {
  app: string;
  adapter: string;
  electron?: string;
  chrome?: string;
  node?: string;
  platform: string;
  settings: unknown;
  automation: unknown;
  keyStorage: string;
  startedAt?: string;
  /** The version that last wrote the data folder, when it was another. */
  upgradedFrom?: string;
  pace?: (accountId: string) => AccountPace;
  now?: Date;
}

/** A plan as the summary names it, from what it pulls: never its title, which the user typed. */
function planName(plan: Plan): string {
  const codes = new Map<string, number>();
  for (const item of plan.items) {
    const name = item.codeId + ' ' + item.edition + ' (' + item.jurisdiction + ')';
    codes.set(name, (codes.get(name) ?? 0) + 1);
  }
  const ranked = [...codes.entries()].sort((a, b) => b[1] - a[1]);
  const kind = plan.harvest ? 'Whole code' : plan.mode === 'project' ? 'Project plan' : 'Request';
  const what = ranked.length
    ? ranked[0]![0] + (ranked.length > 1 ? ' and ' + (ranked.length - 1) + ' more' : '')
    : 'no pulls';
  return kind + ' · ' + what;
}

function outcomeOf(job: Job, t: JobTimeline | undefined, pull: PullFacts | undefined): string {
  const end = t?.end;
  switch (job.status) {
    case 'complete': {
      if (job.fromCache || t?.reused) return 'Reused from library';
      if (end?.event === 'job.reserved' || (!job.pullId && /^Reserved/.test(job.detail)))
        return 'Reserved (no text)';
      if (end?.event === 'job.chapter_deleted' || (!job.pullId && /^Deleted/.test(job.detail)))
        return 'Deleted by the jurisdiction (no text)';
      const via =
        end?.data.via === 'fallback_nav'
          ? ' · found by Claude’s search'
          : end?.data.via === 'visual'
            ? ' · found on a screenshot'
            : '';
      const review = !pull?.verify
        ? ''
        : pull.verify.status === 'verified_with_warnings'
          ? ' · needs review'
          : ' · verified';
      return 'Saved' + review + via;
    }
    case 'blocked':
      return 'Stopped · ' + (job.blockedReason ?? 'blocked');
    case 'failed':
      return 'Failed · ' + codeOf(end?.data.kind ?? job.blockedReason ?? 'error');
    case 'cancelled':
      return 'Cancelled';
    case 'queued':
      return end?.event === 'job.requeued' ? 'Waiting · ' + codeOf(end.data.why) : 'Waiting';
    default:
      return 'Running · ' + job.status;
  }
}

/** What to say beside a job: the codes that explain its outcome. */
function notesOf(job: Job, t: JobTimeline | undefined, pull: PullFacts | undefined): string {
  const notes: string[] = [];
  const end = t?.end;
  const d = end?.data ?? {};
  if (job.status === 'complete' && pull?.verify) {
    const warnings = { ...pull.verify.warnings };
    if (Object.keys(warnings).length) notes.push(counted(warnings));
    const gaps = pull.verify.stats.gaps;
    if (gaps) notes.push(plural(gaps, 'gap'));
    if (pull.verify.layout?.scaled) notes.push(pull.verify.layout.scaled + ' tables scaled');
    if (pull.verify.layout?.landscape) notes.push(pull.verify.layout.landscape + ' landscape');
    notes.push(pull.rawLines.toLocaleString('en-US') + (pull.rawLines === 1 ? ' line' : ' lines'));
    if (pull.verify.stats.pdfPages) notes.push(plural(pull.verify.stats.pdfPages, 'PDF page'));
  }
  if (end?.event === 'job.blocked') {
    if (d.after) notes.push('page: ' + codeOf(d.after));
    const checks = (d.checks ?? {}) as Record<string, Record<string, unknown>>;
    for (const [id, detail] of Object.entries(checks)) {
      const where = [
        typeof detail?.page === 'number' ? 'p' + detail.page : '',
        isId(detail?.blockId) ? detail.blockId : '',
      ].filter(Boolean);
      notes.push(codeOf(id) + (where.length ? ' ' + where.join(' ') : ''));
    }
    if (typeof d.lines === 'number') notes.push(d.lines + ' lines vs ' + num(d.savedLines) + ' saved');
    // Where the page's text and the reader's first differ: a part, its kind, two characters by kind.
    const differs = d.differs as Record<string, unknown> | undefined;
    if (differs && typeof differs.part === 'number') {
      const char = (v: unknown) =>
        typeof v === 'string' && /^(?:letter|digit|end|U\+[0-9A-F]{4,6})$/.test(v) ? v : 'other';
      notes.push(
        'text differs in part ' +
          differs.part +
          ' of ' +
          num(differs.parts) +
          ' (' +
          codeOf(differs.kind) +
          ') at ' +
          num(differs.at) +
          ': page ' +
          char(differs.page) +
          ', reader ' +
          char(differs.reader),
      );
    }
    if (d.searched) notes.push('Claude searched');
    if (d.looked) notes.push('Claude looked');
    if (d.claudeStopped) notes.push('spending limit reached');
  }
  if (end?.event === 'job.error') {
    const at = Array.isArray(d.at) ? String(d.at[0]) : '';
    notes.push(codeOf(d.kind) + (at ? ' at ' + at : ''));
  }
  if (end?.event === 'job.complete' && d.after) notes.push('page: ' + codeOf(d.after));
  if (t?.misses) notes.push(t.misses + (t.misses === 1 ? ' page' : ' pages') + ' without it');
  if (t?.scrollsIncomplete) notes.push(plural(t.scrollsIncomplete, 'incomplete scroll'));
  if (t?.signals?.length) notes.push('signals: ' + t.signals.join(', '));
  if (t && Object.keys(t.requeues).length) notes.push('requeued: ' + counted(t.requeues));
  if (t && Object.keys(t.problems).length) notes.push(counted(t.problems));
  if (t && t.runs > 1) notes.push(plural(t.runs, 'run'));
  if (t?.unfinished === 'running') notes.push('still working when exported');
  if (t?.unfinished === 'interrupted') notes.push('cut off when the app stopped');
  return notes.join('; ');
}

/** The files of a diagnostics export, by name. */
export function diagnosticsFiles(store: Store, env: DiagnosticsEnv): Record<string, string> {
  const now = env.now ?? new Date();
  const lines = logLines(store.logs(50_000));
  const times = timelines(lines, now);
  const jobs = store.jobs();
  const plans = store.plans();
  const accounts = store.accounts();
  const pullIds = [...new Set(jobs.map((j) => j.pullId).filter((id): id is string => !!id))];
  const pulls = new Map<string, PullFacts>();
  for (const r of store.all(`SELECT ${PULL_COLUMNS} FROM pulls ORDER BY pulled_at DESC LIMIT 300`))
    pulls.set(String(r.id), pullFacts(r));
  for (const id of pullIds.filter((id) => !pulls.has(id))) {
    const r = store.one(`SELECT ${PULL_COLUMNS} FROM pulls WHERE id=?`, id);
    if (r) pulls.set(id, pullFacts(r));
  }
  const runs = store.runs.list(300);
  const runEnds = new Map<string, LogLine>();
  for (const line of lines) if (line.event === 'run.ended' && line.runId) runEnds.set(line.runId, line);

  const jobsByPlan = new Map<string, Job[]>();
  for (const job of jobs) {
    const list = jobsByPlan.get(job.planId) ?? [];
    if (!list.some((j) => j.id === job.id)) list.push(job);
    jobsByPlan.set(job.planId, list);
  }

  const jobRecord = (job: Job) => {
    const t = times.get(job.id);
    const pull = job.pullId ? pulls.get(job.pullId) : undefined;
    return {
      id: job.id,
      planId: job.planId,
      accountId: job.accountId,
      unit: unitName(job.target),
      target: job.target,
      status: job.status,
      ...(job.blockedReason && { blockedReason: job.blockedReason }),
      outcome: outcomeOf(job, t, pull),
      notes: notesOf(job, t, pull),
      ...(job.pullId && { pullId: job.pullId }),
      attempt: job.attempt,
      // A job that never ran by itself (reused, captured by hand, cancelled while waiting) has no
      // time of its own to show.
      ...(t && {
        runs: t.runs,
        ...((t.runs > 0 || t.ms > 0) && { time: breakdown(t) }),
        pageLoads: t.pageLoads,
        failedLoads: t.failedLoads,
        ...(t.firstAt && { firstAt: t.firstAt }),
        ...(t.lastAt && { lastAt: t.lastAt }),
      }),
      ...(job.claude && { claudeUsd: job.claude.estCostUsd }),
    };
  };

  const planRecords = plans
    .filter((p) => jobsByPlan.has(p.id))
    .map((plan) => {
      const planJobs = (jobsByPlan.get(plan.id) ?? []).sort(
        (a, b) =>
          plan.items.findIndex((i) => i.id === a.itemId) -
          plan.items.findIndex((i) => i.id === b.itemId),
      );
      const records = planJobs.map(jobRecord);
      const outcomes: Record<string, number> = {};
      const review: Record<string, number> = {};
      for (const r of records) {
        const head = r.outcome.split(' · ').slice(0, 2).join(' · ');
        outcomes[head] = (outcomes[head] ?? 0) + 1;
        const pull = r.pullId ? pulls.get(r.pullId) : undefined;
        if (r.status === 'complete' && pull?.verify?.status === 'verified_with_warnings')
          for (const [code, n] of Object.entries(pull.verify.warnings))
            review[code] = (review[code] ?? 0) + n;
      }
      const sum = (pick: (b: ReturnType<typeof breakdown>) => number) =>
        records.reduce((total, r) => total + ('time' in r && r.time ? pick(r.time) : 0), 0);
      // The plan's span runs from the first pull that ran to the last one's end.
      const ran = records.filter((r) => 'time' in r && r.time);
      const firsts = ran
        .map((r) => ('firstAt' in r ? r.firstAt : undefined))
        .filter(Boolean) as string[];
      const lasts = ran.map((r) => ('lastAt' in r ? r.lastAt : undefined)).filter(Boolean) as string[];
      return {
        id: plan.id,
        name: planName(plan),
        mode: plan.mode,
        wholeCode: !!plan.harvest,
        status: plan.status,
        createdAt: plan.createdAt,
        items: plan.items.filter((i) => i.included).length,
        outcomes,
        reviewReasons: review,
        time: {
          firstStart: firsts.sort()[0],
          lastEnd: lasts.sort().at(-1),
          wallMs:
            firsts.length && lasts.length
              ? Date.parse(lasts.sort().at(-1)!) - Date.parse(firsts.sort()[0]!)
              : undefined,
          worked: {
            total: sum((b) => b.total),
            pacing: sum((b) => b.pacing),
            loading: sum((b) => b.loading),
            scrolling: sum((b) => b.scrolling),
            pictures: sum((b) => b.pictures),
            checking: sum((b) => b.checking),
            claude: sum((b) => b.claude),
            other: sum((b) => b.other),
          },
        },
        pageLoads: records.reduce((n, r) => n + ('pageLoads' in r ? (r.pageLoads ?? 0) : 0), 0),
        failedLoads: records.reduce((n, r) => n + ('failedLoads' in r ? (r.failedLoads ?? 0) : 0), 0),
        claudeUsd: records.reduce((n, r) => n + (r.claudeUsd ?? 0), 0),
        jobs: records,
      };
    });

  const problems = new Map<
    string,
    { level: string; event: string; count: number; first: string; last: string; example: unknown }
  >();
  for (const line of lines) {
    if (line.level !== 'warn' && line.level !== 'error') continue;
    const d = line.data;
    const code = codeOf(d.reason ?? d.kind ?? d.code ?? d.error ?? d.outcome ?? d.why ?? '');
    // A page that loaded with an error status says which.
    const detail = (code !== 'other' ? code : '') + (typeof d.status === 'number' ? ' ' + d.status : '');
    const key = line.component + '/' + line.event + (detail.trim() ? ' · ' + detail.trim() : '');
    const known = problems.get(key);
    if (known) {
      known.count++;
      known.last = line.ts;
      known.example = d;
    } else
      problems.set(key, {
        level: line.level,
        event: key,
        count: 1,
        first: line.ts,
        last: line.ts,
        example: d,
      });
  }
  const problemList = [...problems.values()].sort((a, b) =>
    a.level === b.level ? b.count - a.count : a.level === 'error' ? -1 : 1,
  );

  const environment = {
    app: env.app,
    adapter: env.adapter,
    electron: env.electron,
    chrome: env.chrome,
    node: env.node,
    platform: env.platform,
    ...(env.startedAt && {
      startedAt: env.startedAt,
      uptimeSeconds: Math.round((now.getTime() - Date.parse(env.startedAt)) / 1000),
    }),
    ...(env.upgradedFrom && { upgradedFrom: env.upgradedFrom }),
    exportedAt: now.toISOString(),
    schema: Number(store.one('SELECT MAX(version) v FROM schema_migrations')?.v ?? 0),
    settings: env.settings,
    automation: env.automation,
    keyStorage: env.keyStorage,
    paused: store.get('paused', false),
    accounts: accounts.map((a: Account) => ({
      id: a.id,
      siteId: a.siteId,
      status: a.status,
      isDefault: a.isDefault,
      hasSavedPassword: !!a.hasSavedPassword,
      ...(a.checkedAt && { checkedAt: a.checkedAt }),
      ...(a.confirmedAt && { confirmedAt: a.confirmedAt }),
      ...(a.sessionCheckReason && { sessionCheckReason: codeOf(a.sessionCheckReason) }),
      ...(env.pace && { pace: env.pace(a.id) }),
    })),
    counts: {
      accounts: accounts.length,
      plans: plans.length,
      jobs: jobs.length,
      pulls: Number(store.one('SELECT COUNT(*) n FROM pulls')?.n ?? 0),
      claudeRuns: Number(store.one('SELECT COUNT(*) n FROM agent_runs')?.n ?? 0),
      logLines: lines.length,
    },
    ...(lines.length && { logFrom: lines[0]!.ts, logTo: lines.at(-1)!.ts }),
  };

  const queue = jobs.map((j) => {
    const row = store.one(
      'SELECT created_at,started_at,finished_at,not_before FROM queue_jobs WHERE id=?',
      j.id,
    );
    const started = row?.started_at ? String(row.started_at) : undefined;
    const finished = row?.finished_at ? String(row.finished_at) : undefined;
    return {
      // The same IDs the log lines carry, so a line can be tied to its entry.
      id: j.id,
      planId: j.planId,
      accountId: j.accountId,
      pullId: j.pullId,
      status: j.status,
      blockedReason: j.blockedReason,
      attempt: j.attempt,
      target: j.target,
      detail: quietMessage(j.detail, 700),
      ...(j.note && { hasNote: true }),
      fromCache: j.fromCache,
      createdAt: row?.created_at ? String(row.created_at) : undefined,
      startedAt: started,
      finishedAt: finished,
      notBefore: j.notBefore,
      updatedAt: j.updatedAt,
      ...(started &&
        finished && {
          firstStartToFinishSeconds: Math.round((Date.parse(finished) - Date.parse(started)) / 1000),
        }),
      ...(j.claude && { claude: j.claude }),
    };
  });

  const summary = summaryMarkdown({
    environment,
    planRecords,
    problems: problemList,
    runs: runs.map((run) => runFacts(run, runEnds.get(run.id))),
    accounts,
    lines,
  });

  return {
    'README.txt': README,
    'SUMMARY.md': summary,
    'environment.json': JSON.stringify(environment, null, 2),
    'runs.json': JSON.stringify(planRecords, null, 1),
    'queue.json': JSON.stringify(queue, null, 1),
    'pulls.json': JSON.stringify([...pulls.values()], null, 1),
    'claude.json': JSON.stringify(
      runs.map((run) => runFacts(run, runEnds.get(run.id))),
      null,
      1,
    ),
    'problems.json': JSON.stringify(problemList, null, 1),
    'logs.jsonl': lines.map((line) => JSON.stringify(line)).join('\n'),
  };
}

function summaryMarkdown(input: {
  environment: Record<string, unknown> & { accounts: { status: string }[] };
  planRecords: {
    id: string;
    name: string;
    status: string;
    createdAt: string;
    items: number;
    outcomes: Record<string, number>;
    reviewReasons: Record<string, number>;
    time: {
      firstStart?: string;
      lastEnd?: string;
      wallMs?: number;
      worked: Record<
        'total' | 'pacing' | 'loading' | 'scrolling' | 'pictures' | 'checking' | 'claude' | 'other',
        number
      >;
    };
    pageLoads: number;
    failedLoads: number;
    claudeUsd: number;
    jobs: {
      unit: string;
      outcome: string;
      notes: string;
      time?: ReturnType<typeof breakdown>;
      pageLoads?: number;
      claudeUsd?: number;
      id: string;
    }[];
  }[];
  problems: { level: string; event: string; count: number; first: string; last: string }[];
  runs: ReturnType<typeof runFacts>[];
  accounts: Account[];
  lines: LogLine[];
}): string {
  const env = input.environment;
  const out: string[] = [];
  out.push('# CodePull diagnostics', '');
  out.push(
    `CodePull ${env.app} · adapter ${env.adapter} · ${env.platform} · exported ${String(env.exportedAt).replace('T', ' ').slice(0, 16)} UTC`,
  );
  out.push('', 'No code text, no passwords and no API key. Every time is UTC.', '');

  out.push('## At a glance', '');
  const byStatus: Record<string, number> = {};
  for (const a of input.accounts) byStatus[a.status] = (byStatus[a.status] ?? 0) + 1;
  out.push(
    '- Accounts: ' +
      (Object.entries(byStatus)
        .map(([status, n]) => n + ' ' + status)
        .join(', ') || 'none'),
  );
  const automation = (env.automation ?? {}) as { sitePaused?: boolean; activeWorkers?: number };
  out.push(
    '- Pulling: ' +
      (env.paused ? 'paused by the user' : automation.sitePaused ? 'stopped site-wide' : 'on') +
      (automation.activeWorkers ? ` (${automation.activeWorkers} working now)` : ''),
  );
  if (env.startedAt) out.push(`- Running since ${String(env.startedAt).replace('T', ' ').slice(0, 16)}`);
  if (env.upgradedFrom) out.push(`- Updated from ${env.upgradedFrom} at that start`);
  const first = input.lines[0];
  const last = input.lines.at(-1);
  out.push(
    `- Activity log: ${input.lines.length.toLocaleString('en-US')} lines` +
      (first && last ? ` from ${first.ts.slice(0, 16)} to ${last.ts.slice(0, 16)}` : ''),
  );
  const errors = input.problems.filter((p) => p.level === 'error');
  const warnings = input.problems.filter((p) => p.level === 'warn');
  out.push(
    input.problems.length
      ? `- Problems: ${plural(
          errors.reduce((n, p) => n + p.count, 0),
          'error',
        )} and ` +
          `${plural(
            warnings.reduce((n, p) => n + p.count, 0),
            'warning',
          )}, ` +
          `${plural(input.problems.length, 'kind')} (see below)`
      : '- Problems: none logged',
  );
  out.push('');

  out.push('## Plans, newest first', '');
  if (!input.planRecords.length) out.push('No plan has queued pulls.', '');
  for (const plan of input.planRecords.slice(0, 12)) {
    out.push(`### ${plan.name}`, '');
    out.push(
      `Plan \`${plan.id.slice(0, 8)}\` · created ${plan.createdAt.replace('T', ' ').slice(0, 16)} · ${plan.status} · ${plural(plan.items, 'pull')}`,
    );
    out.push('');
    out.push('- Outcomes: ' + (counted(plan.outcomes) || 'none yet'));
    if (Object.keys(plan.reviewReasons).length)
      out.push('- Why pulls need review: ' + counted(plan.reviewReasons));
    const w = plan.time.worked;
    if (plan.time.wallMs !== undefined)
      out.push(
        `- From the first start to the last end: ${duration(plan.time.wallMs)} (${plan.time.firstStart?.slice(11, 19)} to ${plan.time.lastEnd?.slice(11, 19)})`,
      );
    if (w.total)
      out.push(
        `- Time the pulls worked: ${duration(w.total)}: waiting for pacing ${duration(w.pacing)}, ` +
          `loading pages ${duration(w.loading)}, scrolling ${duration(w.scrolling)}, ` +
          `pictures ${duration(w.pictures)}, ` +
          `making and checking documents ${duration(w.checking)}, Claude ${duration(w.claude)}, ` +
          `reading and other ${duration(w.other)}`,
      );
    out.push(
      `- Page loads: ${plan.pageLoads}` + (plan.failedLoads ? ` (${plan.failedLoads} failed)` : ''),
    );
    if (plan.claudeUsd) out.push(`- Claude: ${money(plan.claudeUsd)}`);
    out.push('');
    out.push(
      '| # | Unit | Outcome | Total | Pacing | Loading | Scrolling | Pictures | Checking | Claude | Other | Loads | Job | Notes |',
      '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|',
    );
    plan.jobs.forEach((job, index) => {
      const t = job.time;
      out.push(
        '| ' +
          [
            String(index + 1),
            job.unit,
            job.outcome,
            duration(t?.total),
            duration(t?.pacing),
            duration(t?.loading),
            duration(t?.scrolling),
            duration(t?.pictures),
            duration(t?.checking),
            t?.claude ? duration(t.claude) + (job.claudeUsd ? ' ' + money(job.claudeUsd) : '') : '–',
            duration(t?.other),
            job.pageLoads === undefined ? '–' : String(job.pageLoads),
            '`' + job.id.slice(0, 8) + '`',
            job.notes,
          ]
            .map(cell)
            .join(' | ') +
          ' |',
      );
    });
    const slow = [...plan.jobs]
      .filter((j) => j.time?.total)
      .sort((a, b) => (b.time?.total ?? 0) - (a.time?.total ?? 0))
      .slice(0, 3);
    if (slow.length > 1)
      out.push(
        '',
        'Slowest: ' + slow.map((j) => `${j.unit} ${duration(j.time?.total)}`).join(', ') + '.',
      );
    out.push('');
  }
  if (input.planRecords.length > 12)
    out.push(`${input.planRecords.length - 12} older plans are in runs.json.`, '');

  out.push('## Claude, newest first', '');
  // A request that named an exact section is recorded as a run, but never reached Claude.
  const asked = input.runs.filter((run) => run.steps > 0 || run.status !== 'complete');
  const without = input.runs.length - asked.length;
  if (!asked.length) out.push('No Claude runs.', '');
  else {
    out.push(
      '| Started | Kind | Status | Why it ended | Model | Steps | Working | Tokens in / out | Cost | Tools | Tool errors | Job |',
      '|---|---|---|---|---|---|---|---|---|---|---|---|',
    );
    for (const run of asked.slice(0, 25))
      out.push(
        '| ' +
          [
            run.createdAt.replace('T', ' ').slice(0, 16),
            run.kind,
            run.status + (run.waitingFor ? ' (' + run.waitingFor + ')' : ''),
            run.endReason ?? '–',
            run.model,
            String(run.steps),
            duration(run.activeMs),
            (run.tokens.input + run.tokens.cacheRead + run.tokens.cacheWrite).toLocaleString('en-US') +
              ' / ' +
              run.tokens.output.toLocaleString('en-US'),
            money(run.costUsd),
            counted(run.tools),
            run.toolErrors ? counted(run.toolErrors) : '–',
            run.jobId ? '`' + run.jobId.slice(0, 8) + '`' : '–',
          ]
            .map(cell)
            .join(' | ') +
          ' |',
      );
    if (asked.length > 25) out.push('', `${asked.length - 25} older runs are in claude.json.`);
    out.push('');
  }
  if (without)
    out.push(`${plural(without, 'request')} named an exact section and did not need Claude.`, '');

  out.push('## Problems', '');
  if (!input.problems.length) out.push('Nothing was logged as a warning or an error.', '');
  else {
    out.push('| Level | What | Times | First | Last |', '|---|---|---|---|---|');
    for (const p of input.problems.slice(0, 60))
      out.push(
        '| ' +
          [p.level, p.event, String(p.count), p.first.slice(0, 16), p.last.slice(0, 16)]
            .map(cell)
            .join(' | ') +
          ' |',
      );
    out.push('', 'problems.json has the last line of each kind; logs.jsonl has every line.', '');
  }
  return out.join('\n');
}

const README = `CodePull diagnostics
====================

What a developer needs to see what CodePull did, and nothing of what it pulled. These files hold
no code text, nothing you typed into a request or a plan, nothing Claude wrote, no password, no
API key and no cookie. Page addresses are kept as host and path, without queries.

SUMMARY.md       Read this first. Each plan with every pull in it: how it ended, why, and where its
                 time went (waiting for pacing, loading pages, scrolling, pictures, making and
                 checking the documents, Claude, the rest). Then Claude's runs and the problems logged.
runs.json        The same per plan and per pull, as data.
queue.json       Every pull in the queue: its section, state, attempts, times and Claude cost.
pulls.json       Saved pulls: their key, versions and what their checks came to (codes, counts,
                 block IDs), never their text.
claude.json      Claude runs: kind, model, steps, why each ended, tokens, cost, tools called and
                 tool errors. Never the request, the transcript or the answer.
problems.json    Every kind of warning and error logged, how often, and the last one's data.
environment.json Versions, platform, settings, accounts' states (no names), pacing, counts.
logs.jsonl       The activity log, oldest first, one JSON line each. Lines carry the job, pull,
                 account and Claude run they are about, so they join with the files above.

Times are UTC. Durations are milliseconds in the data ("ms", "pacedMs", "loadMs") unless the
field says seconds.
`;
