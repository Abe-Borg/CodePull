import type { Store } from '../db/store';
import type { Target, TextBasis } from '../shared/bridge';
import { section as sectionSchema, viewerUrl } from '../shared/validation';
import type { CodeInfo, SiteAdapter } from '../sites/adapter';
import { namedChapter, type Catalog } from '../sites/catalog';
import { chapterDesignation } from '../shared/harvest';
import { captureTarget } from '../pull/pull-service';

/** Common abbreviations and the words a site title uses for the same code. Vocabulary, not site data. */
const aliases: Record<string, string[]> = {
  ibc: ['international building code'],
  ifc: ['international fire code'],
  irc: ['international residential code'],
  imc: ['international mechanical code'],
  ipc: ['international plumbing code'],
  ifgc: ['international fuel gas code'],
  iebc: ['international existing building code'],
  iecc: ['international energy conservation code'],
  nec: ['national electrical code', 'nfpa 70'],
  'nfpa 70': ['nfpa 70', 'national electrical code'],
  cbc: ['california building code'],
  cec: ['california electrical code'],
  cfc: ['california fire code'],
  cmc: ['california mechanical code'],
  cpc: ['california plumbing code'],
  crc: ['california residential code'],
};
/** Viewer addresses recorded from earlier manual pulls. They seed lookups before any index is read. */
const observed: (CodeInfo & { names: string[] })[] = [
  {
    jurisdiction: 'california',
    codeId: 'ca-electric-code-2022',
    title: 'California Electrical Code 2022',
    edition: '2022',
    names: ['cec', 'california electrical code'],
  },
  {
    jurisdiction: 'nfpa',
    codeId: 'nfpa-70-2026',
    title: 'NFPA 70, 2026',
    edition: '2026',
    names: ['nec', 'nfpa 70', 'national electrical code'],
  },
];
const plain = (s: string) =>
  s
    .toLowerCase()
    .replace(/\((?:[^)]*)\)/g, ' ')
    .replace(/\b(?:19|20)\d{2}\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const slugify = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

export interface ResolveInput {
  codeName: string;
  edition?: string;
  jurisdiction?: string;
  section: string;
  scope?: Target['scope'];
  textBasis?: TextBasis;
}
export interface Resolved {
  target: Target;
  title: string;
  /** How the chapter address is known. `needs_toc` costs one extra page load. */
  location: 'exact' | 'catalog' | 'guess' | 'needs_toc';
}
export interface ResolveOutcome {
  matches: Resolved[];
  ambiguity?: string;
  hint?: string;
}
export interface ResolverDeps {
  catalog: Catalog;
  store: Store;
  adapter: SiteAdapter;
}

/**
 * The site's own short name for a place, from its name or any spelling of its address part:
 * "North Carolina", "north-carolina" and "north_carolina" are all `north_carolina` on UpCodes.
 */
export function jurisdictionSlug(adapter: SiteAdapter, value: string): string {
  const wanted = plain(value);
  const known = adapter
    .listJurisdictions()
    .find(
      (j) =>
        j.slug === value.trim().toLowerCase() || plain(j.name) === wanted || plain(j.slug) === wanted,
    );
  return known?.slug ?? adapter.placeSlug(value);
}
function nameMatches(code: CodeInfo & { names?: string[] }, name: string): boolean {
  const wanted = plain(name);
  if (!wanted) return false;
  if (code.codeId === slugify(name)) return true;
  const title = plain(code.title),
    slug = plain(code.codeId);
  const forms = [wanted, ...(aliases[wanted] ?? [])];
  if (code.names?.some((n) => forms.includes(n))) return true;
  if (forms.some((f) => title.includes(f) || slug.includes(f))) return true;
  // Every distinctive word of the request appears in the site's title.
  const tokens = wanted
    .split(' ')
    .filter((t) => t.length > 2 && !['code', 'the', 'and', 'for'].includes(t));
  return tokens.length >= 2 && tokens.every((t) => title.includes(t) || slug.includes(t));
}

/**
 * A whole chapter or appendix as the code's contents name it. One named by a section in it, as
 * "101" for Chapter 1 or "A101" for Appendix A, becomes that chapter. When the contents have been
 * read and list no such chapter with a page, it is missing, and the reason names what they do
 * list. Contents never read leave it as given: the pull reads them and decides then.
 */
function wholeChapter(
  section: string,
  scope: Target['scope'],
  code: CodeInfo,
  deps: ResolverDeps,
  siteId: string,
): { section: string; missing?: string } {
  if (scope !== 'chapter') return { section };
  const view = deps.catalog.view(siteId, code.jurisdiction, code.codeId);
  const named = namedChapter(section, view);
  if (named) return { section: named.designation };
  const facts = deps.catalog.facts(siteId, code.jurisdiction, code.codeId);
  if (!facts?.complete) return { section };
  const listing = facts.listing ?? facts.chapters;
  const designations = listing
    .filter((c) => !c.unlinked)
    .map((c) => chapterDesignation(c.title, c.n))
    .filter((d): d is string => !!d);
  const unhosted = listing.some(
    (c) =>
      c.unlinked &&
      [chapterDesignation(c.title, c.n), c.n.toUpperCase()].includes(section.toUpperCase()),
  );
  return {
    section,
    missing: unhosted
      ? 'The contents of ' +
        code.title +
        ' list "' +
        section +
        '" without a page: the site does not host it, so it cannot be pulled.'
      : 'The contents of ' +
        code.title +
        ' list no chapter or appendix "' +
        section +
        '". Name a whole chapter or appendix by its designation as the contents print it' +
        (designations.length ? ', one of: ' + designations.slice(0, 80).join(', ') : '') +
        '.',
  };
}

/** Pure lookup against the catalog, the library and observed addresses. Never loads a page. */
export function resolveTargets(
  input: ResolveInput,
  deps: ResolverDeps,
  siteId = 'upcodes',
): ResolveOutcome {
  const parsed = sectionSchema.safeParse(input.section);
  if (!parsed.success) return { matches: [], hint: 'Give a section number such as 695.3 or 903.4.1.' };
  const section = parsed.data;
  const scope: Target['scope'] = input.scope ?? (section.includes('(') ? 'subsection' : 'section');
  const jurisdiction = input.jurisdiction
    ? jurisdictionSlug(deps.adapter, input.jurisdiction)
    : undefined;
  const pool = new Map<string, CodeInfo & { names?: string[] }>();
  const add = (c: CodeInfo & { names?: string[] }) => {
    if (jurisdiction && c.jurisdiction !== jurisdiction) return;
    if (!pool.has(c.jurisdiction + '/' + c.codeId)) pool.set(c.jurisdiction + '/' + c.codeId, c);
  };
  const cached = jurisdiction
    ? (deps.catalog.codes(siteId, jurisdiction)?.codes ?? [])
    : deps.catalog.allCodes(siteId);
  cached.forEach(add);
  for (const p of deps.store.pulls().filter((p) => !p.isSample))
    add({
      jurisdiction: p.target.jurisdiction,
      codeId: p.target.codeId,
      title: p.title,
      edition: p.target.edition,
    });
  observed.forEach(add);
  const found = [...pool.values()].filter(
    (c) => nameMatches(c, input.codeName) && (!input.edition || c.edition === input.edition),
  );
  if (!found.length) {
    const knowsJurisdiction = jurisdiction && deps.catalog.codes(siteId, jurisdiction);
    return {
      matches: [],
      hint: !jurisdiction
        ? 'No jurisdiction was given and no saved code matches. Name the jurisdiction, then list its codes.'
        : knowsJurisdiction
          ? 'The codes listed for ' +
            jurisdiction +
            ' do not include that name or edition. Compare with the list of site codes.'
          : 'The codes of ' +
            jurisdiction +
            ' are not known yet. List the site codes for that jurisdiction first.',
    };
  }
  const missing: string[] = [];
  const matches = found.flatMap((code): Resolved[] => {
    const unit = wholeChapter(section, scope, code, deps, siteId);
    if (unit.missing) {
      missing.push(unit.missing);
      return [];
    }
    const target: Target = {
      jurisdiction: code.jurisdiction,
      codeId: code.codeId,
      edition: code.edition,
      section: unit.section,
      scope,
      textBasis: input.textBasis ?? 'jurisdiction_adopted',
    };
    const first = deps.adapter.resolveUrl(
      captureTarget(target),
      deps.catalog.view(siteId, code.jurisdiction, code.codeId),
    )[0];
    return [
      {
        target,
        title: code.title,
        location: first
          ? first.confidence === 'exact_pattern'
            ? 'exact'
            : first.confidence
          : 'needs_toc',
      },
    ];
  });
  if (!matches.length && missing.length) return { matches, hint: missing[0] };
  return {
    matches,
    ambiguity:
      matches.length > 1
        ? matches.length +
          ' codes match: ' +
          matches
            .slice(0, 6)
            .map((m) => m.title + ' (' + m.target.jurisdiction + ')')
            .join('; ') +
          '. Ask which one, or name the jurisdiction and edition.'
        : undefined,
  };
}

/**
 * The fast path: an exact request that code can resolve without a model. Accepts a viewer
 * address, or `CODE EDITION SECTION` with an optional jurisdiction before or after.
 */
export function parseExact(
  input: string,
  deps: ResolverDeps,
): { target: Target; sourceUrl?: string } | undefined {
  const text = input.trim();
  const url = viewerUrl.safeParse(text);
  if (url.success) {
    const id = deps.adapter.parseViewerURL(url.data);
    const edition = id?.codeId.match(/(?:19|20)\d{2}/g)?.at(-1);
    const parsed = sectionSchema.safeParse(id?.anchor.replace(/_/g, '') ?? '');
    if (!id || !edition || !parsed.success) return;
    return {
      target: {
        jurisdiction: id.jurisdiction,
        codeId: id.codeId,
        edition,
        section: parsed.data,
        scope: parsed.data.includes('(') ? 'subsection' : 'section',
        textBasis: 'jurisdiction_adopted',
      },
      sourceUrl: id.chapter ? id.chapterUrl : undefined,
    };
  }
  const m =
    /^(?<name>.+?)[\s,]+(?<edition>(?:19|20)\d{2})[\s,]+(?:§\s*|sections?\s+|sec\.?\s+)?(?<section>[a-z]{0,2}\d[\d.]*(?:\([a-z0-9]+\))*)(?:[\s,]+(?:in\s+)?(?<place>[a-z][a-z .-]+))?$/i.exec(
      text,
    );
  if (!m?.groups) return;
  const { name, edition, section, place } = m.groups as Record<string, string>;
  let codeName = name!,
    jurisdiction: string | undefined = place;
  if (!jurisdiction) {
    // "Wyoming IBC 2024 903.4": a leading jurisdiction name.
    const lead = deps.adapter
      .listJurisdictions()
      .find((j) => plain(codeName).startsWith(plain(j.name) + ' ') && !aliases[plain(codeName)]);
    const rest = lead && codeName.slice(lead.name.length).trim();
    if (
      lead &&
      rest &&
      resolveTargets({ codeName: rest, edition, jurisdiction: lead.slug, section: section! }, deps)
        .matches.length
    ) {
      jurisdiction = lead.slug;
      codeName = rest;
    }
  }
  const outcome = resolveTargets({ codeName, edition, jurisdiction, section: section! }, deps);
  const identities = new Set(outcome.matches.map((x) => x.target.jurisdiction + '/' + x.target.codeId));
  if (identities.size !== 1) return;
  return { target: outcome.matches[0]!.target };
}
