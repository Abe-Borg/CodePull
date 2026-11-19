import test from 'node:test';
import assert from 'node:assert/strict';
import {
  blockedByStatus,
  canonicalizeSection,
  parseViewerURL,
  partitionFor,
  permittedNavigation,
} from '../src/browser/policy';
import { buildCapture } from '../src/browser/build-capture';
import type { DomCapture, VisibleLine } from '../src/browser/dom';

const base = 'https://up.codes/viewer/california/example-code-2022/chapter/1/general';
const target = {
  jurisdiction: 'california',
  codeId: 'example-code-2022',
  edition: '2022',
  section: '100.1',
};
function line(text: string, heading = false): VisibleLine {
  return { kind: 'text', text, raw: text, spans: [], heading, listLevel: 0, indent: false };
}
function page(...lines: VisibleLine[]): DomCapture {
  return {
    lines,
    selection: lines.map((l) => l.raw).join('\n'),
    coverage: lines.map((l) => l.raw),
    title: 'Example Code 2022',
    followingHeading: '100.2 Next heading',
    nextText: '100.2 Next heading',
  };
}
test('rule_R9_navigation_uses_exact_host_and_rejects_purchase_signup_and_trial_paths', () => {
  for (const url of ['https://up.codes/', base, base + '#100.1']) assert.ok(permittedNavigation(url));
  for (const url of [
    'http://up.codes',
    'file:///code',
    'https://up.codes.example.net',
    'https://up.codes:9000',
    'https://user:pass@up.codes',
    'https://up.codes/checkout',
    'https://up.codes/api/start-free-trial',
    'https://up.codes/%2573ignup',
    'https://up.codes/landing?next=%2Fregister',
    'https://up.codes/billing/subscribe',
    'https://up.codes/#/pricing',
  ])
    assert.equal(permittedNavigation(url), false, url);
  assert.equal(parseViewerURL('https://up.codes/account'), null);
  assert.equal(parseViewerURL(base + '?session=private#100.1')?.sourceUrl, base + '#100.1');
});
test('rule_R10_each_account_has_one_isolated_partition', () => {
  assert.notEqual(partitionFor('account-1'), partitionFor('account-2'));
  assert.equal(partitionFor('account-1'), partitionFor('account-1'));
  assert.throws(() => partitionFor('../escape'));
});
test('rule_R11_http_stops_do_not_retry_or_reassign', () => {
  assert.equal(blockedByStatus(429)?.reason, 'rate_limited');
  assert.equal(blockedByStatus(403)?.reason, 'paywall');
  assert.equal(blockedByStatus(401)?.reason, 'session_expired');
  assert.equal(blockedByStatus(200), undefined);
});
test('rule_R13_model_proxy_requires_visible_adoption_evidence', () => {
  const data = page(line('100.1 Example', true), line('Example text.'));
  const proxy = { ...target, textBasis: 'model_via_unamended_page' };
  assert.throws(() => buildCapture(base, proxy, data), /unamended/);
  assert.throws(
    () => buildCapture(base, proxy, { ...data, adoption: 'Adopts With Amendments' }),
    /unamended/,
  );
  assert.equal(
    buildCapture(base, proxy, { ...data, adoption: 'Adopts Without Amendments' }).tree.meta
      .adoptionBannerRaw,
    'Adopts Without Amendments',
  );
});
test('rule_R2_independent_selection_parity_is_mandatory', () => {
  const data = page(line('100.1 Example', true), line('Printed words.'));
  assert.throws(
    () => buildCapture(base, target, { ...data, selection: data.selection + ' Missing.' }),
    /differ/,
  );
  assert.throws(() => buildCapture(base, { ...target, edition: '2020' }, data), /edition/);
  assert.throws(() => buildCapture(base, { ...target, jurisdiction: 'wyoming' }, data), /different/);
});
test('rule_R4_whole_selection_preserves_source_until_the_next_peer', () => {
  const data = page(
    line('100.1 Example', true),
    ...Array.from('ABCDEFGHI', (c) => line('(' + c + ') Test', true)),
    line('100.1.1 Nested section', true),
    line('Printed body.'),
  );
  const captured = buildCapture(base, target, data);
  assert.equal(captured.tree.blocks.filter((b) => b.type === 'heading').length, 11);
  assert.equal(captured.boundaryConfirmed, true);
  assert.deepEqual(captured.rawLines, data.coverage);
  assert.throws(
    () => buildCapture(base, target, page(line('100.1 First', true), line('100.2 Second', true))),
    /another numbered section/,
  );
  const partial = buildCapture(base, target, { ...data, nextText: 'more body' });
  assert.equal(partial.boundaryConfirmed, false);
  assert.equal(partial.tree.blocks.at(-1)?.type, 'gap');
});
test('rule_R3_markers_and_source_spelling_remain_verbatim', () => {
  const data = page(line('100.1 First', true), line('[OSPHD 1] Printed text.'), {
    ...line('Item.'),
    listLevel: 1,
    cssMarker: '(1)',
  });
  assert.deepEqual(buildCapture(base, target, data).rawLines, [
    '100.1 First',
    '[OSPHD 1] Printed text.',
    '(1) Item.',
  ]);
  assert.equal(canonicalizeSection('§ 695.4_(b)(2)(a)'), '695.4(B)(2)(a)');
});
test('article_and_chapter_scopes_require_the_printed_heading', () => {
  for (const [kind, value] of [
    ['article', 'Article'],
    ['chapter', 'Chapter'],
  ] as const) {
    const request = { ...target, section: '100', scope: { kind } };
    const data = page(line(value + ' 100 Examples', true), line('100.1 First', true), line('Body.'));
    assert.equal(buildCapture(base, request, data).tree.blocks[0]?.type, 'heading');
    assert.throws(
      () => buildCapture(base, request, page(line('100 Examples', true), line('Text.'))),
      /printed/,
    );
  }
});
