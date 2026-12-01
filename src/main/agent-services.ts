import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  ServiceError,
  type AccountView,
  type AgentServices,
  type CallCtx,
  type GetSectionResult,
  type LibraryHit,
  type PageIdentity,
  type PlanPullsResult,
  type SearchHit,
  type TargetCandidate,
  type VerifySummary,
} from '../agent/services';
import { exactKey, now, RUN_FACTS_PREFIX, type Store } from '../db/store';
import {
  findCrossReferences,
  flattenBlock,
  validateTree,
  VerificationError,
  type SectionTree,
  type VerifyReport,
} from '../document';
import { derivePartialSection } from '../document/partial';
import { DeferError, type PullService } from '../pull/pull-service';
import type { Fact, Plan, PlanItem, Pull, Settings, Target } from '../shared/bridge';
import { flattenFacts, projectFactsSchema, type ProjectFacts } from '../shared/project-facts';
import { chapterDesignation } from '../shared/harvest';
import { budgetLimits, fact as factSchema, section as sectionSchema } from '../shared/validation';
import { BlockedError, Halted, TakenByUser, type SiteAdapter } from '../sites/adapter';
import type { Catalog } from '../sites/catalog';
import type { Library, Staged } from './library';
import { jurisdictionSlug, resolveTargets } from './resolver';

interface Ref {
  target: Target;
  title: string;
  sourceUrl?: string;
}
interface Candidate {
  staged: Staged;
  note?: string;
  expires: number;
}
export interface AgentServiceDeps {
  store: Store;
  library: Library;
  catalog: Catalog;
  pulls: PullService;
  adapter: SiteAdapter;
  settings: () => Settings;
  /** Record a stop state on the account, exactly as the queue does. */
  blockAccount: (accountId: string, error: BlockedError) => void;
  /** New jobs exist. */
  wake: () => void;
  changed: () => void;
  requestText: (runId: string) => string;
  /** Why automated browsing is stopped right now, if it is. */
  halted: () => string | undefined;
  /** True while the user has this account's window open. */
  userBrowsing: (accountId: string) => boolean;
}
const SITE = 'upcodes';
const CANDIDATE_TTL = 30 * 60_000;
const DAY = 86_400_000;
/** The most items the software accepts in one plan, whoever put them there. */
const PLAN_ITEMS_MAX = budgetLimits.maxPlanItems.max;

interface RunFacts {
  structured: ProjectFacts;
  rows: Fact[];
}
/**
 * What a plan run has gathered, as it is kept in the store's settings under one key per run
 * (`RUN_FACTS_PREFIX` and the run's ID). A run that waits for an answer may wait across a restart.
 * Read back with a shape check: a value that does not fit is treated as not there.
 */
const savedRun = z.object({
  facts: z.object({ structured: projectFactsSchema, rows: z.array(factSchema) }).optional(),
  planId: z.string().min(1).max(64).optional(),
});

