/**
 * Asking GitHub whether a newer CodePull has been released. It runs only when the user chooses
 * Check for updates; nothing here starts by itself, and nothing is downloaded or installed.
 *
 * Nothing in GitHub's answer becomes an address. The page CodePull opens is built here from a
 * version number that matched a strict pattern, under this repository's own releases page.
 */
import { z } from 'zod';
import type { UpdateCheck } from '../shared/bridge';

export const RELEASES_REPOSITORY = 'Abe-Borg/CodePull';
export const LATEST_RELEASE_API = `https://api.github.com/repos/${RELEASES_REPOSITORY}/releases/latest`;
export const RELEASES_PAGE = `https://github.com/${RELEASES_REPOSITORY}/releases`;
/** How long to wait for GitHub. */
export const CHECK_TIMEOUT_MS = 15_000;
/** The longest release note shown in the app. The release page has the rest. */
export const NOTES_MAX = 4000;

/** What the check needs from `fetch`. The app passes Electron's `net.fetch`; tests pass a recording. */
export type ReleaseFetch = (
  url: string,
  init: { headers: Record<string, string>; signal: AbortSignal; credentials: 'omit' },
) => Promise<{
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
}>;

export interface Version {
  major: number;
  minor: number;
  patch: number;
  /** Pre-release identifiers, e.g. ['beta', '2'] for 1.0.0-beta.2. Empty for a release. */
  pre: string[];
}
const versionPattern =
  /^v?(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})(?:-([0-9A-Za-z-]{1,20}(?:\.[0-9A-Za-z-]{1,20}){0,4}))?$/;

/** A version number such as `0.3.0` or `v1.2.0-beta.1`, or nothing when it is not one. */
export function parseVersion(value: string): Version | undefined {
  const m = versionPattern.exec(value.trim());
  if (!m) return undefined;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4]?.split('.') ?? [] };
}
export const formatVersion = (v: Version) =>
  `${v.major}.${v.minor}.${v.patch}` + (v.pre.length ? '-' + v.pre.join('.') : '');

/** Negative when `a` comes before `b`, positive after, zero when equal, in semantic-version order. */
export function compareVersions(a: Version, b: Version): number {
  for (const key of ['major', 'minor', 'patch'] as const) if (a[key] !== b[key]) return a[key] - b[key];
  // A release comes after any of its pre-releases.
  if (!a.pre.length || !b.pre.length) return b.pre.length - a.pre.length;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i],
      y = b.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const xn = /^\d+$/.test(x),
      yn = /^\d+$/.test(y);
    if (xn && yn) return Number(x) - Number(y);
    if (xn !== yn) return xn ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

/**
 * The page the download button opens: one release's page when `version` is a version number,
 * otherwise the latest release. Always under this repository's releases page.
 */
export function releasePage(version?: string): string {
  const parsed = version === undefined ? undefined : parseVersion(version);
  return parsed ? `${RELEASES_PAGE}/tag/v${formatVersion(parsed)}` : `${RELEASES_PAGE}/latest`;
}

/** The Windows installer the release workflow attaches, by its exact name. */
export const installerName = (version: string) => `CodePull-Setup-${version}-x64.exe`;

const releaseSchema = z.object({
  tag_name: z.string(),
  name: z.string().nullish(),
  body: z.string().nullish(),
  published_at: z.string().nullish(),
  draft: z.boolean().optional(),
  prerelease: z.boolean().optional(),
  assets: z.array(z.object({ name: z.string() })).default([]),
});

/**
 * Release notes as plain text, shortened to what the panel shows. Markdown marks are removed and a
 * link keeps only its words: the screens show text, never markup or addresses from GitHub.
 */
export function plainNotes(body: string): string {
  const text = body
    .replace(/\r\n?/g, '\n')
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
    .replace(/<\/?[a-z][^>\n]*>/gi, '')
    .replace(/(\*\*|__)(?=\S)([^\n]*?\S)\1/g, '$2')
    .replace(/`([^`\n]*)`/g, '$1')
    .replace(/^#{1,6}[ \t]+/gm, '')
    .replace(/^([ \t]*)[-*+][ \t]+/gm, '$1• ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (text.length <= NOTES_MAX) return text;
  const cut = text.slice(0, NOTES_MAX);
  const line = cut.lastIndexOf('\n');
  return (line > NOTES_MAX / 2 ? cut.slice(0, line) : cut).trimEnd() + '\n…';
}

/**
 * Ask GitHub for the latest release and compare it with `current`. Never throws: a check that
 * cannot finish comes back as `failed` with a sentence that says why.
 */
export async function checkLatestRelease(
  current: string,
  fetcher: ReleaseFetch,
  now: () => number = Date.now,
): Promise<UpdateCheck> {
  const checkedAt = new Date(now()).toISOString();
  const failed = (error: string): UpdateCheck => ({ status: 'failed', checkedAt, current, error });
  let response: Awaited<ReturnType<ReleaseFetch>>;
  try {
    response = await fetcher(LATEST_RELEASE_API, {
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'CodePull/' + current,
      },
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
      credentials: 'omit',
    });
  } catch (e) {
    const name = e instanceof Error ? e.name : '';
    return failed(
      name === 'TimeoutError' || name === 'AbortError'
        ? `GitHub did not answer within ${CHECK_TIMEOUT_MS / 1000} seconds. Try again later.`
        : 'CodePull could not reach GitHub. Check the internet connection, or ask whether a firewall or proxy blocks api.github.com, and try again.',
    );
  }
  if (response.status === 404) return failed('No CodePull release has been published yet.');
  const remaining = response.headers.get('x-ratelimit-remaining');
  if (response.status === 429 || (response.status === 403 && remaining === '0')) {
    const reset = Number(response.headers.get('x-ratelimit-reset'));
    const minutes =
      Number.isFinite(reset) && reset > 0 ? Math.ceil((reset * 1000 - now()) / 60_000) : 60;
    const wait = Math.min(60, Math.max(1, minutes));
    return failed(
      `GitHub limits how often one network may check. Try again in ${wait} minute${wait === 1 ? '' : 's'}.`,
    );
  }
  if (!response.ok)
    return failed(`GitHub answered the check with an error (${response.status}). Try again later.`);
  let release: z.infer<typeof releaseSchema>;
  try {
    release = releaseSchema.parse(await response.json());
  } catch {
    return failed('GitHub’s answer could not be read. Try again later.');
  }
  const latest = parseVersion(release.tag_name);
  if (!latest || release.draft || release.prerelease)
    return failed('The latest release on GitHub has no version number CodePull can read.');
  const version = formatVersion(latest);
  const mine = parseVersion(current);
  // A copy whose own version cannot be read is offered the release.
  const order = mine ? compareVersions(latest, mine) : 1;
  const published = release.published_at ?? undefined;
  const installer = installerName(version);
  return {
    status: order > 0 ? 'available' : order === 0 ? 'current' : 'ahead',
    checkedAt,
    current,
    latest: {
      version,
      name: (release.name?.trim() || 'CodePull ' + version).slice(0, 120),
      publishedAt: published && Number.isFinite(Date.parse(published)) ? published : undefined,
      notes: plainNotes(release.body ?? ''),
      installer: release.assets.some((a) => a.name === installer) ? installer : undefined,
    },
  };
}
