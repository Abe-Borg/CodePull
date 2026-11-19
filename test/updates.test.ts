import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  checkLatestRelease,
  compareVersions,
  installerName,
  LATEST_RELEASE_API,
  NOTES_MAX,
  parseVersion,
  plainNotes,
  RELEASES_PAGE,
  RELEASES_REPOSITORY,
  releasePage,
  type ReleaseFetch,
} from '../src/main/updates';

const root = path.resolve(import.meta.dirname, '..');
const NOW = Date.parse('2026-11-20T15:00:00.000Z');

/** A recorded GitHub: each call gets the next answer, and every request is kept. */
function recorded(
  ...answers: (
    Error | { status: number; body?: unknown; headers?: Record<string, string>; badJson?: boolean }
  )[]
) {
  const requests: { url: string; init: Parameters<ReleaseFetch>[1] }[] = [];
  const fetcher: ReleaseFetch = async (url, init) => {
    requests.push({ url, init });
    const answer = answers.shift();
    if (!answer) throw Error('The recording has no answer.');
    if (answer instanceof Error) throw answer;
    return {
      ok: answer.status >= 200 && answer.status < 300,
      status: answer.status,
      headers: { get: (name: string) => answer.headers?.[name.toLowerCase()] ?? null },
      json: async () => {
        if (answer.badJson) throw SyntaxError('Unexpected token < in JSON');
        return answer.body;
      },
    };
  };
  return { fetcher, requests };
}
/** A release shaped like GitHub's, with the notes the release workflow writes. */
const release = (tag: string, extra: Record<string, unknown> = {}) => ({
  tag_name: tag,
  name: 'CodePull ' + tag.replace(/^v/, ''),
  draft: false,
  prerelease: false,
  published_at: '2026-11-20T12:00:00Z',
  html_url: 'https://evil.example/not-this-page',
  body:
    'CodePull adds things.\n\n- **Bold** item with `code`.\n- Second item.\n\n### Windows x64\n\n' +
    'Download the unsigned `' +
    installerName(tag.replace(/^v/, '')) +
    '` installer.\n\n[User guide](https://github.com/Abe-Borg/CodePull/blob/main/docs/user-guide.md) · ' +
    '[Full change list](https://github.com/Abe-Borg/CodePull/compare/v0.2.0...v0.3.0)\n',
  assets: [{ name: installerName(tag.replace(/^v/, '')) }, { name: 'SHA256SUMS.txt' }],
  ...extra,
});

test('versions are read and ordered the way semantic versioning orders them', () => {
  assert.deepEqual(parseVersion('v0.3.0'), { major: 0, minor: 3, patch: 0, pre: [] });
  assert.deepEqual(parseVersion('1.2.3-beta.2'), { major: 1, minor: 2, patch: 3, pre: ['beta', '2'] });
  for (const bad of [
    '',
    '1.2',
    '1.2.3.4',
    '01.2.3',
    'v1.2.3/..',
    '1.2.3?x',
    'latest',
    '1.2.3-',
    '1.2.3-a/b',
  ])
    assert.equal(parseVersion(bad), undefined, bad);
  const ordered = [
    '0.3.0',
    '0.3.1',
    '0.4.0',
    '0.10.0',
    '1.0.0-alpha',
    '1.0.0-alpha.1',
    '1.0.0-alpha.beta',
    '1.0.0-beta',
    '1.0.0-beta.2',
    '1.0.0-beta.11',
    '1.0.0-rc.1',
    '1.0.0',
    '2.0.0',
  ].map((v) => parseVersion(v)!);
  for (let i = 0; i < ordered.length; i++)
    for (let j = 0; j < ordered.length; j++)
      assert.equal(
        Math.sign(compareVersions(ordered[i]!, ordered[j]!)),
        Math.sign(i - j),
        `${i} vs ${j}`,
      );
});

test('the check asks this repository on GitHub, and nothing else', () => {
  const repository = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).repository.url;
  assert.equal(repository, `https://github.com/${RELEASES_REPOSITORY}.git`);
  assert.equal(
    LATEST_RELEASE_API,
    `https://api.github.com/repos/${RELEASES_REPOSITORY}/releases/latest`,
  );
  assert.equal(RELEASES_PAGE, `https://github.com/${RELEASES_REPOSITORY}/releases`);
});

