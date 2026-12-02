import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Store, now, type Artifact } from '../db/store';
import {
  flaggedBlocks,
  flattenBlock,
  findCrossReferences,
  validateTree,
  treeToHtml,
  writeVerifiedArtifacts,
  printPage,
  contentDigest,
  type SectionTree,
  type VerifyReport,
} from '../document';
import type { Plan, PlanItem, PullDetail, Target } from '../shared/bridge';
import { folderName, safeName } from '../shared/file-names';
import { unitName } from '../shared/units';
import { canonicalSection } from '../shared/section';
import { BlockedError } from '../sites/adapter';
import type { BundleIndex } from './zip-bundle';
import { renameRetrying, replaceTogether } from './replace';
import { describeVerification } from '../document/review';
import {
  combinePdfs,
  contentsHeading,
  contentsPageCount,
  verifyCombined,
  type CombinedPart,
} from '../document/combine';
import type { CombineEntry, CombineOrder, CombinePreview, CombineResult } from '../shared/combine';
import { localDateStamp, reviewLabel } from '../shared/pull-status';
import { quotedIn } from '../shared/quotes';
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
/** Every section document of a bundle in one file, after a contents page CodePull made. */
export const COMBINED = 'COMBINED-with-contents.pdf';
const listed = (tree: SectionTree, kind: 'extract' | 'external') =>
  [
    ...new Set(
      findCrossReferences(tree)
        .filter((r) => r.kind === kind)
        .map((r) => r.raw),
    ),
  ].slice(0, 100);