/** The services Claude's tools call. Every result is metadata: no document text, URL input or credential. */
export function createAgentServices(deps: AgentServiceDeps) {
  const { store, library, catalog, pulls, adapter } = deps;
  const refs = new Map<string, Ref>();
  const candidates = new Map<string, Candidate>();
  const runFacts = new Map<string, RunFacts>();
  const runPlans = new Map<string, string>();
  const singles = new Map<string, number>();

  /** The stored copy of a run's facts and plan, or nothing that can be used. */
  function storedRun(runId: string): z.infer<typeof savedRun> {
    const parsed = savedRun.safeParse(store.get<unknown>(RUN_FACTS_PREFIX + runId, undefined));
    return parsed.success ? parsed.data : {};
  }
  /** Keep what the run has gathered where a restart does not lose it. */
  function remember(runId: string) {
    const facts = runFacts.get(runId);
    const planId = runPlans.get(runId);
    store.set(RUN_FACTS_PREFIX + runId, { ...(facts && { facts }), ...(planId && { planId }) });
  }
  /** The facts this run recorded: from memory, or from the store after a restart. */
  function factsOf(runId: string): RunFacts | undefined {
    const known = runFacts.get(runId) ?? storedRun(runId).facts;
    if (known) runFacts.set(runId, known);
    return known;
  }
  /** The draft this run writes to: from memory, or from the store after a restart. */
  function planOf(runId: string): string | undefined {
    const known = runPlans.get(runId) ?? storedRun(runId).planId;
    if (known) runPlans.set(runId, known);
    return known;
  }
  // A run that is not waiting for an answer cannot be continued, so what it gathered is of no use.
  // At start-up that is every run but those: one that was working when the app closed has ended.
  for (const row of store.all(
    'SELECT key FROM settings WHERE substr(key,1,?)=?',
    RUN_FACTS_PREFIX.length,
    RUN_FACTS_PREFIX,
  )) {
    const key = String(row.key);
    if (store.runs.get(key.slice(RUN_FACTS_PREFIX.length))?.status !== 'awaiting_user')
      store.run('DELETE FROM settings WHERE key=?', key);
  }

  function issue(ref: Ref): string {
    for (const [id, known] of refs)
      if (
        exactKey(known.target) === exactKey(ref.target) &&
        known.target.textBasis === ref.target.textBasis &&
        known.sourceUrl === ref.sourceUrl
      )
        return id;
    if (refs.size > 2000) refs.delete(refs.keys().next().value!);
    const id = 'r_' + randomUUID().slice(0, 8);
    refs.set(id, ref);
    return id;
  }
  function lookup(ref: string): Ref {
    const found = refs.get(ref);
    if (!found)
      throw new ServiceError(
        'not_found',
        'Unknown ref. Use a ref returned by resolve_code or site_search.',
      );
    return found;
  }
  /**
   * A ref's target with a section named beside it. A section inside the ref's chapter or article
   * narrows the pull to that section. The ref's own unit named again changes nothing: a whole
   * chapter stays a whole chapter, an article an article.
   */
  function narrowed(target: Target, section: string | undefined, example: string): Target {
    if (!section) return target;
    const parsed = sectionSchema.safeParse(section);
    if (!parsed.success)
      throw new ServiceError('invalid_args', 'Give a section number such as ' + example + '.');
    if (parsed.data.toLowerCase() === target.section.toLowerCase()) return target;
    return {
      ...target,
      section: parsed.data,
      scope: parsed.data.includes('(') ? 'subsection' : 'section',
    };
  }
  /**
   * The page to try first for a ref: its own, or else the one the user gave with the request. The
   * user's page counts only when it is a chapter page of the ref's code; a page of another code
   * says nothing about this one. What is passed on is the address as the site module rebuilt it
   * from its parts, never the text the user typed, and the pull service parses it again and loads
   * only what app code may load, as for every address.
   */
  function firstPage(ref: Ref, ctx: CallCtx): string | undefined {
    if (ref.sourceUrl) return ref.sourceUrl;
    const given = ctx.options.sourceUrl ? adapter.parseViewerURL(ctx.options.sourceUrl) : null;
    return given?.chapter &&
      given.jurisdiction === ref.target.jurisdiction &&
      given.codeId === ref.target.codeId
      ? given.sourceUrl
      : undefined;
  }
  function hit(row: Record<string, unknown>): LibraryHit {
    const p = store.summary(row);
    const age = Math.max(0, Math.floor((Date.now() - Date.parse(p.pulledAt)) / DAY));
    const staleness = deps.settings().stalenessDays;
    return {
      pull_id: p.id,
      site_id: String(row.site_id ?? SITE),
      jurisdiction: p.target.jurisdiction,
      code_id: p.target.codeId,
      edition: p.target.edition,
      section: p.target.section,
      scope_kind: p.target.scope,
      pulled_at: p.pulledAt,
      age_days: age,
      verify_status: p.status,
      needs_review: p.needsReview,
      is_model_text: p.isModelText,
      account_label: p.accountLabel,
      stale: !!staleness && age > staleness,
    };
  }
  function account(accountId: string) {
    const found = store.accounts().find((a) => a.id === accountId);
    if (!found) throw new ServiceError('account_unavailable', 'Unknown account. Call list_accounts.');
    if (found.status === 'needs_login' || found.status === 'expired')
      throw new ServiceError(
        'account_unavailable',
        'The account "' + found.label + '" needs the user to sign in.',
        false,
        {
          account_status: found.status,
        },
      );
    if (found.status === 'blocked')
      throw new ServiceError(
        'account_unavailable',
        'The account "' + found.label + '" stopped on a block. The user must resume it.',
        false,
        {
          account_status: found.status,
        },
      );
    return found;
  }
  /**
   * A short name as the site writes it in page addresses. A tool argument is never used as any
   * other part of an address, so it cannot name a path, a query or a pattern.
   */
  function slugArg(value: string, what: string): string {
    const name = value.trim().toLowerCase();
    if (!/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(name))
      throw new ServiceError(
        'invalid_args',
        what + ' must be a short name as list_site_codes returns it, such as ca-electric-code-2022.',
      );
    return name;
  }
  /** Whether a pull's identity, and its titles when those are shared, contain every word asked for. */
  function matchesIdentity(p: Pull, query: string, titles: boolean): boolean {
    const words = query.toLowerCase().match(/[\p{L}\p{N}.()]+/gu) ?? [];
    const hay = [
      p.target.codeId,
      p.target.jurisdiction,
      p.target.edition,
      p.target.section,
      ...(titles ? [p.title, p.headerLine] : []),
    ]
      .join(' ')
      .toLowerCase();
    return words.every((w) => hay.includes(w));
  }
  function browsing() {
    // A stop on the site holds for every account and for Claude as much as for the queue.
    const why = deps.halted();
    if (why) throw new ServiceError('needs_user', why);
  }
  /** Translate a stop state for the model and record it on the account. Never retried here. */
  function stopped(error: unknown, accountId: string): never {
    if (error instanceof BlockedError) {
      deps.blockAccount(accountId, error);
      throw new ServiceError('blocked', error.message, false, { blocked_reason: error.reason });
    }
    if (error instanceof VerificationError)
      throw new ServiceError(
        'blocked',
        'The extracted section failed verification. ' + error.message,
        false,
        {
          blocked_reason: 'verification_failed',
        },
      );
    if (error instanceof Halted) throw new ServiceError('needs_user', error.message);
    if (error instanceof TakenByUser)
      throw new ServiceError(
        'account_unavailable',
        'The user has this account’s window open. They must choose Done in it before CodePull can use the account.',
      );
    if (error instanceof DeferError)
      throw new ServiceError(
        'blocked',
        "This account's page-load limit is reached for now. Try again later.",
        false,
        {
          blocked_reason: 'pacing_limit',
          retry_at: new Date(error.until).toISOString(),
        },
      );
    throw error;
  }
  function editionOf(jurisdiction: string, codeId: string) {
    return (
      catalog.code(SITE, jurisdiction, codeId)?.edition ?? codeId.match(/(?:19|20)\d{2}/g)?.at(-1) ?? ''
    );
  }
  function adoptionOf(raw?: string | null) {
    return !raw
      ? 'unknown'
      : /^Adopts Without Amendments/i.test(raw)
        ? 'without_amendments'
        : ('with_amendments' as const);
  }
  function summarize(
    tree: SectionTree,
    report: VerifyReport,
    target: Target,
    extra: Pick<GetSectionResult, 'candidate_id' | 'pull_id' | 'from_cache' | 'note'>,
  ): GetSectionResult {
    const titles = deps.settings().textSharing !== 'none';
    const count = (type: string) => tree.blocks.filter((b) => b.type === type).length;
    return {
      ...extra,
      target: {
        jurisdiction: target.jurisdiction,
        code_id: target.codeId,
        edition: target.edition,
        section: target.section,
        scope_kind: target.scope,
      },
      source_url: tree.meta.sourceUrl,
      pulled_at: tree.meta.pulledAt,
      adoption_status: adoptionOf(tree.meta.adoptionBannerRaw),
      untrusted_adoption_banner: tree.meta.adoptionBannerRaw,
      // Chapter and article titles are headings too. At `none` they stay on this computer.
      untrusted_header_line: titles ? tree.meta.headerLine : '',
      outline: tree.blocks
        .filter((b) => b.type === 'heading')
        .slice(0, 60)
        .map((b) => ({
          marker: [...(b.prefixTags ?? []), b.marker].join(' '),
          untrusted_title: titles ? b.text.slice(0, 100) : '',
          depth: b.depth,
        })),
      counts: {
        blocks: tree.blocks.length,
        headings: count('heading'),
        list_items: count('list_item'),
        notes: count('note'),
        gaps: count('gap'),
      },
      verify: {
        status: report.status,
        warnings: report.warnings
          .slice(0, 20)
          .map((w) => ({ code: w.code, message: w.message.slice(0, 200) })),
      },
      needs_review: report.status !== 'verified',
    };
  }
  function summaryOf(report: VerifyReport, id: string): VerifySummary {
    return {
      id,
      status: report.status,
      checks: Object.fromEntries(
        Object.entries(report.checks).map(([k, c]) => [
          k,
          c.skipped ? 'skipped' : c.ok ? 'pass' : 'fail',
        ]),
      ),
      warnings: report.warnings
        .slice(0, 30)
        .map((w) => ({ code: w.code, message: w.message.slice(0, 200) })),
      needs_review: report.status !== 'verified',
    };
  }
  function sweep() {
    const at = Date.now();
    for (const [id, c] of candidates)
      if (c.expires < at) {
        candidates.delete(id);
        void library.discard(c.staged);
      }
  }
  function toCandidate(
    m: { target: Target; title: string; location: TargetCandidate['location'] },
    sourceUrl?: string,
  ): TargetCandidate {
    const row = store.find(m.target);
    return {
      ref: issue({ target: m.target, title: m.title, sourceUrl }),
      site_id: SITE,
      jurisdiction: m.target.jurisdiction,
      code_id: m.target.codeId,
      edition: m.target.edition,
      section: m.target.section,
      scope_kind: m.target.scope === 'custom' ? 'section' : m.target.scope,
      text_basis: m.target.textBasis,
      untrusted_title: m.title,
      banner_status:
        catalog.facts(SITE, m.target.jurisdiction, m.target.codeId)?.adoption?.status ??
        'unverified_banner',
      location: m.location,
      in_library:
        row && (m.target.textBasis !== 'model_via_unamended_page' || row.is_model_text)
          ? hit(row)
          : undefined,
    };
  }
  /** Blocks to keep when the user asked to leave out the units under some markers. */
  function without(tree: SectionTree, skip: string[]): string[] {
    const wanted = new Set(skip.map((s) => s.replace(/\s+/g, '').toUpperCase()));
    const keep: string[] = [];
    let skipping: number | undefined;
    for (const b of tree.blocks) {
      if (b.type === 'heading') {
        if (skipping !== undefined && b.depth <= skipping) skipping = undefined;
        if (skipping === undefined && wanted.has(b.marker.replace(/\s+/g, '').toUpperCase()))
          skipping = b.depth;
      }
      if (skipping === undefined && b.type !== 'gap') keep.push(b.id);
    }
    return keep;
  }

  const services: AgentServices = {
    listAccounts(siteId) {
      return store
        .accounts()
        .filter((a) => !siteId || a.siteId === siteId)
        .map((a): AccountView => ({
          account_id: a.id,
          label: a.label,
          site_id: a.siteId,
          status: a.status as AccountView['status'],
          is_default: a.isDefault,
          last_verified_at: a.checkedAt,
        }));
    },
    searchLibrary(args) {
      const limit = Math.min(25, Math.max(1, args.limit ?? 10));
      if (args.jurisdiction && args.code_id && args.edition && args.section) {
        const parsed = sectionSchema.safeParse(args.section);
        if (parsed.success) {
          const target: Target = {
            jurisdiction: jurisdictionSlug(adapter, args.jurisdiction),
            codeId: slugArg(args.code_id, 'code_id'),
            edition: args.edition,
            section: parsed.data,
            scope: parsed.data.includes('(') ? 'subsection' : 'section',
            textBasis: 'jurisdiction_adopted',
          };
          const row = store.find(target);
          return row ? [hit(row)] : [];
        }
      }
      const query = [args.query, args.section].filter(Boolean).join(' ');
      // A search over the saved text would tell Claude which pulls contain a word. Below the
      // `excerpts` setting it looks only at what identifies a pull, and at titles when those are shared.
      const sharing = deps.settings().textSharing;
      const found =
        sharing === 'excerpts'
          ? store.pulls(query)
          : store.pulls().filter((p) => matchesIdentity(p, query, sharing !== 'none'));
      return found
        .filter(
          (p) =>
            !p.isSample &&
            (!args.jurisdiction ||
              p.target.jurisdiction === jurisdictionSlug(adapter, args.jurisdiction)) &&
            (!args.code_id || p.target.codeId === args.code_id.toLowerCase()) &&
            (!args.edition || p.target.edition === args.edition),
        )
        .slice(0, limit)
        .map((p) => hit(store.pullRow(p.id)));
    },
    async listSiteCodes(args, ctx) {
      const jurisdiction = slugArg(jurisdictionSlug(adapter, args.jurisdiction), 'jurisdiction');
      const cached = catalog.codes(SITE, jurisdiction);
      const wantsLoad = args.refresh || !cached || cached.stale;
      let accountId: string | undefined;
      if (wantsLoad) {
        browsing();
        accountId = account(
          args.account_id ??
            ctx.options.accountId ??
            store.accounts().find((a) => a.isDefault)?.id ??
            '',
        ).id;
        ctx.progress('Reading the list of codes for ' + jurisdiction + '…');
      }
      try {
        const result = await pulls.listCodes(accountId, jurisdiction, !!args.refresh, ctx.signal);
        return {
          jurisdiction,
          codes: result.codes.slice(0, 200).map((c) => ({
            jurisdiction: c.jurisdiction,
            code_id: c.codeId,
            edition: c.edition,
            untrusted_title: c.title,
          })),
          fetched_at: result.fetchedAt,
          from_cache: result.fromCache,
          browsed: result.browsed,
        };
      } catch (error) {
        return stopped(error, accountId ?? '');
      }
    },
    resolveCode(args) {
      const outcome = resolveTargets(
        {
          codeName: args.code_name,
          edition: args.edition,
          jurisdiction: args.jurisdiction,
          section: args.section,
          scope: args.scope?.kind,
          textBasis: args.text_basis,
        },
        { catalog, store, adapter },
      );
      return {
        candidates: outcome.matches.slice(0, 8).map((m) => toCandidate(m)),
        ambiguity: outcome.ambiguity,
        hint: outcome.hint,
      };
    },
    async openPage(args, ctx): Promise<PageIdentity> {
      browsing();
      const who = account(args.account_id);
      const ref = lookup(args.ref);
      ctx.progress('Opening ' + ref.title + '…');
      try {
        const meta = await pulls.identify(who.id, ref.target, {
          sourceUrl: firstPage(ref, ctx),
          signal: ctx.signal,
        });
        const titles = deps.settings().textSharing !== 'none';
        return {
          ref: args.ref,
          source_url: meta.sourceUrl,
          jurisdiction: meta.jurisdiction,
          code_id: meta.codeId,
          edition: meta.edition,
          untrusted_title: meta.title ?? '',
          adoption_status: meta.adoptionStatus,
          untrusted_adoption_banner: meta.adoptionBannerRaw,
          untrusted_chapter_label: titles ? meta.chapterLabel : undefined,
          heading_markers: meta.outline.slice(0, 60).map((o) => o.marker),
          section_found: meta.sectionFound,
        };
      } catch (error) {
        return stopped(error, who.id);
      }
    },
    async siteSearch(args, ctx): Promise<SearchHit[]> {
      const jurisdiction = args.jurisdiction
        ? slugArg(jurisdictionSlug(adapter, args.jurisdiction), 'jurisdiction')
        : undefined;
      const codeId = args.code_id ? slugArg(args.code_id, 'code_id') : undefined;
      ctx.progress('Searching the contents of ' + (codeId ?? 'the saved catalog') + '…');
      // A code whose contents were never read gets them read once, at the account's pace.
      if (jurisdiction && codeId && !catalog.facts(SITE, jurisdiction, codeId)?.complete) {
        browsing();
        const who = account(args.account_id);
        try {
          await pulls.readContents(who.id, jurisdiction, codeId, ctx.signal);
        } catch (error) {
          stopped(error, who.id);
        }
      }
      return catalog.search(SITE, args.query, { jurisdiction, codeId }, 25).map((h) => {
        const edition = editionOf(h.jurisdiction, h.codeId);
        const keyword = /^(Article|Section|Chapter)\s+(\S+)/i.exec(h.section ?? '');
        const target: Target =
          h.kind === 'section' && h.section
            ? {
                jurisdiction: h.jurisdiction,
                codeId: h.codeId,
                edition,
                section: keyword ? keyword[2]! : h.section,
                scope: keyword
                  ? keyword[1]!.toLowerCase() === 'chapter'
                    ? 'chapter'
                    : 'article'
                  : 'section',
                textBasis: 'jurisdiction_adopted',
              }
            : {
                jurisdiction: h.jurisdiction,
                codeId: h.codeId,
                edition,
                // A whole chapter keeps its own address when that is a designation ("8b"), so a
                // continuation page that prints the same "Chapter 8" is never taken for the page
                // before it. An address that is not one ("appendix-a") gives way to the
                // designation its heading prints ("A").
                section: !h.chapter
                  ? '1'
                  : /^[A-Z]?\d+[A-Z]?$/i.test(h.chapter.n)
                    ? h.chapter.n
                    : (chapterDesignation(h.chapter.title, h.chapter.n) ?? h.chapter.n),
                scope: 'chapter',
                textBasis: 'jurisdiction_adopted',
              };
        const title = h.kind === 'section' ? (h.section ?? '') + ' ' + h.title : h.title;
        // The chapter a hit was found on is tried first when something on it is pulled.
        const page =
          h.chapter &&
          adapter.resolveUrl(
            {
              jurisdiction: h.jurisdiction,
              codeId: h.codeId,
              edition,
              section: h.chapter.n,
              scope: { kind: 'chapter' },
            },
            { chapters: [h.chapter], outlines: [] },
          )[0]?.chapterUrl;
        return {
          ref: issue({ target, title: title.trim(), sourceUrl: page }),
          kind: h.kind,
          jurisdiction: h.jurisdiction,
          code_id: h.codeId,
          section:
            h.kind === 'section'
              ? h.section
              : h.kind === 'chapter'
                ? 'Chapter ' + h.chapter?.n
                : undefined,
          // A code's name identifies it. Chapter and section titles are headings: not at `none`.
          untrusted_title:
            deps.settings().textSharing === 'none' && h.kind !== 'code' ? '' : h.title.slice(0, 120),
        };
      });
    },
    async getSection(args, ctx) {
      sweep();
      const ref = lookup(args.ref);
      // A ref may name a whole chapter or article. Naming a section inside it narrows the pull;
      // naming the chapter or article itself does not.
      let target = narrowed(ref.target, args.section, '695.3 or 695.4(B)');
      const custom = args.scope?.kind === 'custom';
      if (args.scope && !custom) target = { ...target, scope: args.scope.kind as Target['scope'] };
      if (custom && (!args.scope?.reason?.trim() || !args.scope.skip_markers?.length))
        throw new ServiceError(
          'invalid_args',
          "A partial pull needs skip_markers and the user's reason.",
        );
      if (custom) target = { ...target, scope: 'section' };
      const refresh = !!args.force_refresh || ctx.options.forceRefresh;
      const cached = !refresh && !custom ? store.cache(target) : undefined;
      if (cached) {
        const tree = validateTree(JSON.parse(String(cached.tree_json)));
        ctx.progress('Already in the library: § ' + target.section + '.');
        return summarize(tree, JSON.parse(String(cached.verify_report_json)) as VerifyReport, target, {
          pull_id: String(cached.id),
          from_cache: true,
        });
      }
      browsing();
      const who = account(args.account_id);
      try {
        const outcome = await pulls.pull({
          target,
          accountId: who.id,
          accountLabel: who.label,
          sourceUrl: firstPage(ref, ctx),
          includeAdoptionTable: deps.settings().includeAdoptionTable,
          signal: ctx.signal,
          onStage: (_stage, detail) => ctx.progress(detail),
        });
        let staged = outcome.staged;
        let note = outcome.note;
        if (custom) {
          let partial: ReturnType<typeof derivePartialSection>;
          try {
            partial = derivePartialSection(
              outcome.capture.tree,
              outcome.capture.rawLines,
              without(outcome.capture.tree, args.scope!.skip_markers!),
              args.scope!.reason!.trim(),
            );
            if (partial.tree.meta.scope.kind !== 'custom') throw Error('No part was left out.');
          } catch (error) {
            // The whole section was staged to build the partial one from. Do not leave it behind.
            await library.discard(staged);
            throw new ServiceError(
              'invalid_args',
              'The partial pull could not be built from skip_markers: ' +
                (error instanceof Error ? error.message : 'they match nothing in this section.'),
            );
          }
          const scope = partial.tree.meta.scope;
          if (scope.kind !== 'custom')
            throw new ServiceError('internal', 'The partial scope could not be built.');
          await library.discard(staged);
          staged = await library.stage(
            { ...partial, boundaryConfirmed: outcome.capture.boundaryConfirmed, note },
            {
              ...outcome.target,
              scope: 'custom',
              selection: { includeBlockIds: scope.includeBlockIds, reason: scope.reason },
            },
            who.id,
            who.label,
            false,
            { adapterVersion: adapter.version },
          );
          note = [
            note,
            'Partial pull: ' + args.scope!.skip_markers!.join(', ') + " left out at the user's request.",
          ]
            .filter(Boolean)
            .join(' ');
        }
        candidates.set(staged.id, { staged, note, expires: Date.now() + CANDIDATE_TTL });
        return summarize(staged.capture.tree, staged.report, staged.target, {
          candidate_id: staged.id,
          from_cache: false,
          note,
        });
      } catch (error) {
        return stopped(error, who.id);
      }
    },
    verify(args) {
      if (args.candidate_id) {
        const c = candidates.get(args.candidate_id);
        if (!c) throw new ServiceError('not_found', 'Unknown or expired candidate.');
        return summaryOf(c.staged.report, args.candidate_id);
      }
      const row = store.one(
        "SELECT verify_report_json FROM pulls WHERE id=? AND status!='deleted'",
        args.pull_id ?? '',
      );
      if (!row) throw new ServiceError('not_found', 'Unknown pull.');
      return summaryOf(JSON.parse(String(row.verify_report_json)) as VerifyReport, args.pull_id!);
    },
    async renderDocument(args) {
      const formats = args.formats?.length ? args.formats : (['pdf'] as const);
      if (args.candidate_id) {
        const c = candidates.get(args.candidate_id);
        if (!c) throw new ServiceError('not_found', 'Unknown or expired candidate.');
        if (
          args.include_adoption_table !== undefined &&
          args.include_adoption_table !== c.staged.includeAdoptionTable
        ) {
          const next = await library.stage(
            c.staged.capture,
            c.staged.target,
            c.staged.accountId,
            c.staged.accountLabel,
            false,
            {
              adapterVersion: c.staged.adapterVersion,
              includeAdoptionTable: !!args.include_adoption_table,
            },
          );
          await library.discard(c.staged);
          // The model's handle stays valid: it names this entry, not the folder behind it.
          c.staged = next;
        }
        const name = [
          c.staged.target.codeId,
          c.staged.target.section,
          c.staged.target.jurisdiction,
        ].join('_');
        return { files: formats.map((kind) => ({ kind, path_label: name + '.' + kind })) };
      }
      if (!args.pull_id) throw new ServiceError('invalid_args', 'Give a candidate_id or a pull_id.');
      const row = store.one("SELECT id FROM pulls WHERE id=? AND status!='deleted'", args.pull_id);
      if (!row) throw new ServiceError('not_found', 'Unknown pull.');
      if (args.include_adoption_table !== undefined)
        await library.rerender(args.pull_id, { includeAdoptionTable: args.include_adoption_table });
      return {
        files: formats.map((kind) => ({
          kind,
          path_label: library.filename(args.pull_id!) + '.' + kind,
        })),
      };
    },
    async savePull(args) {
      sweep();
      const c = candidates.get(args.candidate_id);
      if (!c)
        throw new ServiceError('not_found', 'Unknown or expired candidate. Call get_section again.');
      if (c.staged.report.status === 'failed')
        throw new ServiceError(
          'blocked',
          'Verification failed. This candidate cannot be saved.',
          false,
          {
            blocked_reason: 'verification_failed',
          },
        );
      const previous = store.find(c.staged.target);
      const capture = {
        ...c.staged.capture,
        note: [c.note, args.note].filter(Boolean).join(' ') || undefined,
      };
      let id: string;
      try {
        id = library.commit({ ...c.staged, capture });
      } catch (error) {
        // The library refused the capture, as it does one with far less text than the saved pull
        // it would replace. It has removed the staged files, so the candidate is gone too. Claude
        // is told it is a block with its reason, not a fault inside the app.
        if (!(error instanceof BlockedError)) throw error;
        candidates.delete(args.candidate_id);
        throw new ServiceError('blocked', error.message, false, { blocked_reason: error.reason });
      }
      candidates.delete(args.candidate_id);
      const saved = store.pullRow(id);
      deps.changed();
      return {
        pull_id: id,
        superseded_pull_id: previous ? String(previous.id) : undefined,
        pulled_at: String(saved.pulled_at),
        text_changed: !!saved.text_changed,
      };
    },
    recordProjectFacts(facts, ctx) {
      const rows = flattenFacts(facts, deps.requestText(ctx.runId));
      runFacts.set(ctx.runId, { structured: facts, rows });
      remember(ctx.runId);
      return { fact_ids: rows.map((r) => r.id), rows };
    },
    planPulls(args, ctx): PlanPullsResult {
      const cap = deps.settings().budgets.maxPlanItems;
      const facts = factsOf(ctx.runId);
      const known = new Set(facts?.rows.map((r) => r.id));
      const items: PlanItem[] = [];
      const accepted: PlanPullsResult['items'] = [];
      const rejected: PlanPullsResult['rejected'] = [];
      const seen = new Set<string>();
      args.items.forEach((item, index) => {
        const outcome = resolveTargets(
          {
            codeName: item.code_name,
            edition: item.edition,
            jurisdiction: item.jurisdiction,
            section: item.section,
            scope: item.scope?.kind,
            textBasis: item.text_basis,
          },
          { catalog, store, adapter },
        );
        const identities = new Set(
          outcome.matches.map((m) => m.target.jurisdiction + '/' + m.target.codeId),
        );
        if (!outcome.matches.length)
          return rejected.push({
            index,
            code: 'unresolved',
            message: outcome.hint ?? 'No site code matches this item.',
          });
        if (identities.size > 1)
          return rejected.push({
            index,
            code: 'ambiguous',
            message: outcome.ambiguity ?? 'More than one code matches.',
          });
        const target = outcome.matches[0]!.target;
        const key = exactKey(target) + '|' + target.textBasis;
        if (seen.has(key))
          return rejected.push({
            index,
            code: 'duplicate',
            message: 'This target is already in the plan.',
          });
        if (items.length >= cap)
          return rejected.push({
            index,
            code: 'over_cap',
            message: 'The plan is limited to ' + cap + ' items.',
          });
        const reason = item.reason.replace(/\s+/g, ' ').trim().slice(0, 200);
        if (!reason)
          return rejected.push({
            index,
            code: 'invalid',
            message: 'Each item needs a one-line reason.',
          });
        seen.add(key);
        const factIds = (item.evidence_fact_ids ?? []).filter((id) => known.has(id));
        items.push({
          ...target,
          id: randomUUID(),
          reason,
          included: true,
          forceRefresh: ctx.options.forceRefresh,
          factIds,
          origin: factIds.length ? 'project_fact' : 'agent_suggestion',
        });
        const row = store.find(target);
        accepted.push({
          index,
          jurisdiction: target.jurisdiction,
          code_id: target.codeId,
          edition: target.edition,
          section: target.section,
          in_library: !!row,
          pulled_at: row ? String(row.pulled_at) : undefined,
        });
      });
      if (!items.length)
        throw new ServiceError(
          'invalid_args',
          'No plan item could be resolved against the site catalog.',
          false,
          {
            rejected: rejected.length,
            first_problem: rejected[0]?.message ?? '',
          },
        );
      const previousId = planOf(ctx.runId);
      let previous: Plan | undefined;
      try {
        previous = previousId ? store.plan(previousId) : undefined;
      } catch {
        // The draft this run wrote to is gone. It drafts a new one.
      }
      const reuse = previous?.status === 'draft' ? previous : undefined;
      // What the user put into the draft by hand stays through a re-plan: a section they added, a
      // cross-reference they ticked, and whether each is ticked. These come after Claude's own
      // items. A target Claude listed as well is Claude's item, once. The limit on what Claude may
      // draft is not theirs; the most the software accepts in one plan holds for the whole.
      let carried = 0;
      let notCarried = 0;
      for (const own of reuse?.items ?? []) {
        if (own.origin !== 'user' && own.origin !== 'xref') continue;
        const key = exactKey(own) + '|' + own.textBasis;
        if (seen.has(key)) continue;
        if (items.length >= PLAN_ITEMS_MAX) {
          notCarried++;
          continue;
        }
        seen.add(key);
        items.push(own);
        carried++;
      }
      const accountId = ctx.options.accountId ?? store.accounts().find((a) => a.isDefault)?.id ?? '';
      // A title the user typed on the review screen stays through a re-plan, like the sections
      // they added. `projects.name` holds the title Claude last gave this plan, apart from the
      // draft's own: a draft whose title differs from it was edited. An untouched title follows
      // Claude's new one. With no record of what Claude gave, the title there is may be the
      // user's, so it is kept.
      const drafted = args.title.replace(/\s+/g, ' ').trim().slice(0, 120) || 'Project plan';
      const given = reuse && store.one('SELECT name FROM projects WHERE id=?', reuse.id)?.name;
      const titleKept =
        !!reuse && !!reuse.title.trim() && (given === undefined || String(given) !== reuse.title);
      const plan: Plan = {
        id: reuse?.id ?? randomUUID(),
        title: titleKept ? reuse.title : drafted,
        mode: 'project',
        request: deps.requestText(ctx.runId),
        status: 'draft',
        createdAt: reuse?.createdAt ?? now(),
        accountId,
        items,
        facts: facts?.rows ?? reuse?.facts ?? [],
        questions: [],
        includeDocx: ctx.options.includeDocx,
        maxXrefDepth: reuse?.maxXrefDepth ?? 1,
        maxXrefTotal: reuse?.maxXrefTotal ?? 15,
        maxXrefPerParent: reuse?.maxXrefPerParent ?? 5,
      };
      store.tx(() => {
        store.writeDraft(plan, !reuse);
        // Always, with or without facts: the name is Claude's own title for the plan, which is
        // what the next re-plan compares the draft's title with.
        store.run(
          `INSERT INTO projects(id,name,description_text,facts_json,created_at,updated_at) VALUES(?,?,?,?,?,?)
           ON CONFLICT(id) DO UPDATE SET name=excluded.name,
             facts_json=COALESCE(excluded.facts_json,projects.facts_json),updated_at=excluded.updated_at`,
          plan.id,
          drafted,
          plan.request,
          facts ? JSON.stringify(facts.structured) : null,
          now(),
          now(),
        );
      });
      runPlans.set(ctx.runId, plan.id);
      remember(ctx.runId);
      deps.changed();
      return {
        plan_id: plan.id,
        status: 'awaiting_approval',
        accepted: accepted.length,
        carried_over: carried,
        ...(notCarried ? { not_carried_over: notCarried } : {}),
        ...(titleKept ? { title_kept: true as const } : {}),
        items: accepted,
        rejected,
      };
    },
    enqueue(args, ctx) {
      if (args.plan_id) {
        let plan: Plan;
        try {
          plan = store.plan(args.plan_id);
        } catch {
          throw new ServiceError('not_found', 'Unknown plan.');
        }
        if (plan.status === 'draft')
          throw new ServiceError(
            'not_approved',
            'The user has not approved this plan. It runs when they choose Approve & run.',
          );
        const jobs = store.jobs().filter((j) => j.planId === plan.id);
        deps.wake();
        return {
          job_ids: [...new Set(jobs.filter((j) => !j.fromCache).map((j) => j.id))],
          satisfied_from_cache: jobs.filter((j) => j.fromCache).length,
          pull_ids: jobs.flatMap((j) => (j.pullId ? [j.pullId] : [])),
        };
      }
      if (!args.single) throw new ServiceError('invalid_args', 'Give a plan_id or a single request.');
      if (ctx.kind !== 'request')
        throw new ServiceError(
          'not_approved',
          'Only the section the user typed can be queued without an approved plan.',
        );
      const used = singles.get(ctx.runId) ?? 0;
      if (used >= 3)
        throw new ServiceError('budget_exceeded', 'This request has already queued its sections.');
      const ref = lookup(args.single.ref);
      const who = store.accounts().find((a) => a.id === args.single!.account_id);
      if (!who) throw new ServiceError('account_unavailable', 'Unknown account. Call list_accounts.');
      let target = narrowed(ref.target, args.single.section, '695.3');
      if (args.single.scope) target = { ...target, scope: args.single.scope.kind };
      if (target.scope === 'custom')
        throw new ServiceError('invalid_args', 'A partial pull cannot be queued.');
      const plan: Plan = {
        id: randomUUID(),
        title: 'Section ' + target.section + ' · ' + target.edition,
        mode: 'quick',
        request: deps.requestText(ctx.runId),
        status: 'draft',
        createdAt: now(),
        accountId: who.id,
        items: [
          {
            ...target,
            id: randomUUID(),
            reason: 'Requested section',
            included: true,
            forceRefresh: !!args.single.force_refresh || ctx.options.forceRefresh,
            sourceUrl: firstPage(ref, ctx),
            origin: 'user',
          },
        ],
        facts: [],
        questions: [],
        includeDocx: ctx.options.includeDocx,
        maxXrefDepth: 0,
      };
      store.tx(() => store.writeDraft(plan, true));
      store.approve(plan);
      singles.set(ctx.runId, used + 1);
      const jobs = store.jobs().filter((j) => j.planId === plan.id);
      deps.wake();
      deps.changed();
      return {
        job_ids: jobs.filter((j) => !j.fromCache).map((j) => j.id),
        satisfied_from_cache: jobs.filter((j) => j.fromCache).length,
        pull_ids: jobs.flatMap((j) => (j.pullId ? [j.pullId] : [])),
      };
    },
    listXrefs(pullId) {
      const row = store.one("SELECT * FROM pulls WHERE id=? AND status!='deleted'", pullId);
      if (!row) throw new ServiceError('not_found', 'Unknown pull.');
      const tree = validateTree(JSON.parse(String(row.tree_json)));
      const share = deps.settings().textSharing === 'excerpts';
      const p = store.summary(row);
      const all = findCrossReferences(tree);
      const seen = new Set<string>();
      return {
        pull_id: pullId,
        section_refs: all
          .filter(
            (r) =>
              r.kind === 'section' && r.canonical && !seen.has(r.canonical) && seen.add(r.canonical),
          )
          .slice(0, 40)
          .map((r) => ({
            canonical: r.canonical!,
            raw: r.raw.slice(0, 60),
            same_code: r.sameCode,
            in_library:
              r.sameCode &&
              !!store.find({
                ...p.target,
                section: r.canonical!,
                scope: r.canonical!.includes('(') ? 'subsection' : 'section',
              }),
            untrusted_context: share ? r.context.slice(0, 200) : undefined,
          })),
        extract_locators: [
          ...new Set(all.filter((r) => r.kind === 'extract').map((r) => r.raw.slice(0, 40))),
        ].slice(0, 40),
        external: [
          ...new Set(all.filter((r) => r.kind === 'external').map((r) => r.raw.slice(0, 80))),
        ].slice(0, 40),
      };
    },
    readExcerpt(args) {
      if (deps.settings().textSharing !== 'excerpts')
        throw new ServiceError(
          'invalid_args',
          'Text sharing is off. The text is available to the user in the pulled document.',
        );
      const row = store.one(
        "SELECT tree_json FROM pulls WHERE id=? AND status!='deleted'",
        args.pull_id,
      );
      if (!row) throw new ServiceError('not_found', 'Unknown pull.');
      const tree = validateTree(JSON.parse(String(row.tree_json)));
      const from = tree.blocks.findIndex((b) => b.id === args.from_block),
        to = tree.blocks.findIndex((b) => b.id === args.to_block);
      if (from < 0 || to < from) throw new ServiceError('invalid_args', 'Unknown block range.');
      const text = tree.blocks
        .slice(from, to + 1)
        .flatMap(flattenBlock)
        .join('\n');
      return {
        pull_id: args.pull_id,
        from_block: args.from_block,
        to_block: args.to_block,
        untrusted_excerpt: text.slice(0, 800),
        truncated: text.length > 800,
      };
    },
  };
  return {
    services,
    /**
     * Discard every unsaved candidate and what is held in memory for runs, at shutdown and when the
     * user deletes all content. The stored copy of a waiting run's facts is left for the next
     * start; deleting all content removes it in the store.
     */
    async dispose() {
      for (const c of candidates.values()) await library.discard(c.staged).catch(() => {});
      candidates.clear();
      runFacts.clear();
      runPlans.clear();
      singles.clear();
    },
    /** The run has ended: nothing it gathered is kept, in memory or in the store. */
    forgetRun(runId: string) {
      runFacts.delete(runId);
      singles.delete(runId);
      runPlans.delete(runId);
      try {
        store.run('DELETE FROM settings WHERE key=?', RUN_FACTS_PREFIX + runId);
      } catch {
        // The store is closing with the app. The next start removes what an ended run left.
      }
    },
    /** A re-plan replaces the draft it started from instead of adding a second plan. */
    seedPlan(runId: string, planId: string) {
      runPlans.set(runId, planId);
      remember(runId);
    },
  };
}