test('the page the download button opens is built from a version number and nothing else', () => {
  assert.equal(releasePage('0.4.0'), 'https://github.com/Abe-Borg/CodePull/releases/tag/v0.4.0');
  assert.equal(
    releasePage('v1.0.0-rc.1'),
    'https://github.com/Abe-Borg/CodePull/releases/tag/v1.0.0-rc.1',
  );
  const page =
    /^https:\/\/github\.com\/Abe-Borg\/CodePull\/releases\/(?:latest|tag\/v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;
  for (const hostile of [
    undefined,
    '',
    '../../../evil',
    '1.0.0/../../../../evil',
    'https://evil.example/',
    '1.0.0?download=evil.exe',
    '1.0.0#x',
    '1.0.0-a/b',
    'javascript:alert(1)',
    'file:///C:/Windows/System32/calc.exe',
    '1.0.0\n2.0.0',
  ]) {
    const url = releasePage(hostile);
    assert.match(url, page, String(hostile));
    assert.ok(hostile === undefined || !parseVersion(hostile) ? url.endsWith('/latest') : true);
  }
});

test('a newer release is offered with its installer, and the request carries no credentials', async () => {
  const { fetcher, requests } = recorded({ status: 200, body: release('v0.4.0') });
  const check = await checkLatestRelease('0.3.0', fetcher, () => NOW);
  assert.equal(check.status, 'available');
  assert.equal(check.current, '0.3.0');
  assert.equal(check.checkedAt, '2026-11-20T15:00:00.000Z');
  assert.equal(check.latest?.version, '0.4.0');
  assert.equal(check.latest?.name, 'CodePull 0.4.0');
  assert.equal(check.latest?.publishedAt, '2026-11-20T12:00:00Z');
  assert.equal(check.latest?.installer, 'CodePull-Setup-0.4.0-x64.exe');
  assert.equal(check.error, undefined);
  // One request, to the fixed address, with no cookies and nothing about the user's work.
  assert.equal(requests.length, 1);
  assert.equal(requests[0]!.url, LATEST_RELEASE_API);
  assert.equal(requests[0]!.init.credentials, 'omit');
  assert.ok(requests[0]!.init.signal instanceof AbortSignal);
  assert.deepEqual(requests[0]!.init.headers, {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'CodePull/0.3.0',
  });
  // The address GitHub gives for the release is not used; nothing from the answer becomes one.
  assert.ok(!JSON.stringify(check).includes('evil.example'));
});

test('release notes reach the screen as plain text, without markup or addresses', async () => {
  const { fetcher } = recorded({ status: 200, body: release('v0.4.0') });
  const notes = (await checkLatestRelease('0.3.0', fetcher, () => NOW)).latest!.notes;
  assert.equal(
    notes,
    'CodePull adds things.\n\n• Bold item with code.\n• Second item.\n\nWindows x64\n\n' +
      'Download the unsigned CodePull-Setup-0.4.0-x64.exe installer.\n\nUser guide · Full change list',
  );
  assert.equal(plainNotes('<img src=x onerror=alert(1)>Fine ![logo](https://x/y.png)'), 'Fine logo');
  // Long notes are cut at a line and marked.
  const long = Array.from({ length: 400 }, (_, i) => `- Line ${i} of a long change list.`).join('\n');
  const cut = (
    await checkLatestRelease(
      '0.3.0',
      recorded({ status: 200, body: release('v0.4.0', { body: long }) }).fetcher,
      () => NOW,
    )
  ).latest!.notes;
  assert.ok(cut.length <= NOTES_MAX + 2, String(cut.length));
  assert.ok(cut.endsWith('\n…'));
  assert.ok(
    cut
      .split('\n')
      .slice(0, -1)
      .every((line) => /^• Line \d+ of a long change list\.$/.test(line)),
  );
});

test('the same version, a newer copy, and a release without an installer', async () => {
  const same = await checkLatestRelease(
    '0.3.0',
    recorded({ status: 200, body: release('v0.3.0') }).fetcher,
  );
  assert.equal(same.status, 'current');
  const ahead = await checkLatestRelease(
    '0.4.0-dev.1',
    recorded({ status: 200, body: release('v0.3.0') }).fetcher,
  );
  assert.equal(ahead.status, 'ahead');
  assert.equal(ahead.latest?.version, '0.3.0');
  const bare = await checkLatestRelease(
    '0.3.0',
    recorded({ status: 200, body: release('v0.4.0', { assets: [], name: null, body: null }) }).fetcher,
  );
  assert.equal(bare.status, 'available');
  assert.equal(bare.latest?.installer, undefined);
  assert.equal(bare.latest?.name, 'CodePull 0.4.0');
  assert.equal(bare.latest?.notes, '');
  // A copy whose own version cannot be read is offered the release rather than told it is current.
  const unknown = await checkLatestRelease(
    'dev',
    recorded({ status: 200, body: release('v0.3.0') }).fetcher,
  );
  assert.equal(unknown.status, 'available');
});

test('a check that cannot finish says why, and never throws', async () => {
  const cases: [Parameters<typeof recorded>[0], RegExp][] = [
    [new TypeError('net::ERR_INTERNET_DISCONNECTED'), /could not reach GitHub.*api\.github\.com/],
    [
      Object.assign(new Error('The operation timed out.'), { name: 'TimeoutError' }),
      /did not answer within 15 seconds/,
    ],
    [{ status: 404 }, /No CodePull release has been published yet/],
    [
      {
        status: 403,
        headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(NOW / 1000 + 25 * 60) },
      },
      /Try again in 25 minutes\./,
    ],
    [{ status: 429 }, /Try again in 60 minutes\./],
    [{ status: 403, headers: { 'x-ratelimit-remaining': '12' } }, /an error \(403\)/],
    [{ status: 502 }, /an error \(502\)/],
    [{ status: 200, badJson: true }, /could not be read/],
    [{ status: 200, body: { message: 'Moved' } }, /could not be read/],
    [{ status: 200, body: release('nightly-2026-11-20') }, /no version number CodePull can read/],
    [
      { status: 200, body: release('v0.4.0', { prerelease: true }) },
      /no version number CodePull can read/,
    ],
  ];
  for (const [answer, expected] of cases) {
    const check = await checkLatestRelease('0.3.0', recorded(answer).fetcher, () => NOW);
    assert.equal(check.status, 'failed', String(expected));
    assert.match(check.error ?? '', expected);
    assert.equal(check.latest, undefined);
    assert.equal(check.current, '0.3.0');
  }
});