const csvCell = (s: unknown) => {
  const t = String(s ?? '');
  return '"' + (/^[=+\-@\t\r]/.test(t) ? "'" : '') + t.replace(/"/g, '""') + '"';
};
const csv = (rows: unknown[][]) =>
  '\uFEFF' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
const exists = (file: string) =>
  fs.stat(file).then(
    () => true,
    () => false,
  );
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
/** A bundle made again after a reissue pass: which bundle it replaces and what each pull showed. */
export interface BundleReissue {
  /** The folder name of the bundle that was delivered. */
  from: string;
  at: string;
  outcomes: Map<string, ReissueOutcome>;
}
/** What a reissue found for one pull. Checksums only; nothing here is printed in a document. */
export interface ReissueOutcome {
  pullId: string;
  /** The rendering made now differs from the copy handed out. */
  reissued: boolean;
  /** The documents the library replaced; their earlier files are kept. */
  replaced: ('pdf' | 'docx')[];
  pdf: { delivered: string; current: string; changed: boolean };
  docx: { delivered: string; current: string; changed: boolean };
}
export interface Capture {
  tree: SectionTree;
  rawLines: string[];
  boundaryConfirmed?: boolean;
  note?: string;
  adoptionTable?: unknown;
  /** The pictures of the tree's image blocks, by sha256. */
  images?: Record<string, Buffer>;
  /** Pictures of the flagged blocks' source regions, for review in the app only. */
  review?: { flagged: number; crops: Record<string, Buffer> };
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
  /** How long rendering the documents and checking them took, in milliseconds. */
  ms?: number;
}
/** How a capture is saved: what made it, and what its documents hold. */
export interface PublishOptions {
  /** Runs inside the transaction that saves the pull. Throwing undoes the save. */
  onCommit?: (id: string) => void;
  /** The pull a partial pull was made from. */
  derivedFrom?: string;
  /** The version of the site adapter that read the page. */
  adapterVersion?: string;
  /** Render a captured adopting-agency table into the documents, as the user's setting says. */
  includeAdoptionTable?: boolean;
  /** A person captured this while looking at the page: see `Library.commit`. */
  byHand?: boolean;
}
/** A saved pull is not replaced by a capture with fewer than half its lines… */
const SHORTER_BY = 2;
/** …unless the saved pull is itself this short: a few lines either way say nothing. */
const SHORTER_FROM = 8;
/**
 * A capture that would have replaced a saved pull of the same exact key with far less text. The
 * page most likely had not loaded its text, so the saved pull is kept and the capture refused.
 */
export class ShorterCapture extends BlockedError {
  constructor(
    readonly lines: number,
    readonly savedLines: number,
    target: Pick<Target, 'section' | 'scope'>,
  ) {
    super(
      'layout_changed',
      'The page gave ' +
        lines +
        (lines === 1 ? ' line' : ' lines') +
        ' for ' +
        unitName(target) +
        ', where the saved pull has ' +
        savedLines +
        '. The saved pull was kept. If the page really is that short now, capture it by hand: that saves it anyway.',
    );
  }
}
export class Library {
  /** Folders being written that no library row refers to yet. The orphan sweep leaves them alone. */
  private staging = new Set<string>();
  /** Staged folders being removed, so that two removals of one folder are one. */
  private discarding = new Map<string, Promise<void>>();
  /**
   * Told of every pull saved, after its transaction: from the queue, a capture by hand, a
   * screenshot look or Claude's `save_pull` alike. The app logs it.
   */
  onSaved?: (staged: Staged, facts: { replaced: boolean; textChanged: boolean }) => void;
  constructor(
    private store: Store,
    private root: string,
    private version: string,
    /** Renders and checks the documents. Tests replace it; printing needs the app's own browser. */
    private render: typeof writeVerifiedArtifacts = writeVerifiedArtifacts,
  ) {}
  file(id: string, kind: string) {
    return path.join(this.root, this.store.artifact(id, kind));
  }
  /**
   * The pictures of a pull's image blocks, read from beside its tree. A picture that is missing or
   * whose checksum differs is left out, so rendering it again fails rather than drops it.
   */
  images(id: string, tree: SectionTree): Record<string, Buffer> {
    const folder = path.join(path.dirname(this.file(id, 'tree_json')), 'images');
    const out: Record<string, Buffer> = {};
    for (const b of tree.blocks) {
      if (b.type !== 'image' || out[b.sha256]) continue;
      try {
        const bytes = readFileSync(path.join(folder, b.sha256 + '.png'));
        if (sha(bytes) === b.sha256) out[b.sha256] = bytes;
      } catch {
        // Missing: the block stays without its picture.
      }
    }
    return out;
  }
  /**
   * The pictures of a pull's flagged source regions, kept for review, by block ID. Local only: they
   * are shown in the viewer and are never exported, bundled or sent anywhere.
   */
  crops(id: string, tree: SectionTree): Record<string, Buffer> {
    const folder = path.join(path.dirname(this.file(id, 'tree_json')), 'review');
    const out: Record<string, Buffer> = {};
    for (const b of tree.blocks) {
      try {
        out[b.id] = readFileSync(path.join(folder, b.id + '.png'));
      } catch {
        // No picture for this block.
      }
    }
    return out;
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
    this.staging.add(id);
    const began = Date.now();
    let result: Awaited<ReturnType<typeof writeVerifiedArtifacts>>;
    try {
      result = await this.render({
        ...c,
        identity: target,
        accountLabel: label,
        appVersion: this.version,
        outputDir: folder,
        includeAdoptionTable,
        review: c.review && {
          flagged: c.review.flagged,
          kept: Object.keys(c.review.crops).length,
        },
      });
    } catch (e) {
      this.staging.delete(id);
      throw e;
    }
    try {
      const rawFile = path.join(folder, 'raw.txt');
      await fs.writeFile(rawFile, c.rawLines.join('\n'), 'utf8');
      // Pictures of the source for review stay here, beside the tree. No export reads this folder.
      const crops = Object.entries(c.review?.crops ?? {}).filter(([blockId]) =>
        /^[\w-]{1,40}$/.test(blockId),
      );
      if (crops.length) await fs.mkdir(path.join(folder, 'review'));
      for (const [blockId, png] of crops)
        await fs.writeFile(path.join(folder, 'review', blockId + '.png'), png, { mode: 0o600 });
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
        ms: Date.now() - began,
      };
    } catch (e) {
      await fs.rm(folder, { recursive: true, force: true });
      this.staging.delete(id);
      throw e;
    }
  }
  /**
   * The refusal for a capture that would replace the saved pull of its exact key with far less
   * text: the saved pull has at least `SHORTER_FROM` lines and the capture fewer than half as many.
   */
  private shorterThanSaved(staged: Staged): ShorterCapture | undefined {
    const saved = this.store.find(staged.target, staged.sample ? 'reference' : 'upcodes');
    const savedLines = Number(saved?.raw_line_count ?? 0);
    const lines = staged.capture.rawLines.length;
    return savedLines >= SHORTER_FROM && lines * SHORTER_BY < savedLines
      ? new ShorterCapture(lines, savedLines, staged.target)
      : undefined;
  }
  /**
   * Add a staged capture to the library in one transaction, superseding the previous revision.
   *
   * A capture with far less text than the pull it would replace is refused with `ShorterCapture`
   * and its staged folder is removed: a page that had not loaded its text reads as a short section
   * that passes every check, and would otherwise take the fuller pull's place in the library and in
   * reuse. `byHand` saves it anyway: a person looking at the page chose what to capture.
   */
  commit(staged: Staged, onCommit?: (id: string) => void, options: { byHand?: boolean } = {}): string {
    const refusal = options.byHand ? undefined : this.shorterThanSaved(staged);
    if (refusal) {
      // Whoever staged it may remove it too; the two removals are one.
      void this.discard(staged).catch(() => {});
      throw refusal;
    }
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
    this.staging.delete(staged.id);
    try {
      if (this.onSaved) {
        const row = this.store.one(
          'SELECT text_changed, (SELECT COUNT(*) FROM pulls WHERE superseded_by=?) AS replaced FROM pulls WHERE id=?',
          staged.id,
          staged.id,
        );
        this.onSaved(staged, {
          replaced: Number(row?.replaced ?? 0) > 0,
          textChanged: Number(row?.text_changed ?? 0) === 1,
        });
      }
    } catch {
      // Logging must never undo a save.
    }
    return staged.id;
  }
  /** Remove a staged capture's folder. Asking twice, even at once, removes it once. */
  discard(staged: Staged): Promise<void> {
    let removal = this.discarding.get(staged.id);
    if (!removal) {
      removal = fs
        .rm(staged.folder, { recursive: true, force: true })
        .then(() => {
          this.staging.delete(staged.id);
        })
        .finally(() => this.discarding.delete(staged.id));
      this.discarding.set(staged.id, removal);
    }
    return removal;
  }
  /**
   * Stage a capture and save it. The documents hold the adopting-agency table only when
   * `includeAdoptionTable` says so, and the pull records the adapter that read the page, as a pull
   * from the queue does. A capture that is not saved leaves no folder behind.
   */
  async publish(
    c: Capture,
    target: Target,
    accountId: string | null,
    label: string,
    sample: boolean,
    options: PublishOptions = {},
  ) {
    const staged = await this.stage(c, target, accountId, label, sample, {
      derivedFrom: options.derivedFrom,
      adapterVersion: options.adapterVersion,
      includeAdoptionTable: options.includeAdoptionTable,
    });
    try {
      return this.commit(staged, options.onCommit, { byHand: options.byHand });
    } catch (e) {
      await this.discard(staged);
      throw e;
    }
  }
  /**
   * Remove every file the library holds, once no row refers to them. Never a folder being written.
   * A folder another program holds does not stop the rest from going: everything that can be
   * removed is, and then the first failure is thrown, saying how much is left.
   */
  async clearFiles() {
    const left: string[] = [];
    const remove = async (target: string) => {
      try {
        await fs.rm(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      } catch {
        left.push(target);
      }
    };
    for (const name of await fs.readdir(this.root).catch(() => [] as string[])) {
      if (this.staging.has(name)) continue;
      if (/^\d{4}$/.test(name)) {
        for (const pull of await fs.readdir(path.join(this.root, name)).catch(() => [] as string[]))
          if (!this.staging.has(pull)) await remove(path.join(this.root, name, pull));
      } else await remove(path.join(this.root, name));
    }
    if (left.length)
      throw Error(
        (left.length === 1 ? 'One document folder' : left.length + ' document folders') +
          ' could not be removed, most likely because another program has a document open. Everything else was deleted. Close the document: CodePull removes what is left the next time it starts.',
      );
  }
  /** Remove document folders that no library row refers to, left by an interrupted capture. */
  async sweepOrphans() {
    // Earlier versions kept by a reissue are known too.
    const known = new Set(
      this.store
        .all('SELECT DISTINCT path FROM artifacts UNION SELECT DISTINCT old_path FROM reissues')
        .map((r) => String(r.path).split(/[\\/]/).slice(0, 2).join('/')),
    );
    for (const year of await fs.readdir(this.root).catch(() => [] as string[])) {
      if (!/^\d{4}$/.test(year)) continue;
      for (const name of await fs.readdir(path.join(this.root, year)).catch(() => [] as string[]))
        if (!known.has(year + '/' + name) && !this.staging.has(name))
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
    for (const id of drop)
      this.store.run("UPDATE pulls SET status='deleted',removed_at=? WHERE id=?", now(), id);
    // Only the versions dropped here: pulls the user removed stay in the trash until they empty it.
    await this.emptyTrash(drop);
    return drop.length;
  }
  /**
   * Delete the documents of removed pulls: every pull in the trash, or only those named. Their rows
   * stay so plans and history remain readable; with no documents, they leave the trash and can no
   * longer be put back. Resolves to the number of pulls whose documents were deleted.
   *
   * The pulls leave the trash in one step before any folder is deleted. A pull put back while the
   * folders go is either back already, and kept, or out of the trash, and refused: deleting files
   * takes time, and a pull must never be put back and then lose its documents.
   */
  async emptyTrash(only?: string[]) {
    const { emptied, folders } = this.store.tx(() => {
      const ids = this.store
        .all(
          "SELECT id FROM pulls p WHERE status='deleted' AND (EXISTS (SELECT 1 FROM artifacts a WHERE a.pull_id=p.id) OR EXISTS (SELECT 1 FROM reissues r WHERE r.pull_id=p.id))",
        )
        .map((r) => String(r.id))
        .filter((id) => !only || only.includes(id));
      const folders = new Set<string>();
      for (const id of ids) {
        for (const r of this.store.all(
          'SELECT path FROM artifacts WHERE pull_id=? UNION SELECT old_path FROM reissues WHERE pull_id=?',
          id,
          id,
        ))
          folders.add(path.dirname(path.join(this.root, String(r.path))));
        this.store.run('DELETE FROM artifacts WHERE pull_id=?', id);
        this.store.run('DELETE FROM reissues WHERE pull_id=?', id);
      }
      return { emptied: ids.length, folders };
    });
    // A folder that cannot be removed now has no row that refers to it: the next start sweeps it.
    for (const folder of folders)
      if (path.resolve(folder).startsWith(path.resolve(this.root) + path.sep))
        await fs.rm(folder, { recursive: true, force: true }).catch(() => {});
    return emptied;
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
      html: treeToHtml(tree, {
        viewer: true,
        images: this.images(id, tree),
        crops: this.crops(id, tree),
      }),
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
  /** Render a pull's documents again from its saved tree. Only a document that changed is replaced. */
  async rerender(id: string, options: { includeAdoptionTable?: boolean } = {}) {
    await this.reissue(id, options);
  }
  /** An earlier file of a pull's document, by its checksum, as long as it is still on disk unchanged. */
  private async earlierVersion(id: string, kind: 'pdf' | 'docx', sha256: string) {
    const row = this.store.one(
      'SELECT old_path FROM reissues WHERE pull_id=? AND kind=? AND old_sha256=? ORDER BY reissued_at DESC',
      id,
      kind,
      sha256,
    );
    if (!row) return;
    const bytes = await fs.readFile(path.join(this.root, String(row.old_path))).catch(() => undefined);
    return bytes && sha(bytes) === sha256 ? bytes : undefined;
  }
  /**
   * Render a pull again from its saved tree, source lines and pictures, with no page load, and
   * verify both documents. A document whose content differs from the library's copy replaces it;
   * the earlier file stays on disk as an earlier version and both checksums are recorded. A copy
   * that was altered or removed on disk since it was verified is replaced too, which makes it
   * whole again; when the new render has the recorded checksum, that is a repair, not a version.
   * `delivered` holds the checksums of the copies handed out, such as in a bundle: the outcome says
   * whether the new rendering differs from those, which is what "reissued" means.
   */
  async reissue(
    id: string,
    options: { includeAdoptionTable?: boolean; delivered?: { pdf?: string; docx?: string } } = {},
  ): Promise<ReissueOutcome> {
    const r = this.store.pullRow(id),
      tree = validateTree(JSON.parse(String(r.tree_json))),
      p = this.store.summary(r);
    const report = JSON.parse(String(r.verify_report_json)) as VerifyReport;
    const folder = path.join(
      this.root,
      String(new Date().getFullYear()),
      id + '-render-' + randomUUID(),
    );
    const rawLines = JSON.parse(
      await fs.readFile(
        path.join(path.dirname(this.file(id, 'tree_json')), 'source-lines.json'),
        'utf8',
      ),
    ) as string[];
    const boundaryConfirmed = !report.warnings.some((w) => w.code === 'boundary_unconfirmed');
    const result = await this.render({
      tree,
      images: this.images(id, tree),
      review: {
        flagged: flaggedBlocks(tree, rawLines, boundaryConfirmed).length,
        kept: Object.keys(this.crops(id, tree)).length,
      },
      rawLines,
      outputDir: folder,
      accountLabel: p.accountLabel,
      appVersion: this.version,
      identity: p.target,
      boundaryConfirmed,
      includeAdoptionTable: options.includeAdoptionTable,
    });
    try {
      const fresh = {
        pdf: { file: result.pdfPath, bytes: await fs.readFile(result.pdfPath) },
        docx: { file: result.docxPath, bytes: await fs.readFile(result.docxPath) },
      };
      const outcome = {
        pullId: id,
        reissued: false,
        replaced: [] as ('pdf' | 'docx')[],
      } as ReissueOutcome;
      for (const kind of ['pdf', 'docx'] as const) {
        const recorded = String(
          this.store.one('SELECT sha256 FROM artifacts WHERE pull_id=? AND kind=?', id, kind)?.sha256 ??
            '',
        );
        const current = await fs.readFile(this.file(id, kind)).catch(() => undefined);
        // The library's copy is the verified one only while its checksum is the recorded one.
        const intact = !!current && sha(current) === recorded;
        const digest = await contentDigest(kind, fresh[kind].bytes);
        // Content, not bytes: a copy made before renders were reproducible still carries its time.
        const differs = async (bytes: Buffer | undefined, sha256: string) =>
          bytes ? (await contentDigest(kind, bytes)) !== digest : sha(fresh[kind].bytes) !== sha256;
        // A copy that was altered or removed on disk is replaced whatever the new render holds:
        // the render usually equals the recorded checksum, and the file must be made whole again.
        const replace = !intact || (await differs(current, recorded));
        const delivered = options.delivered?.[kind] ?? recorded;
        const handedOut =
          delivered === recorded && intact ? current : await this.earlierVersion(id, kind, delivered);
        const changed = await differs(handedOut, delivered);
        if (replace) outcome.replaced.push(kind);
        outcome[kind] = { delivered, current: replace ? sha(fresh[kind].bytes) : recorded, changed };
        if (changed) outcome.reissued = true;
      }
      if (!outcome.replaced.length) {
        await fs.rm(folder, { recursive: true, force: true });
        return outcome;
      }
      const report2 = await fs.readFile(result.reportPath);
      const at = now();
      this.store.tx(() => {
        for (const kind of outcome.replaced) {
          const old = this.store.one(
            'SELECT path,sha256 FROM artifacts WHERE pull_id=? AND kind=?',
            id,
            kind,
          )!;
          // A copy made whole again with the same checksum is no earlier version: nothing changed.
          if (String(old.sha256) !== outcome[kind].current)
            this.store.run(
              'INSERT INTO reissues(id,pull_id,kind,reissued_at,old_path,old_sha256,new_sha256,app_version) VALUES(?,?,?,?,?,?,?,?)',
              randomUUID(),
              id,
              kind,
              at,
              String(old.path),
              String(old.sha256),
              outcome[kind].current,
              this.version,
            );
          this.store.run(
            'UPDATE artifacts SET path=?,sha256=?,bytes=? WHERE pull_id=? AND kind=?',
            path.relative(this.root, fresh[kind].file),
            sha(fresh[kind].bytes),
            fresh[kind].bytes.length,
            id,
            kind,
          );
        }
        this.store.run(
          'UPDATE artifacts SET path=?,sha256=?,bytes=? WHERE pull_id=? AND kind=?',
          path.relative(this.root, result.reportPath),
          sha(report2),
          report2.length,
          id,
          'verify_report',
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
      // A document that did not change keeps its earlier file; the new copy is not needed. The
      // database already names this folder: a copy that cannot be removed just now, as when
      // another program holds it, is left there, never a reason to remove the folder.
      for (const kind of ['pdf', 'docx'] as const)
        if (!outcome.replaced.includes(kind))
          await fs.rm(fresh[kind].file, { force: true }).catch(() => {});
      return outcome;
    } catch (err) {
      await fs.rm(folder, { recursive: true, force: true });
      throw err;
    }
  }
  /** Earlier versions of a pull's documents, newest first. */
  reissues(id: string) {
    return this.store
      .all(
        'SELECT kind,reissued_at,old_sha256,new_sha256 FROM reissues WHERE pull_id=? ORDER BY reissued_at DESC',
        id,
      )
      .map((r) => ({
        kind: String(r.kind) as 'pdf' | 'docx',
        at: String(r.reissued_at),
        oldSha256: String(r.old_sha256),
        newSha256: String(r.new_sha256),
      }));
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
      pages: (JSON.parse(String(row.verify_report_json)) as VerifyReport).stats.pdfPages,
      gaps: tree.blocks.filter((b) => b.type === 'gap'),
      // Figures and equations kept as pictures, each with the checksum of its picture.
      images: tree.blocks.flatMap((b) =>
        b.type === 'image'
          ? [{ blockId: b.id, kind: b.kind, sha256: b.sha256, width: b.width, height: b.height }]
          : [],
      ),
      sha256: Object.fromEntries(
        this.store
          .all('SELECT kind,sha256 FROM artifacts WHERE pull_id=?', id)
          .map((a) => [a.kind, a.sha256]),
      ),
    };
  }
  /**
   * The checksums of a pull's documents as a bundle delivered them, from the inventory recorded
   * when the bundle was written. The bundle folder itself may since have been moved.
   */
  delivered(archive: BundleIndex, pullId: string): { pdf?: string; docx?: string } {
    // Every bundle names a pull's documents ending in the start of its ID, whatever comes first
    // (a whole code adds the chapter's place in the contents). Only one file may match.
    const tail = '_' + pullId.slice(0, 6);
    const find = (folder: string, ext: string) => {
      const hits = archive.files.filter(
        (f) => f.name.startsWith(folder + '/') && f.name.endsWith(tail + ext),
      );
      return hits.length === 1 ? hits[0]!.sha256 : undefined;
    };
    return { pdf: find('pdf', '.pdf'), docx: find('docx', '.docx') };
  }
  /** The page count of a pull's verified PDF. */
  private pages(id: string): number {
    const report = JSON.parse(String(this.store.pullRow(id).verify_report_json)) as VerifyReport;
    return report.stats.pdfPages;
  }
  private checksum(id: string, kind: 'pdf' | 'docx'): string {
    return String(
      this.store.one('SELECT sha256 FROM artifacts WHERE pull_id=? AND kind=?', id, kind)?.sha256 ?? '',
    );
  }
  /** How a pull is named on the combined PDF's contents page: words its document already prints. */
  private contentsEntry(id: string): { heading: string; code: string } {
    const row = this.store.pullRow(id);
    const tree = validateTree(JSON.parse(String(row.tree_json)));
    const first = tree.blocks.find((b) => b.type === 'heading');
    return {
      heading: contentsHeading(
        first?.type === 'heading' ? first : undefined,
        String(row.target_canonical),
        String(row.scope_kind),
      ),
      code: String(row.header_line),
    };
  }
  /** A pull as an error names it, so one among many can be found: its code, unit and jurisdiction. */
  private named(id: string): string {
    const t = this.store.summary(this.store.pullRow(id)).target;
    return t.codeId + ' ' + unitName(t) + ' (' + t.jurisdiction + ')';
  }
  /**
   * The bytes of a pull's document, only if they are the verified ones. A file that was altered or
   * removed on disk stops the export, bundle or combined PDF with the pull's name and the remedy.
   */
  private async verifiedBytes(id: string, kind: 'pdf' | 'docx') {
    const what = 'The saved ' + (kind === 'pdf' ? 'PDF' : 'Word document') + ' of ' + this.named(id);
    const remedy =
      ' Open that pull in the Library and choose Make documents again, which rebuilds it from the saved capture. Then export again.';
    const bytes = await fs.readFile(this.file(id, kind)).catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') throw Error(what + ' is missing from the library folder.' + remedy);
      throw e;
    });
    const record = this.store.one('SELECT sha256 FROM artifacts WHERE pull_id=? AND kind=?', id, kind);
    if (sha(bytes) !== record?.sha256) throw Error(what + ' differs from its verified copy.' + remedy);
    return bytes;
  }
  /** Printing in a scratch folder that is removed afterwards. */
  private async printing<T>(work: (print: (html: string) => Promise<Buffer>) => Promise<T>) {
    const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'codepull-contents-'));
    try {
      return await work((html) => printPage(html, scratch));
    } finally {
      await fs.rm(scratch, { recursive: true, force: true });
    }
  }
  /**
   * Every part's verified PDF in one file, after a contents page CodePull makes. The section pages
   * are the verified ones, unchanged; the file is checked page for page against them.
   */
  private async combineChecked(parts: CombinedPart[]) {
    const combined = await this.printing((print) => combinePdfs(parts, print));
    await verifyCombined(combined, parts);
    return combined;
  }
  /** A pull as a combined PDF holds it: its contents entry, its pages and its chapter. */
  combineEntry(id: string): CombineEntry {
    const { heading, code } = this.contentsEntry(id);
    // "Chapter SPS 382 …" is the chapter SPS382, as its pulls' keys name it.
    const printed = /(?:^|·)\s*Chapter\s+([A-Z]{2,4}\s\d+[A-Z]?(?:\sAppendix)?(?=\s|$)|[\w.-]+)/i.exec(
      code,
    )?.[1];
    const chapter = printed && canonicalSection(printed);
    return { pullId: id, heading, code, pages: this.pages(id), ...(chapter && { chapter }) };
  }
  /** What the combine dialog shows. The contents page is laid out once to count its pages. */
  async combinePreview(ids: string[]): Promise<CombinePreview> {
    const entries = ids.map((id) => this.combineEntry(id));
    return {
      entries,
      contentsPages: await this.printing((print) => contentsPageCount(entries, print)),
    };
  }
  /**
   * Pulls from the library in one PDF, in the order given: a contents page, then each section's
   * verified pages unchanged, checked page for page. For `pdf`, `dest` is the file to write and a
   * .pull.json goes beside it; for `folder`, `dest` is where the folder is made. Reasons, dates and
   * sources go beside the PDF, never into it (rule 4). The name names the folder; it is not printed.
   */
  async combine(
    ids: string[],
    options: { order: CombineOrder; format: 'pdf' | 'folder'; name: string },
    dest: string,
  ): Promise<CombineResult> {
    const parts: (CombinedPart & { pullId: string })[] = [];
    for (const id of ids)
      parts.push({ pullId: id, pdf: await this.verifiedBytes(id, 'pdf'), ...this.contentsEntry(id) });
    const combined = await this.combineChecked(parts);
    const record = (file: string) => ({
      kind: 'combined',
      createdAt: now(),
      appVersion: this.version,
      file,
      sha256: sha(combined.bytes),
      pages: combined.pages,
      contentsPages: combined.contentsPages,
      order: options.order,
      sections: parts.map((part, i) => ({
        n: i + 1,
        startsOnPage: combined.starts[i],
        heading: part.heading,
        pull: this.sidecar(part.pullId),
      })),
    });
    const result = { sections: parts.length, pages: combined.pages };
    if (options.format === 'pdf') {
      const file = /\.pdf$/i.test(dest) ? dest : dest + '.pdf';
      await replaceTogether([
        [file, combined.bytes],
        [
          file.replace(/\.pdf$/i, '') + '.pull.json',
          JSON.stringify(record(path.basename(file)), null, 2),
        ],
      ]);
      return { path: file, ...result };
    }
    const base = folderName(options.name, 'Combined');
    let folder = path.join(dest, base);
    for (let n = 2; await exists(folder); n++) folder = path.join(dest, base + '_' + n);
    const tmp = await fs.mkdtemp(path.join(dest, '.codepull-combined-'));
    try {
      await fs.mkdir(path.join(tmp, 'pdf'));
      await fs.mkdir(path.join(tmp, 'docx'));
      const files: { name: string; bytes: number; sha256: string }[] = [];
      const write = async (name: string, data: string | Buffer) => {
        const bytes = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
        await fs.writeFile(path.join(tmp, name), bytes, { flag: 'wx' });
        files.push({ name, bytes: bytes.length, sha256: sha(bytes) });
      };
      // Named in the PDF's order, so the folder lists them that way.
      const width = Math.max(2, String(parts.length).length);
      const names = parts.map(
        (part, i) =>
          String(i + 1).padStart(width, '0') +
          '-' +
          this.filename(part.pullId) +
          '_' +
          part.pullId.slice(0, 6),
      );
      for (const [i, part] of parts.entries()) {
        await write('pdf/' + names[i] + '.pdf', part.pdf);
        await write(
          'pdf/' + names[i] + '.pull.json',
          JSON.stringify(this.sidecar(part.pullId), null, 2),
        );
        await write('docx/' + names[i] + '.docx', await this.verifiedBytes(part.pullId, 'docx'));
      }
      await write(COMBINED, combined.bytes);
      const rows = [
        [
          '#',
          'Section',
          'Code',
          'Edition',
          'Jurisdiction',
          'Starts on page',
          'Pages',
          'Pull date (UTC)',
          'Account',
          'Source',
          'Flags',
          'PDF',
          'PDF sha256',
        ],
        ...parts.map((part, i) => {
          const p = this.store.summary(this.store.pullRow(part.pullId));
          return [
            String(i + 1),
            part.heading,
            p.target.codeId,
            p.target.edition,
            p.target.jurisdiction,
            String(combined.starts[i]),
            String(this.pages(part.pullId)),
            p.pulledAt,
            p.accountLabel,
            p.sourceUrl,
            [
              p.needsReview || p.gapCount ? reviewLabel(p) : '',
              p.target.scope === 'custom' ? 'Partial' : '',
              p.isModelText ? 'Model text (page adopts without amendments)' : '',
              p.changed ? 'Text changed since the previous pull' : '',
            ]
              .filter(Boolean)
              .join('; '),
            'pdf/' + names[i] + '.pdf',
            this.checksum(part.pullId, 'pdf'),
          ];
        }),
      ];
      const table = rows.map((r) => '| ' + r.map(md).join(' | ') + ' |');
      table.splice(1, 0, '|' + rows[0]!.map(() => '---').join('|') + '|');
      await write(
        'INDEX.md',
        '# ' +
          md(options.name) +
          '\n\nSections combined from the CodePull library. The documents hold code text only. Dates and sources are recorded here and in each .pull.json.\n\n' +
          table.join('\n') +
          '\n\n' +
          COMBINED +
          ' holds every PDF above in this order, page for page, after a contents page CodePull made. Each section keeps its own page numbers. docx/ holds the Word document of each section.\n',
      );
      await write(
        'manifest.json',
        JSON.stringify(
          {
            ...record(COMBINED),
            documents: parts.map((part, i) => ({
              pullId: part.pullId,
              pdf: 'pdf/' + names[i] + '.pdf',
              docx: 'docx/' + names[i] + '.docx',
            })),
            files,
          },
          null,
          2,
        ),
      );
      // Antivirus or a sync client may still hold a file written a moment ago.
      await renameRetrying(tmp, folder);
      return { path: folder, ...result };
    } catch (err) {
      // What cannot be removed just now is left; the reason the folder was not made is what matters.
      await fs.rm(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {});
      throw err;
    }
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
  async bundle(plan: Plan, dest: string, reissue?: BundleReissue) {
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
            '#',
            'Code',
            'Edition',
            'Jurisdiction',
            'Section',
            'Reason',
            'Origin',
            'Status',
            'Pull date (UTC)',
            'Account',
            'Source',
            'PDF',
            'Flags',
            'Pages',
            'PDF sha256',
            ...(reissue ? ['Delivered PDF sha256', 'Reissued'] : []),
          ],
        ];
      // Everything a reader must know about what is missing or uncertain, grouped by what to do about it.
      const report = {
        blocked: [] as string[],
        failed: [] as string[],
        pending: [] as string[],
        review: [] as string[],
        gaps: [] as string[],
        notes: [] as string[],
        reused: [] as string[],
        unfollowed: [] as string[],
        reserved: [] as string[],
        deleted: [] as string[],
      };
      const entries: unknown[] = [];
      // A chapter the page printed as reserved: the job is done and there is no document.
      const reservedJob = (job: (typeof jobs)[number] | undefined) =>
        job?.status === 'complete' && !job.pullId && this.store.jobCheckpoint(job.id).reserved === true;
      // A chapter its page showed as deleted from the code the jurisdiction adopted: likewise.
      const deletedChapterJob = (job: (typeof jobs)[number] | undefined) =>
        job?.status === 'complete' && !job.pullId && this.store.jobCheckpoint(job.id).deleted === true;
      const copied = new Set<string>();
      const included = plan.items.filter((i) => i.included);
      const depths = new Map(
        this.store
          .all('SELECT id,xref_depth FROM pull_items WHERE plan_id=?', plan.id)
          .map((r) => [String(r.id), Number(r.xref_depth)]),
      );
      const caps = {
        depth: plan.mode === 'project' ? (plan.maxXrefDepth ?? 1) : 0,
        perSection: plan.maxXrefPerParent ?? 5,
        total: plan.maxXrefTotal ?? 15,
      };
      const origins: Record<NonNullable<PlanItem['origin']>, string> = {
        user: 'Requested',
        project_fact: 'Project fact',
        xref: 'Cross-reference',
        agent_suggestion: 'Suggested',
      };
      const accounts = new Map(this.store.accounts().map((a) => [a.id, a.label]));
      // A whole code's documents are named in the contents' order, so a folder lists them that way.
      const places = new Map<string, string>();
      const width = Math.max(2, String(plan.harvest?.chapters.length ?? 0).length);
      plan.harvest?.chapters.forEach((chapter, i) => {
        const job = chapter.itemId ? jobs.find((j) => j.itemId === chapter.itemId) : undefined;
        if (job?.pullId && !places.has(job.pullId))
          places.set(job.pullId, String(i + 1).padStart(width, '0') + '-');
      });
      const documentName = (pullId: string) =>
        (places.get(pullId) ?? '') + this.filename(pullId) + '_' + pullId.slice(0, 6);
      included.forEach((item, position) => {
        const n = position + 1;
        const job = jobs.find((j) => j.itemId === item.id);
        const row = job?.pullId
          ? this.store.one("SELECT * FROM pulls WHERE id=? AND status!='deleted'", job.pullId)
          : undefined;
        const p = row ? this.store.summary(row) : undefined;
        const deleted = !!job?.pullId && !p;
        const filename = p ? documentName(p.id) : '';
        const flags = p
          ? [
              p.needsReview || p.gapCount ? reviewLabel(p) : '',
              p.isModelText ? 'Model text (page adopts without amendments)' : '',
              p.changed ? 'Text changed since the previous pull' : '',
              job?.fromCache ? 'From the library' : '',
            ].filter(Boolean)
          : [];
        const name = item.codeId + ' § ' + item.section;
        rows.push([
          String(n),
          item.codeId,
          item.edition,
          item.jurisdiction,
          item.section,
          item.reason,
          origins[item.origin ?? 'user'],
          deleted
            ? 'removed from library'
            : reservedJob(job)
              ? 'reserved'
              : deletedChapterJob(job)
                ? 'deleted by the jurisdiction'
                : (job?.status ?? 'pending'),
          p?.pulledAt ?? '',
          p?.accountLabel ?? (job ? (accounts.get(job.accountId) ?? '') : ''),
          p?.sourceUrl ?? '',
          p ? 'pdf/' + filename + '.pdf' : '',
          flags.join('; '),
          p ? String(this.pages(p.id)) : '',
          p ? this.checksum(p.id, 'pdf') : '',
          ...(reissue
            ? p && reissue.outcomes.get(p.id)
              ? [
                  reissue.outcomes.get(p.id)!.pdf.delivered,
                  reissue.outcomes.get(p.id)!.reissued ? 'yes' : 'no',
                ]
              : ['', '']
            : []),
        ]);
        entries.push({
          n,
          item,
          status: job?.status,
          blockedReason: job?.blockedReason,
          detail: job?.detail,
          note: job?.note,
          fromCache: job?.fromCache,
          pull: p ? this.sidecar(p.id) : null,
          ...(reissue && p && reissue.outcomes.get(p.id) && { reissue: reissue.outcomes.get(p.id) }),
        });
        const line = (text: string) => '- #' + n + ' ' + md(name) + ' — ' + md(text);
        if (!p) {
          if (reservedJob(job)) report.reserved.push(line('Printed as reserved on its page.'));
          else if (deletedChapterJob(job))
            report.deleted.push(line('Struck through as deleted on its page, with no code text.'));
          else if (deleted) report.pending.push(line('The pull was removed from the library.'));
          else if (job?.status === 'blocked')
            report.blocked.push(line((job.blockedReason ?? 'blocked') + ': ' + job.detail));
          else if (job?.status === 'failed') report.failed.push(line(job.detail));
          else if (job?.status === 'cancelled') report.pending.push(line('Cancelled.'));
          else report.pending.push(line(job?.detail || 'Not pulled yet.'));
          return;
        }
        if (job?.fromCache) report.reused.push(line('Saved pull from ' + p.pulledAt + '.'));
        if (job?.note) report.notes.push(line(job.note));
        if (p.needsReview) report.review.push(line(reviewLabel(p)));
        const detail = this.detail(p.id);
        for (const group of detail.checks.filter((c) => c.gap)) {
          report.gaps.push(line(group.label + ' (' + group.count + '). ' + group.detail));
          for (const location of group.locations ?? []) report.gaps.push('  - ' + md(location));
        }
        const depth = depths.get(item.id) ?? 0;
        for (const ref of detail.references) {
          const same = plan.items.find(
            (i) =>
              i.codeId === item.codeId &&
              i.jurisdiction === item.jurisdiction &&
              i.edition === item.edition &&
              i.section === ref,
          );
          // A reference to part of the unit that was pulled is already in the document.
          if (same?.included || ref === item.section || ref.startsWith(item.section + '(')) continue;
          report.unfollowed.push(
            line(
              '§ ' +
                ref +
                ': ' +
                (same
                  ? 'removed from this plan.'
                  : plan.mode !== 'project'
                    ? 'references are followed only in project plans.'
                    : depth >= caps.depth
                      ? 'beyond the depth this plan follows (' + caps.depth + ').'
                      : 'over this plan’s limits (' +
                        caps.perSection +
                        ' per section, ' +
                        caps.total +
                        ' in total).'),
            ),
          );
        }
        for (const ref of detail.externalReferences ?? [])
          report.unfollowed.push(line(ref + ': another document. Not pulled automatically.'));
      });
      const parts: (CombinedPart & { pullId: string })[] = [];
      for (const item of included) {
        const job = jobs.find((j) => j.itemId === item.id);
        const p = job?.pullId
          ? this.store.one("SELECT id FROM pulls WHERE id=? AND status!='deleted'", job.pullId)
          : undefined;
        if (!p || copied.has(String(p.id))) continue;
        const pullId = String(p.id);
        const filename = documentName(pullId);
        const pdf = await this.verifiedBytes(pullId, 'pdf');
        await write('pdf/' + filename + '.pdf', pdf);
        parts.push({ pullId, pdf, ...this.contentsEntry(pullId) });
        await write('pdf/' + filename + '.pull.json', JSON.stringify(this.sidecar(pullId), null, 2));
        if (plan.includeDocx)
          await write('docx/' + filename + '.docx', await this.verifiedBytes(pullId, 'docx'));
        copied.add(pullId);
      }
      // Every section document in one file, after a contents page CodePull makes. The section
      // pages are the verified ones, unchanged; the file is checked page for page against them.
      let combined: Awaited<ReturnType<typeof combinePdfs>> | undefined;
      if (parts.length) {
        combined = await this.combineChecked(parts);
        await write(COMBINED, combined.bytes);
      }
      const table = rows.map((r) => '| ' + r.map(md).join(' | ') + ' |');
      table.splice(1, 0, '|' + rows[0]!.map(() => '---').join('|') + '|');
      // A whole code: every chapter and appendix its contents list, in order, with what became of it.
      const chapters = plan.harvest?.chapters.map((chapter, i) => {
        const job = chapter.itemId ? jobs.find((j) => j.itemId === chapter.itemId) : undefined;
        const pull = job?.pullId
          ? this.store.one("SELECT id FROM pulls WHERE id=? AND status!='deleted'", job.pullId)
          : undefined;
        const pullId = pull ? String(pull.id) : undefined;
        const row = pullId ? this.store.pullRow(pullId) : undefined;
        const summary = row ? this.store.summary(row) : undefined;
        const status =
          chapter.contents === 'reserved' || reservedJob(job)
            ? 'RESERVED'
            : chapter.contents === 'deleted' || deletedChapterJob(job)
              ? 'DELETED'
              : pullId
                ? 'TEXT'
                : 'GAP';
        return {
          n: i + 1,
          title: chapter.title,
          designation: chapter.designation,
          status,
          why:
            status === 'RESERVED'
              ? chapter.contents === 'reserved'
                ? 'Reserved in the contents. Not loaded.'
                : 'Printed as reserved on its page.'
              : status === 'DELETED'
                ? chapter.contents === 'deleted'
                  ? 'Struck through in the contents as deleted from the code this jurisdiction adopted. Not loaded.'
                  : 'Struck through as deleted on its page, which shows no code text.'
                : status === 'GAP'
                  ? chapter.unlinked
                    ? 'Listed in the contents with no page: the site does not host it. Not loaded.'
                    : chapter.contents === 'gap'
                      ? 'The contents give this chapter no number CodePull can pull by.'
                      : (job?.detail ?? 'Not pulled yet.')
                  : '',
          pages: pullId ? this.pages(pullId) : undefined,
          // What the checks found, and the gaps marked in the document, as the pull records them.
          check: summary ? reviewLabel(summary) : undefined,
          gaps: summary ? summary.gapCount : undefined,
          sha256: pullId ? this.checksum(pullId, 'pdf') : undefined,
          pdf: pullId ? 'pdf/' + documentName(pullId) + '.pdf' : undefined,
          sourceUrl: summary ? summary.sourceUrl : chapter.url,
          pulledAt: summary?.pulledAt,
          adoptionBanner: row?.adoption_banner_raw ? String(row.adoption_banner_raw) : undefined,
          pullId,
        };
      });
      const chapterTable = chapters
        ? [
            '| # | Chapter | Status | Pages | Check | PDF | PDF sha256 | Note |',
            '|---|---|---|---|---|---|---|---|',
            ...chapters.map(
              (c) =>
                '| ' +
                [
                  c.n,
                  c.title,
                  c.status,
                  c.pages ?? '',
                  c.check ?? '',
                  c.pdf ?? '',
                  c.sha256 ?? '',
                  c.why,
                ]
                  .map(md)
                  .join(' | ') +
                ' |',
            ),
          ].join('\n')
        : '';
      await write(
        'INDEX.md',
        '# ' +
          md(plan.title) +
          '\n\nThe documents in this bundle hold code text only. Reasons, dates and sources are recorded here.\n\n' +
          (reissue
            ? 'This bundle reissues ' +
              md(reissue.from) +
              '. Every document was rendered again from its saved capture, with no page loads. Those marked “yes” under Reissued changed; the rest are the files delivered before, unchanged. The earlier files stay in ' +
              md(reissue.from) +
              ' and in the library.\n\n'
            : '') +
          table.join('\n') +
          (chapterTable
            ? '\n\n## Chapters\n\nEvery chapter and appendix the contents of ' +
              md(plan.harvest!.codeId) +
              ' list, in order. TEXT has a PDF. RESERVED is printed as reserved and has none. GAP could not be pulled; the note says why.\n\n' +
              chapterTable
            : '') +
          '\n' +
          (combined
            ? '\n' +
              COMBINED +
              ' holds every PDF above in this order, page for page, after a contents page CodePull made. Each section keeps its own page numbers.\n'
            : ''),
      );
      await write('INDEX.csv', csv(rows));
      const part = (title: string, lines: string[], todo?: string) =>
        lines.length
          ? '## ' + title + '\n\n' + (todo ? todo + '\n\n' : '') + lines.join('\n') + '\n\n'
          : '';
      const gapsBody =
        part(
          'Blocked',
          report.blocked,
          'These stopped and need you. Each line says why and what to do. CodePull never retries a stop on its own and never switches account.',
        ) +
        part(
          'Failed',
          report.failed,
          'These ended after a technical fault. Retry them from the queue.',
        ) +
        part('Not pulled', report.pending) +
        part(
          'Reserved chapters',
          report.reserved,
          'These chapters are printed as reserved, with no text. There is nothing to pull and no document.',
        ) +
        part(
          'Chapters deleted by the jurisdiction',
          [
            ...(plan.harvest?.chapters ?? []).flatMap((c, i) =>
              c.contents === 'deleted' && !c.unlinked
                ? [
                    '- ' +
                      (i + 1) +
                      '. ' +
                      md(c.title) +
                      ' — struck through in the contents. Not loaded.',
                  ]
                : [],
            ),
            ...report.deleted,
          ],
          'The site strikes these chapters through as deleted from the code this jurisdiction adopted, and shows no code text for them. There is nothing to pull and no document. Each is DELETED in INDEX.md when the bundle is a whole code.',
        ) +
        part(
          'Chapters the site does not host',
          (plan.harvest?.chapters ?? []).flatMap((c, i) =>
            c.unlinked
              ? ['- ' + (i + 1) + '. ' + md(c.title) + ' — listed with no page. Not loaded.']
              : [],
          ),
          'The contents list these without a link to a page, so the site holds no text for them here. Each is a GAP in INDEX.md.',
        ) +
        part(
          'Needs human review',
          report.review,
          'Compare these with the source page before relying on them.',
        ) +
        part(
          'Gaps inside pulls',
          report.gaps,
          'Content the page shows that could not be reproduced as text. Each gap is marked in its document.',
        ) +
        part('Notes', report.notes) +
        part(
          'Reused from the library',
          report.reused,
          'These were not pulled again. Refresh any whose date is too old for your purpose.',
        ) +
        part(
          'Cross-references listed but not followed',
          report.unfollowed,
          'Sections and documents the pulled text refers to that are not in this bundle.',
        );
      await write(
        'GAPS.md',
        '# Gaps and review\n\n' + (gapsBody || 'No outstanding gaps.\n\n').replace(/\n\n$/, '\n'),
      );
      await write(
        'FACTS.md',
        '# Project facts\n\n' +
          (plan.facts
            .map(
              (f) =>
                '- ' +
                md(f.label) +
                ' — ' +
                md(f.value) +
                ' (' +
                f.confidence +
                ')' +
                (!f.quote
                  ? ''
                  : quotedIn(plan.request, f.quote)
                    ? '. Your words: “' + md(f.quote) + '”'
                    : '. Claude gave “' + md(f.quote) + '”, which is not in your notes') +
                ' [' +
                md(f.id) +
                ']',
            )
            .join('\n') || 'No project facts recorded.') +
          '\n' +
          (plan.questions.length
            ? '\n## Open questions and assumptions\n\n' +
              plan.questions.map((q) => '- ' + md(q)).join('\n') +
              '\n'
            : '') +
          (plan.request.trim() ? '\n## Request as entered\n\n' + md(plan.request.trim()) + '\n' : ''),
      );
      const manifest = {
        planId: plan.id,
        createdAt: now(),
        appVersion: this.version,
        title: plan.title,
        mode: plan.mode,
        status: plan.status,
        includeDocx: plan.includeDocx,
        limits: {
          crossReferenceDepth: caps.depth,
          crossReferencesPerSection: caps.perSection,
          crossReferencesTotal: caps.total,
        },
        ...(chapters && {
          harvest: {
            jurisdiction: plan.harvest!.jurisdiction,
            codeId: plan.harvest!.codeId,
            edition: plan.harvest!.edition,
            contentsReadAt: plan.harvest!.readAt,
            chapters,
          },
        }),
        counts: {
          items: entries.length,
          documents: copied.size,
          blocked: report.blocked.length,
          failed: report.failed.length,
          notPulled: report.pending.length,
          needsReview: report.review.length,
        },
        ...(reissue && {
          reissue: {
            fromBundle: reissue.from,
            reissuedAt: reissue.at,
            reissued: [...reissue.outcomes.values()].filter((o) => o.reissued).length,
            unchanged: [...reissue.outcomes.values()].filter((o) => !o.reissued).length,
            items: [...reissue.outcomes.values()],
          },
        }),
        combined: combined
          ? {
              file: COMBINED,
              pages: combined.pages,
              contentsPages: combined.contentsPages,
              sections: parts.map((part, i) => ({
                pullId: part.pullId,
                startsOnPage: combined!.starts[i],
              })),
            }
          : null,
        items: entries,
      };
      await write('manifest.json', JSON.stringify(manifest, null, 2));
      // Antivirus or a sync client may still hold a file written a moment ago.
      await renameRetrying(tmp, folder);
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
      // What cannot be removed just now is left; the reason the bundle was not made is what matters.
      await fs
        .rm(published ? folder : tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
        .catch(() => {});
      throw err;
    }
  }
}
