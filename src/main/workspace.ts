import { app, dialog, safeStorage, shell } from 'electron';
import fs from 'node:fs/promises';
import { existsSync, readFileSync, renameSync, writeFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { expandReferences, knownReferences } from '../db/xrefs';
import { Store, now } from '../db/store';
import {
  draft as draftSchema,
  id,
  item,
  mergeSettings,
  plan as planSchema,
  settingsPatch,
} from '../shared/validation';
import type { Bridge, Plan, PlanItem, State, Model, Target } from '../shared/bridge';
import { draftPlan, listModels, publicApiError, sanitizeError } from '../agent/planner';
import { BlockedError } from '../browser/policy';
import { getSiteAdapter } from '../browser/registry';
import { derivePartialSection } from '../document/partial';
import { loadReference, sampleFile, validateTree, VerificationError, type Scope } from '../document';
import { Library } from './library';
import { zipBundle } from './zip-bundle';

const requiredLabel = z.string().trim().min(1).max(100);
export class Workspace implements Omit<Bridge, 'subscribe'> {
  readonly libraryService: Library;
  private memoryKey: string | undefined;
  private keyFile: string;
  private sampleTask: Promise<string> | null = null;
  private activeAccounts = new Set<string>();
  private activeDrafts = new Map<string, { controller: AbortController; work: Promise<Plan> }>();
  constructor(
    readonly store: Store,
    private dataDir: string,
    private referenceDir: string,
    private changed: () => void,
  ) {
    this.keyFile = path.join(dataDir, 'anthropic-key.bin');
    this.libraryService = new Library(store, path.join(dataDir, 'artifacts'), app.getVersion());
  }
  private async encryption() {
    return (
      (await safeStorage.isAsyncEncryptionAvailable()) &&
      (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text')
    );
  }
  private async apiKey() {
    if (this.memoryKey) return this.memoryKey;
    if (existsSync(this.keyFile) && (await this.encryption()))
      return (await safeStorage.decryptStringAsync(readFileSync(this.keyFile))).result;
    return undefined;
  }
  async state(): Promise<State> {
    const usage = this.store.one(
      'SELECT SUM(input_tokens+cache_read_tokens+cache_write_tokens) i,SUM(output_tokens) o FROM agent_runs WHERE created_at>=?',
      now().slice(0, 7) + '-01',
    );
    return {
      accounts: this.store.accounts(),
      jobs: this.store.jobs(),
      plans: this.store.plans(),
      pulls: this.store.pulls(),
      settings: this.store.settings(),
      paused: this.store.get('paused', false),
      models: this.store.models(),
      hasKey: !!(this.memoryKey || existsSync(this.keyFile)),
      keyStorage: (await this.encryption()) ? 'OS-encrypted storage' : 'Memory for this session',
      usage: { input: Number(usage?.i ?? 0), output: Number(usage?.o ?? 0), estCostUsd: 0 },
      version: app.getVersion(),
      sampleAvailable: true,
      runs: [],
      automation: {
        mode: this.store.settings().automationMode,
        sitePaused: false,
        activeWorkers: 0,
        adapterVersion: getSiteAdapter('upcodes').version,
      },
    };
  }
  // Scaffolding: replaced when the automated core lands.
  async startRun(): Promise<string> {
    throw Error('Not available yet.');
  }
  async answerRun(): Promise<void> {
    throw Error('Not available yet.');
  }
  async stopRun(): Promise<void> {
    throw Error('Not available yet.');
  }
  async catalog(): Promise<never[]> {
    return [];
  }
  async diagnostics(): Promise<boolean> {
    return false;
  }
  async wipeAll(): Promise<void> {
    throw Error('Not available yet.');
  }
  async key(action: 'set' | 'remove' | 'models', value?: string) {
    z.enum(['set', 'remove', 'models']).parse(action);
    if (action === 'remove') {
      rmSync(this.keyFile, { force: true });
      this.memoryKey = undefined;
      this.store.setModels([]);
      this.changed();
      return;
    }
    const key =
      action === 'set' ? z.string().trim().min(16).max(1024).parse(value) : await this.apiKey();
    if (!key) throw Error('Enter an Anthropic API key first.');
    let models: Model[];
    try {
      models = await listModels(key);
    } catch (e) {
      throw publicApiError(e);
    }
    if (!models.length) {
      if (action === 'models') {
        this.store.setModels([]);
        this.changed();
      }
      throw Error('CodePull requires a key with access to Claude Sonnet 5.5 or Claude Opus 5.5.');
    }
    if (action === 'set') {
      if (await this.encryption()) {
        const tmp = this.keyFile + '.' + randomUUID();
        try {
          writeFileSync(tmp, await safeStorage.encryptStringAsync(key), { mode: 0o600 });
          renameSync(tmp, this.keyFile);
        } finally {
          rmSync(tmp, { force: true });
        }
        this.memoryKey = undefined;
      } else this.memoryKey = key;
    }
    this.store.setModels(models);
    this.changed();
  }
  async settings(patch: Parameters<Bridge['settings']>[0]) {
    const values = settingsPatch.parse(patch);
    const models = this.store.models();
    for (const model of [values.model, values.plannerModel])
      if (model && !models.some((m) => m.id === model))
        throw Error('Select an available Claude Sonnet 5.5 or Opus 5.5 model.');
    this.store.set('preferences', mergeSettings(this.store.settings(), values));
    this.changed();
  }
  async draft(input: Parameters<Bridge['draft']>[0], runId: string = randomUUID()) {
    const req = draftSchema.parse(input);
    id.parse(runId);
    if (this.activeDrafts.has(runId)) throw Error('This draft is already running.');
    const controller = new AbortController();
    const work = this.apiKey().then((key) =>
      draftPlan(this.store, req, key, undefined, controller.signal),
    );
    this.activeDrafts.set(runId, { controller, work });
    try {
      return await work;
    } finally {
      this.activeDrafts.delete(runId);
      this.changed();
    }
  }
  async stopDraft(runId: string) {
    this.activeDrafts.get(id.parse(runId))?.controller.abort();
  }
  stopAllDrafts() {
    if (!this.activeDrafts.size) return;
    const drafts = [...this.activeDrafts.values()];
    for (const { controller } of drafts) controller.abort();
    return Promise.allSettled(drafts.map(({ work }) => work));
  }
  async savePlan(plan: Plan) {
    const p = planSchema.parse(plan);
    this.store.tx(() => this.store.writeDraft(p));
    this.changed();
    return this.store.plan(p.id);
  }
  async knownReferences(items: PlanItem[]) {
    return knownReferences(this.store, z.array(item).parse(items));
  }
  async approve(plan: Plan) {
    this.store.approve(planSchema.parse(plan));
    this.changed();
  }
  async pause(paused: boolean) {
    this.store.set('paused', z.boolean().parse(paused));
    this.changed();
  }
  private requireSiteNotice() {
    if (!this.store.settings().acceptedTerms)
      throw Error(
        'Review the source-access notice in Settings before opening or capturing a live source.',
      );
  }
  async account(action: Parameters<Bridge['account']>[0], accountId: string, label?: string) {
    z.enum(['add', 'rename', 'default', 'check', 'remove', 'open']).parse(action);
    if (action === 'add') {
      this.store.addAccount(requiredLabel.parse(label));
      this.changed();
      return;
    }
    const a = this.store.account(id.parse(accountId));
    switch (action) {
      case 'rename':
        this.store.run(
          'UPDATE accounts SET label=?,updated_at=? WHERE id=?',
          requiredLabel.parse(label),
          now(),
          a.id,
        );
        break;
      case 'default':
        this.store.defaultAccount(a.id);
        break;
      case 'open':
        this.requireSiteNotice();
        await getSiteAdapter('upcodes').open(a.id, a.label);
        break;
      case 'check': {
        const s = await getSiteAdapter('upcodes').checkSession(a.id);
        this.store.session(a.id, s.state, s.reason);
        break;
      }
      case 'remove':
        this.store.removeAccount(a.id);
        await getSiteAdapter('upcodes').closeAccount(a.id, true);
        break;
    }
    this.changed();
  }
  async job(action: Parameters<Bridge['job']>[0], jobId: string) {
    z.enum(['open', 'capture', 'retry', 'cancel']).parse(action);
    const j = this.store.job(id.parse(jobId)),
      a = this.store.account(j.accountId);
    if (action === 'cancel') {
      if (!['queued', 'blocked', 'failed', 'extracting', 'checking'].includes(j.status))
        throw Error('This job is already finished.');
      this.store.tx(() => this.store.finish(j.id, 'cancelled', 'Cancelled by user.'));
      this.changed();
      return;
    }
    if (this.store.get('paused', false)) throw Error('Resume the queue before continuing.');
    if (action === 'retry') {
      if (!['blocked', 'failed'].includes(j.status))
        throw Error('Only blocked or failed jobs can be retried.');
      this.store.tx(() => {
        this.store.run(
          "UPDATE queue_jobs SET status='queued',blocked_reason=NULL,finished_at=NULL,updated_at=?,blocked_detail='Reopen the source, select the section, then capture.' WHERE id=?",
          now(),
          j.id,
        );
        this.store.run(
          "UPDATE plans SET status='approved',completed_at=NULL WHERE id IN (SELECT plan_id FROM pull_items WHERE id IN (SELECT item_id FROM job_items WHERE job_id=?))",
          j.id,
        );
        this.store.run(
          'UPDATE pull_items SET result=NULL,result_detail=NULL WHERE id IN (SELECT item_id FROM job_items WHERE job_id=?)',
          j.id,
        );
        this.store.run(
          "UPDATE accounts SET status='needs_login' WHERE id=? AND status IN ('blocked','expired')",
          a.id,
        );
      });
      this.changed();
      return;
    }
    if (j.status !== 'queued') throw Error('The job must be queued for this action.');
    this.requireSiteNotice();
    if (action === 'open') {
      const i = this.store.plan(j.planId).items.find((i) => i.id === j.itemId);
      await getSiteAdapter('upcodes').open(a.id, a.label, i?.sourceUrl);
      return;
    }
    if (['blocked', 'expired'].includes(a.status))
      throw Error('Resolve the block and retry the affected job first.');
    if (this.activeAccounts.has(a.id) || this.activeAccounts.size >= 2)
      throw Error('Another capture is in progress. Wait for it to finish.');
    this.activeAccounts.add(a.id);
    this.store.run(
      "UPDATE queue_jobs SET status='extracting',attempt=attempt+1,updated_at=?,blocked_detail='Reading the selected source.' WHERE id=?",
      now(),
      j.id,
    );
    this.changed();
    try {
      if (j.target.scope === 'custom')
        throw Error('Capture the complete section before choosing a custom scope.');
      const scope: Scope =
        j.target.scope === 'subsection'
          ? { kind: 'subsection', marker: j.target.section.slice(j.target.section.indexOf('(')) }
          : { kind: j.target.scope };
      const capture = await getSiteAdapter('upcodes').capture(a.id, { ...j.target, scope });
      if (this.store.job(j.id).status === 'cancelled') return;
      this.store.run(
        "UPDATE queue_jobs SET status='checking',updated_at=?,blocked_detail='Verifying the source, PDF and Word document.' WHERE id=?",
        now(),
        j.id,
      );
      this.changed();
      await this.libraryService.publish(capture, j.target, a.id, a.label, false, (pullId) => {
        if (this.store.job(j.id).status === 'cancelled') throw Error('Capture cancelled.');
        this.store.finish(j.id, 'complete', 'Capture saved.', null, pullId);
        for (const item of this.store.all('SELECT item_id FROM job_items WHERE job_id=?', j.id))
          expandReferences(this.store, String(item.item_id), capture.tree);
      });
    } catch (e) {
      if (this.store.job(j.id).status === 'cancelled') return;
      const reason =
        e instanceof BlockedError
          ? e.reason
          : e instanceof VerificationError
            ? 'verification_failed'
            : null;
      const msg = sanitizeError(e);
      this.store.tx(() => {
        this.store.finish(j.id, reason ? 'blocked' : 'failed', msg, reason);
        if (
          reason === 'session_expired' ||
          reason === 'paywall' ||
          reason === 'challenge' ||
          reason === 'rate_limited'
        )
          this.store.run(
            'UPDATE accounts SET status=? WHERE id=?',
            reason === 'session_expired' ? 'expired' : 'blocked',
            a.id,
          );
        if (reason === 'challenge' || reason === 'rate_limited') this.store.set('paused', true);
      });
      throw Error(msg);
    } finally {
      this.activeAccounts.delete(a.id);
      this.changed();
    }
  }
  async derivePartial(pullId: string, retainedIds: string[], reason: string) {
    const row = this.store.pullRow(id.parse(pullId)),
      source = this.store.summary(row);
    const ids = z.array(z.string().max(120)).min(1).max(10000).parse(retainedIds);
    const note = z.string().trim().min(1).max(600).parse(reason);
    const full = validateTree(JSON.parse(String(row.tree_json)));
    const raw = JSON.parse(
      await fs.readFile(
        path.join(path.dirname(this.libraryService.file(pullId, 'tree_json')), 'source-lines.json'),
        'utf8',
      ),
    ) as string[];
    const partial = derivePartialSection(full, raw, ids, note);
    const scope = partial.tree.meta.scope;
    if (scope.kind !== 'custom') throw Error('Custom scope missing.');
    const result = await this.libraryService.publish(
      { ...partial, boundaryConfirmed: false },
      {
        ...source.target,
        scope: 'custom',
        selection: { includeBlockIds: scope.includeBlockIds, reason: scope.reason },
      },
      row.account_id ? String(row.account_id) : null,
      source.accountLabel,
      source.isSample,
      undefined,
      pullId,
    );
    this.changed();
    return result;
  }
  async importSample() {
    if (this.sampleTask) return this.sampleTask;
    this.sampleTask = this.importReference();
    try {
      return await this.sampleTask;
    } finally {
      this.sampleTask = null;
      this.changed();
    }
  }
  private async importReference() {
    let dir = this.referenceDir;
    if (
      ![sampleFile, 'example-cec2022-695.3'].some((name) =>
        existsSync(path.join(dir, name + '.tree.json')),
      )
    ) {
      const pick = await dialog.showOpenDialog({
        title: 'Select the CodePull reference folder',
        properties: ['openDirectory'],
      });
      if (pick.canceled) throw Error('Reference import cancelled.');
      dir = pick.filePaths[0]!;
    }
    const c = await loadReference(dir);
    const { jurisdiction, codeId, edition, targetCanonical } = c.tree.meta;
    const target: Target = {
      jurisdiction,
      codeId,
      edition,
      section: targetCanonical,
      scope: 'section',
      textBasis: 'jurisdiction_adopted',
    };
    const existing = this.store.find(target, 'reference');
    if (existing) return String(existing.id);
    return this.libraryService.publish(c, target, null, 'Local reference import', true);
  }
  async pull(pullId: string) {
    return this.libraryService.detail(id.parse(pullId));
  }
  async search(query: string) {
    return this.store.pulls(z.string().parse(query));
  }
  async library(action: Parameters<Bridge['library']>[0], pullId: string) {
    z.enum(['review', 'delete', 'refresh', 'reveal', 'rerender']).parse(action);
    const r = this.store.pullRow(id.parse(pullId));
    switch (action) {
      case 'review':
        this.store.run('UPDATE pulls SET needs_review=0,reviewed_at=? WHERE id=?', now(), pullId);
        break;
      case 'delete':
        this.store.run("UPDATE pulls SET status='deleted' WHERE id=?", pullId);
        break;
      case 'reveal':
        shell.showItemInFolder(this.libraryService.file(pullId, 'pdf'));
        break;
      case 'rerender':
        await this.libraryService.rerender(pullId);
        break;
      case 'refresh': {
        if (r.is_sample || r.derived_from)
          throw Error('Refresh the original live section to create a new selection.');
        const p = this.store.summary(r);
        const account = this.store.accounts().find((a) => a.id === r.account_id);
        if (!account)
          throw Error('The source account was removed. Start a new request with your chosen account.');
        const plan = await draftPlan(
          this.store,
          {
            mode: 'quick',
            request: 'Refresh § ' + p.target.section,
            accountId: account.id,
            includeDocx: true,
            forceRefresh: true,
            target: p.target,
            sourceUrl: p.sourceUrl,
          },
          undefined,
        );
        this.store.approve(plan);
        break;
      }
    }
    this.changed();
  }
  async exportPull(pullId: string, format: 'pdf' | 'docx') {
    this.store.pullRow(id.parse(pullId));
    z.enum(['pdf', 'docx']).parse(format);
    const d = await dialog.showOpenDialog({
      title: 'Export ' + format.toUpperCase() + ' and provenance to folder',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (d.canceled) return false;
    await this.libraryService.exportPull(pullId, format, d.filePaths[0]!);
    return true;
  }
  async exportIndex() {
    const d = await dialog.showSaveDialog({
      title: 'Export library index',
      defaultPath: 'CodePull-library.csv',
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    });
    if (d.canceled || !d.filePath) return false;
    await fs.writeFile(d.filePath, this.libraryService.index());
    return true;
  }
  async bundle(planId: string) {
    const p = this.store.plan(id.parse(planId)),
      d = await dialog.showOpenDialog({
        title: 'Choose a destination for the project bundle',
        properties: ['openDirectory', 'createDirectory'],
      });
    if (d.canceled) return null;
    const result = await this.libraryService.bundle(p, d.filePaths[0]!);
    this.changed();
    return result;
  }
  async revealBundle(planId: string) {
    const p = this.store.plan(id.parse(planId));
    if (!p.bundlePath) throw Error('Export a bundle first.');
    shell.showItemInFolder(path.join(p.bundlePath, 'INDEX.md'));
  }
  async zipBundle(planId: string) {
    const row = this.store.one(
      'SELECT dir_path,summary_json FROM bundles WHERE plan_id=? ORDER BY created_at DESC LIMIT 1',
      id.parse(planId),
    );
    if (!row) throw Error('Export a bundle first.');
    const folder = String(row.dir_path);
    const save = await dialog.showSaveDialog({
      title: 'Save project bundle ZIP',
      defaultPath: folder + '.zip',
      filters: [{ name: 'ZIP archive', extensions: ['zip'] }],
      properties: ['showOverwriteConfirmation', 'createDirectory'],
    });
    if (save.canceled || !save.filePath) return false;
    await zipBundle(folder, JSON.parse(String(row.summary_json)).archive, save.filePath);
    return true;
  }
}
