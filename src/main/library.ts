import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Store, now, type Artifact } from '../db/store';
import {
  flattenBlock,
  findCrossReferences,
  validateTree,
  treeToHtml,
  writeVerifiedArtifacts,
  type SectionTree,
  type VerifyReport,
} from '../document';
import type { Plan, PullDetail, Target } from '../shared/bridge';
import type { BundleIndex } from './zip-bundle';
import { describeVerification } from '../document/review';
import { localDateStamp, reviewLabel } from '../shared/pull-status';
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const listed = (tree: SectionTree, kind: 'extract' | 'external') =>
  [
    ...new Set(
      findCrossReferences(tree)
        .filter((r) => r.kind === kind)
        .map((r) => r.raw),
    ),
  ].slice(0, 100);
const safeName = (s: string) =>
  s
    .replace(/[^a-zA-Z0-9._()-]+/g, '-')
    .slice(0, 100)
    .replace(/[.-]+$/g, '') || 'pull';
const csvCell = (s: unknown) => {
  const t = String(s ?? '');
  return '"' + (/^[=+\-@\t\r]/.test(t) ? "'" : '') + t.replace(/"/g, '""') + '"';
};
const csv = (rows: unknown[][]) =>
  '\uFEFF' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
const md = (s: unknown) =>
  String(s ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/[\\|<>[\]`]/g, (char) => '\\' + char);
const blocksForRefs = (tree: SectionTree) =>
  [
    ...new Set(
      findCrossReferences(tree)
        .filter((r) => r.kind === 'section' && r.sameCode && r.canonical)
        .map((r) => r.canonical!),
    ),
  ].slice(0, 100);
export interface Capture {
  tree: SectionTree;
  rawLines: string[];
  boundaryConfirmed?: boolean;
  note?: string;
  adoptionTable?: unknown;
}
/** A verified capture whose documents are written but which is not yet in the library. */
export interface Staged {
  id: string;
  folder: string;
  capture: Capture;
  target: Target;
  accountId: string | null;
  accountLabel: string;
  sample: boolean;
  derivedFrom?: string;
  adapterVersion?: string;
  report: VerifyReport;
  artifacts: Artifact[];
  includeAdoptionTable: boolean;
}
export class Library {
  constructor(
    private store: Store,
    private root: string,
    private version: string,
  ) {}
  file(id: string, kind: string) {
    return path.join(this.root, this.store.artifact(id, kind));
  }
  /**
   * Verify the capture against its source lines, render the PDF and Word documents, and verify
   * those too. Throws VerificationError when any check fails; nothing is kept in that case.
   */
  async stage(
    c: Capture,
    target: Target,
    accountId: string | null,
    label: string,
    sample: boolean,
    options: { derivedFrom?: string; adapterVersion?: string; includeAdoptionTable?: boolean } = {},
  ): Promise<Staged> {
    const id = randomUUID(),
      folder = path.join(this.root, String(new Date().getFullYear()), id);
    const includeAdoptionTable = !!options.includeAdoptionTable;
    const result = await writeVerifiedArtifacts({
      ...c,
      identity: target,
      accountLabel: label,
      appVersion: this.version,
      outputDir: folder,
      includeAdoptionTable,
    });
    try {
      const rawFile = path.join(folder, 'raw.txt');
      await fs.writeFile(rawFile, c.rawLines.join('\n'), 'utf8');
      const files: Record<string, string> = {
        pdf: result.pdfPath,
        docx: result.docxPath,
        tree_json: result.treePath,
        raw_txt: rawFile,
        verify_report: result.reportPath,
      };
      const artifacts: Artifact[] = await Promise.all(
        Object.entries(files).map(async ([kind, f]) => {
          const b = await fs.readFile(f);
          return { kind, relative: path.relative(this.root, f), sha: sha(b), bytes: b.length };
        }),
      );
      return {
        id,
        folder,
        capture: c,
        target,
        accountId,
        accountLabel: label,
        sample,
        derivedFrom: options.derivedFrom,
        adapterVersion: options.adapterVersion,
        report: result.report,
        artifacts,
        includeAdoptionTable,
      };
    } catch (e) {
      await fs.rm(folder, { recursive: true, force: true });
      throw e;
    }
  }
  /** Add a staged capture to the library in one transaction, superseding the previous revision. */
  commit(staged: Staged, onCommit?: (id: string) => void): string {
    this.store.tx(() => {
      this.store.saveResult({
        id: staged.id,
        target: staged.target,
        tree: staged.capture.tree,
        rawLines: staged.capture.rawLines,
        report: staged.report,
        accountId: staged.accountId,
        accountLabel: staged.accountLabel,
        isSample: staged.sample,
        derivedFrom: staged.derivedFrom,
        adapterVersion: staged.adapterVersion,
        note: staged.capture.note,
        adoptionTable: staged.capture.adoptionTable,
        artifacts: staged.artifacts,
        appVersion: this.version,
      });
      onCommit?.(staged.id);
    });
    return staged.id;
  }
  async discard(staged: Staged) {
    await fs.rm(staged.folder, { recursive: true, force: true });
  }
  async publish(
    c: Capture,
    target: Target,
    accountId: string | null,
    label: string,
    sample: boolean,
    onCommit?: (id: string) => void,
    derivedFrom?: string,
  ) {
    const staged = await this.stage(c, target, accountId, label, sample, { derivedFrom });
    try {
      return this.commit(staged, onCommit);
    } catch (e) {
      await this.discard(staged);
      throw e;
    }
  }
  /** Remove document folders that no library row refers to, left by an interrupted capture. */
  async sweepOrphans() {
    const known = new Set(
      this.store
        .all('SELECT DISTINCT path FROM artifacts')
        .map((r) => String(r.path).split(/[\\/]/).slice(0, 2).join('/')),
    );
    for (const year of await fs.readdir(this.root).catch(() => [] as string[])) {
      if (!/^\d{4}$/.test(year)) continue;
      for (const name of await fs.readdir(path.join(this.root, year)).catch(() => [] as string[]))
        if (!known.has(year + '/' + name))
          await fs
            .rm(path.join(this.root, year, name), { recursive: true, force: true })
            .catch(() => {});
    }
  }
  /** Keep the newest `keep` superseded revisions of every exact key and drop the files of older ones. */
  async prune(keep: number) {
    const rows = this.store.all(
      "SELECT id,site_id,jurisdiction,code_id,edition,target_canonical,scope_kind,scope_hash FROM pulls WHERE status='superseded' ORDER BY pulled_at DESC",
    );
    const seen = new Map<string, number>();
    const drop: string[] = [];
    for (const r of rows) {
      const key = [
        r.site_id,
        r.jurisdiction,
        r.code_id,
        r.edition,
        r.target_canonical,
        r.scope_kind,
        r.scope_hash,
      ].join('|');
      const count = (seen.get(key) ?? 0) + 1;
      seen.set(key, count);
      if (count > keep) drop.push(String(r.id));
    }
    for (const id of drop) this.store.run("UPDATE pulls SET status='deleted' WHERE id=?", id);
    await this.emptyTrash();
    return drop.length;
  }
  /** Delete the documents of removed pulls. Their rows stay so plans and history remain readable. */
  async emptyTrash() {
    const rows = this.store.all(
      "SELECT a.id,a.path FROM artifacts a JOIN pulls p ON p.id=a.pull_id WHERE p.status='deleted'",
    );
    const folders = new Set<string>();
    for (const r of rows) folders.add(path.dirname(path.join(this.root, String(r.path))));
    for (const folder of folders)
      if (path.resolve(folder).startsWith(path.resolve(this.root) + path.sep))
        await fs.rm(folder, { recursive: true, force: true }).catch(() => {});
    this.store.run(
      "DELETE FROM artifacts WHERE pull_id IN (SELECT id FROM pulls WHERE status='deleted')",
    );
    return folders.size;
  }
  detail(id: string): PullDetail {
    const r = this.store.pullRow(id),
      p = this.store.summary(r),
      tree = validateTree(JSON.parse(String(r.tree_json))),
      report = JSON.parse(String(r.verify_report_json)) as VerifyReport;
    const history = this.store
      .all(
        "SELECT * FROM pulls WHERE site_id=? AND jurisdiction=? AND code_id=? AND edition=? AND target_canonical=? AND scope_hash=? AND status!='deleted' ORDER BY pulled_at DESC",
        String(r.site_id),
        p.target.jurisdiction,
        p.target.codeId,
        p.target.edition,
        p.target.section,
        String(r.scope_hash),
      )
      .map((row) => this.store.summary(row));
    const { checks, gaps } = describeVerification(tree, report);
    const firstHeading = tree.blocks.find((b) => b.type === 'heading');
    const blocks =
      p.target.scope === 'section'
        ? tree.blocks
            .filter((b) => b.type !== 'gap')
            .map((b) => ({
              id: b.id,
              label: flattenBlock(b).join(' ').slice(0, 180) || b.type,
              required: b.id === firstHeading?.id,
            }))
        : undefined;
    return {
      ...p,
      blocks,
      derivedFrom: r.derived_from ? String(r.derived_from) : undefined,
      html: treeToHtml(tree, { viewer: true }),
      checks,
      banner: tree.meta.adoptionBannerRaw ?? '',
      versions: history,
      gaps,
      references: blocksForRefs(tree),
      extractLocators: listed(tree, 'extract'),
      externalReferences: listed(tree, 'external'),
      hasAdoptionTable: tree.blocks.some(
        (b) => b.type === 'table' && b.provenance2 === 'adoption_table',
      ),
    };
  }
  async rerender(id: string, options: { includeAdoptionTable?: boolean } = {}) {
    const r = this.store.pullRow(id),
      tree = validateTree(JSON.parse(String(r.tree_json))),
      p = this.store.summary(r);
    const report = JSON.parse(String(r.verify_report_json)) as VerifyReport;
    const folder = path.join(
      this.root,
      String(new Date().getFullYear()),
      id + '-render-' + randomUUID(),
    );
    const result = await writeVerifiedArtifacts({
      tree,
      rawLines: JSON.parse(
        await fs.readFile(
          path.join(path.dirname(this.file(id, 'tree_json')), 'source-lines.json'),
          'utf8',
        ),
      ) as string[],
      outputDir: folder,
      accountLabel: p.accountLabel,
      appVersion: this.version,
      identity: p.target,
      boundaryConfirmed: !report.warnings.some((w) => w.code === 'boundary_unconfirmed'),
      includeAdoptionTable: options.includeAdoptionTable,
    });
    try {
      const files = { pdf: result.pdfPath, docx: result.docxPath, verify_report: result.reportPath };
      const replacements = await Promise.all(
        Object.entries(files).map(async ([kind, f]) => ({ kind, f, b: await fs.readFile(f) })),
      );
      this.store.tx(() => {
        for (const { kind, f, b } of replacements)
          this.store.run(
            'UPDATE artifacts SET path=?,sha256=?,bytes=? WHERE pull_id=? AND kind=?',
            path.relative(this.root, f),
            sha(b),
            b.length,
            id,
            kind,
          );
        const warningsChanged =
          JSON.stringify(result.report.warnings) !== JSON.stringify(report.warnings);
        this.store.run(
          `UPDATE pulls SET verify_report_json=?,verify_status=?,
           needs_review=CASE WHEN ?='verified' THEN 0 WHEN reviewed_at IS NULL OR ? THEN 1 ELSE 0 END,
           reviewed_at=CASE WHEN ? THEN NULL ELSE reviewed_at END WHERE id=?`,
          JSON.stringify(result.report),
          result.report.status,
          result.report.status,
          Number(warningsChanged),
          Number(warningsChanged),
          id,
        );
      });
    } catch (err) {
      await fs.rm(folder, { recursive: true, force: true });
      throw err;
    }
  }
  filename(id: string) {
    const p = this.store.summary(this.store.pullRow(id));
    return [
      p.isSample ? 'Reference' : p.target.codeId,
      p.target.section,
      p.target.jurisdiction,
      localDateStamp(new Date(p.pulledAt)),
    ]
      .map(safeName)
      .join('_');
  }
  sidecar(id: string) {
    const row = this.store.pullRow(id),
      p = this.store.summary(row),
      tree = validateTree(JSON.parse(String(row.tree_json)));
    return {
      key: { siteId: row.site_id, ...p.target },
      sourceUrl: p.sourceUrl,
      pulledAt: p.pulledAt,
      pulledAtLocal: new Date(p.pulledAt).toString(),
      accountLabel: p.accountLabel,
      adoptionBannerRaw: row.adoption_banner_raw,
      isModelText: p.isModelText,
      isReference: p.isSample,
      derivedFrom: row.derived_from,
      appVersion: row.app_version,
      adapterVersion: row.adapter_version,
      extractorVersion: row.extractor_version,
      verify: JSON.parse(String(row.verify_report_json)),
      needsReview: p.needsReview,
      gaps: tree.blocks.filter((b) => b.type === 'gap'),
      sha256: Object.fromEntries(
        this.store
          .all('SELECT kind,sha256 FROM artifacts WHERE pull_id=?', id)
          .map((a) => [a.kind, a.sha256]),
      ),
    };
  }
  private async verifiedBytes(id: string, kind: 'pdf' | 'docx') {
    const file = this.file(id, kind),
      bytes = await fs.readFile(file);
    const record = this.store.one('SELECT sha256 FROM artifacts WHERE pull_id=? AND kind=?', id, kind);
    if (sha(bytes) !== record?.sha256)
      throw Error(
        'The saved ' +
          kind.toUpperCase() +
          ' differs from its verified copy. Re-render the pull before exporting.',
      );
    return bytes;
  }
  async exportPull(id: string, format: 'pdf' | 'docx', dir: string) {
    const original = await this.verifiedBytes(id, format),
      base = this.filename(id);
    let n = 0;
    for (;;) {
      const name = base + (n ? '_' + n : ''),
        out = path.join(dir, name + '.' + format),
        side = path.join(dir, name + '.pull.json');
      n++;
      try {
        await fs.writeFile(out, original, { flag: 'wx' });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue;
        throw e;
      }
      try {
        await fs.writeFile(side, JSON.stringify(this.sidecar(id), null, 2), { flag: 'wx' });
        return out;
      } catch (e) {
        await fs.unlink(out);
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
    }
  }
  index() {
    return csv([
      ['Code', 'Edition', 'Jurisdiction', 'Section', 'Date (UTC)', 'Account', 'Reference'],
      ...this.store
        .pulls()
        .map((p) => [
          p.target.codeId,
          p.target.edition,
          p.target.jurisdiction,
          p.target.section,
          p.pulledAt,
          p.accountLabel,
          p.isSample,
        ]),
    ]);
  }
  async bundle(plan: Plan, dest: string) {
    if (plan.status === 'draft') throw Error('Approve the plan before exporting a bundle.');
    const exportedAt = new Date();
    const id = randomUUID(),
      name =
        safeName(plan.title) +
        '_' +
        localDateStamp(exportedAt) +
        '-' +
        String(exportedAt.getHours()).padStart(2, '0') +
        String(exportedAt.getMinutes()).padStart(2, '0') +
        '_' +
        id.slice(0, 6),
      folder = path.join(dest, name);
    const tmp = await fs.mkdtemp(path.join(dest, '.codepull-bundle-'));
    let published = false;
    try {
      await fs.mkdir(path.join(tmp, 'pdf'));
      if (plan.includeDocx) await fs.mkdir(path.join(tmp, 'docx'));
      const archive: BundleIndex = {
        directories: plan.includeDocx ? ['pdf', 'docx'] : ['pdf'],
        files: [],
      };
      const write = async (name: string, data: string | Buffer) => {
        const bytes = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
        await fs.writeFile(path.join(tmp, name), bytes, { flag: 'wx' });
        archive.files.push({ name, bytes: bytes.length, sha256: sha(bytes) });
      };
      const jobs = this.store.jobs().filter((j) => j.planId === plan.id),
        rows: string[][] = [
          [
            'Code',
            'Edition',
            'Jurisdiction',
            'Section',
            'Reason',
            'Status',
            'Pull date (UTC)',
            'Source',
            'PDF',
            'Flags',
          ],
        ];
      const issues: string[] = [],
        entries: unknown[] = [];
      const copied = new Set<string>();
      for (const item of plan.items.filter((i) => i.included)) {
        const job = jobs.find((j) => j.itemId === item.id);
        const row = job?.pullId
          ? this.store.one("SELECT * FROM pulls WHERE id=? AND status!='deleted'", job.pullId)
          : undefined;
        const p = row ? this.store.summary(row) : undefined;
        const deleted = !!job?.pullId && !p;
        const filename = p ? this.filename(p.id) + '_' + p.id.slice(0, 6) : '',
          flags = p && (p.needsReview || p.gapCount) ? reviewLabel(p) : '';
        rows.push([
          item.codeId,
          item.edition,
          item.jurisdiction,
          item.section,
          item.reason,
          deleted ? 'removed from library' : (job?.status ?? 'pending'),
          p?.pulledAt ?? '',
          p?.sourceUrl ?? '',
          p ? 'pdf/' + filename + '.pdf' : '',
          flags,
        ]);
        if (p && !copied.has(p.id)) {
          await write('pdf/' + filename + '.pdf', await this.verifiedBytes(p.id, 'pdf'));
          await write('pdf/' + filename + '.pull.json', JSON.stringify(this.sidecar(p.id), null, 2));
          if (plan.includeDocx)
            await write('docx/' + filename + '.docx', await this.verifiedBytes(p.id, 'docx'));
          copied.add(p.id);
        }
        if (!p || flags)
          issues.push(
            '- ' +
              md(item.codeId + ' § ' + item.section) +
              ' — ' +
              md(deleted ? 'Pull removed from library' : flags || job?.detail || 'Pending capture'),
          );
        if (p) {
          const detail = this.detail(p.id);
          for (const group of detail.checks.filter((c) => c.gap)) {
            issues.push(
              '- ' +
                md(item.section) +
                ' — ' +
                md(group.label) +
                ' (' +
                group.count +
                '). ' +
                md(group.detail),
            );
            for (const location of group.locations ?? []) issues.push('  - ' + md(location));
          }
          for (const ref of detail.references.filter(
            (ref) =>
              !plan.items.some(
                (i) =>
                  i.included &&
                  i.codeId === item.codeId &&
                  i.jurisdiction === item.jurisdiction &&
                  i.edition === item.edition &&
                  i.section === ref,
              ),
          ))
            issues.push(
              '- ' + md(item.section) + ' — Cross-reference recorded for manual review: ' + md(ref),
            );
        }
        entries.push({
          item,
          status: job?.status,
          detail: job?.detail,
          fromCache: job?.fromCache,
          pull: p ? this.sidecar(p.id) : null,
        });
      }
      const table = rows.map((r) => '| ' + r.map(md).join(' | ') + ' |');
      table.splice(1, 0, '|' + rows[0]!.map(() => '---').join('|') + '|');
      await write('INDEX.md', '# ' + md(plan.title) + '\n\n' + table.join('\n') + '\n');
      await write('INDEX.csv', csv(rows));
      await write(
        'GAPS.md',
        '# Gaps and review\n\n' + (issues.join('\n') || 'No outstanding gaps.') + '\n',
      );
      await write(
        'FACTS.md',
        '# Project facts\n\n' +
          (plan.facts
            .map(
              (f) =>
                '- ' + md(f.label) + ' — ' + md(f.value) + ' (' + f.confidence + '). ' + md(f.quote),
            )
            .join('\n') || 'No project facts recorded.') +
          '\n',
      );
      const manifest = {
        planId: plan.id,
        createdAt: now(),
        appVersion: this.version,
        title: plan.title,
        status: plan.status,
        includeDocx: plan.includeDocx,
        items: entries,
      };
      await write('manifest.json', JSON.stringify(manifest, null, 2));
      await fs.rename(tmp, folder);
      published = true;
      this.store.run(
        'INSERT INTO bundles(id,plan_id,dir_path,created_at,summary_json) VALUES(?,?,?,?,?)',
        id,
        plan.id,
        folder,
        manifest.createdAt,
        JSON.stringify({ items: entries.length, archive }),
      );
      return folder;
    } catch (err) {
      await fs.rm(published ? folder : tmp, { recursive: true, force: true });
      throw err;
    }
  }
}
