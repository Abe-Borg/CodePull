import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { blockedByStatus, partitionFor } from '../src/browser/policy';
import { Pacing, scrollBudget, type Clock } from '../src/browser/pacing';
import { buildCapture, headerLine } from '../src/extract/build-tree';
import type { DomCapture, VisibleLine } from '../src/extract/page';
import { Store } from '../src/db/store';
import { jurisdictionSlug, parseExact, resolveTargets } from '../src/main/resolver';
import { defaultSettings, section } from '../src/shared/validation';
import { canonicalSection } from '../src/shared/section';
import { Catalog, namedChapter } from '../src/sites/catalog';
import { savedAs } from '../src/pull/pull-service';
import type { Target } from '../src/shared/bridge';
import { upcodes } from '../src/sites/upcodes/adapter';
import { TextDiffers } from '../src/sites/adapter';
import {
  anchorFor,
  codesIndexUrl,
  conventionChapter,
  parseViewerURL,
  permittedAutomated,
  permittedNavigation,
  resolveUrl,
  splitSection,
} from '../src/sites/upcodes/urls';

const base = 'https://up.codes/viewer/california/example-code-2022/chapter/1/general';
const target = {
  jurisdiction: 'california',
  codeId: 'example-code-2022',
  edition: '2022',
  section: '100.1',
};
const source = parseViewerURL(base + '#100.1');
const capture = (t: Parameters<typeof buildCapture>[1], data: DomCapture, url = base) =>
  buildCapture(parseViewerURL(url), t, data, 'test@1');
function line(text: string, heading = false, extra: Partial<VisibleLine> = {}): VisibleLine {
  return { kind: 'text', text, raw: text, spans: [], heading, listLevel: 0, indent: false, ...extra };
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
/** What the automated reader returns for a unit it located by its heading. */
function located(...lines: VisibleLine[]): DomCapture {
  return {
    ...page(...lines),
    mode: 'located',
    boundary: { confirmed: true, next: '100.2' },
    signals: [],
  };
}

test('rule_R9_forbidden_url_blocked: exact hosts only, never purchase, sign-up or trial routes', () => {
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
  assert.ok(upcodes.forbiddenUrlPatterns.every((p) => p.test('/checkout')));
  assert.equal(parseViewerURL('https://up.codes/account'), null);
  assert.equal(parseViewerURL(base + '?session=private#100.1')?.sourceUrl, base + '#100.1');
  assert.equal(parseViewerURL(base + '#100.1')?.chapterUrl, base);
  // A sign-in provider is reachable only while the user is signing in by hand.
  const provider =
    'https://accounts.google.com/o/oauth2/auth?redirect_uri=https%3A%2F%2Fup.codes%2Fregister';
  assert.equal(permittedNavigation(provider), false);
  assert.equal(permittedNavigation(provider, true), true);
  assert.equal(permittedNavigation('https://accounts.google.com/signup', true), false);
  assert.equal(permittedNavigation('https://evil.example/login', true), false);
});
test('rule_R10_each_account_has_one_isolated_partition', () => {
  assert.notEqual(partitionFor('account-1'), partitionFor('account-2'));
  assert.equal(partitionFor('account-1'), partitionFor('account-1'));
  assert.throws(() => partitionFor('../escape'));
});
test('rule_R11_blocked_not_retried: HTTP stop states are blocks, never backoff', () => {
  assert.equal(blockedByStatus(429)?.reason, 'rate_limited');
  assert.equal(blockedByStatus(403)?.reason, 'paywall');
  assert.equal(blockedByStatus(401)?.reason, 'session_expired');
  assert.equal(blockedByStatus(404)?.reason, 'not_found');
  assert.equal(blockedByStatus(200), undefined);
});
test('rule_R13_model_text_requires_banner read from the page; the page is pulled either way', () => {
  const data = located(line('100.1 Example', true), line('Example text.'));
  const proxy = { ...target, textBasis: 'model_via_unamended_page' as const };
  const asked: Target = { ...target, scope: 'section', textBasis: 'model_via_unamended_page' };
  // Only a page whose own banner says so is saved as model text.
  const unamended = capture(proxy, { ...data, adoption: 'Adopts Without Amendments' });
  assert.equal(unamended.tree.meta.adoptionBannerRaw, 'Adopts Without Amendments');
  assert.deepEqual(savedAs(asked, unamended), { target: asked, note: undefined });
  // Any other page is still read and saved, as the jurisdiction's adopted text, and says why.
  for (const [adoption, why] of [
    ['Adopts With Amendments', /banner says the code is adopted with amendments/],
    [undefined, /no banner saying the code is adopted without amendments/],
  ] as const) {
    const saved = savedAs(asked, capture(proxy, { ...data, adoption }));
    assert.deepEqual(saved.target, { ...asked, textBasis: 'jurisdiction_adopted' });
    assert.match(saved.note ?? '', why);
    assert.match(saved.note ?? '', /saved as the jurisdiction’s adopted text, not as model text/);
  }
  // Adopted text that was asked for is saved as asked.
  const adopted: Target = { ...asked, textBasis: 'jurisdiction_adopted' };
  assert.deepEqual(savedAs(adopted, capture(target, data)).target, adopted);
});
test('rule_R2_gap_not_filled: the reader and Chromium must agree on every character', () => {
  const data = page(line('100.1 Example', true), line('Printed words.'));
  assert.throws(() => capture(target, { ...data, selection: data.selection + ' Missing.' }), /differ/);
  assert.throws(
    () => capture(target, { ...located(...(data.lines as VisibleLine[])), selection: 'x' }),
    /page text and the captured text differ/,
  );
  // Line breaks and CSS capitalisation are Chromium's choice and cannot hide a word.
  assert.ok(capture(target, { ...data, selection: '100.1  EXAMPLE\nPrinted\twords.' }));
  assert.throws(() => capture({ ...target, edition: '2020' }, data), /edition/);
  assert.throws(() => capture({ ...target, jurisdiction: 'wyoming' }, data), /different/);
  assert.throws(() => buildCapture(null, target, data, 'test@1'), /different/);
});
test('rule_R2_gap_not_filled: a difference says where, never what', () => {
  // The reader read a table cell's word that Chromium's account does not hold.
  const data: DomCapture = {
    ...located(line('100.1 Example', true), line('Printed words.')),
    coverage: ['100.1 Example', 'Printed words.', 'Cell Secret 12'],
    coverageKinds: ['text', 'text', 'table'],
    selection: '100.1 Example\nPrinted words.\nCell 12',
  };
  let error: unknown;
  assert.throws(() => {
    try {
      capture(target, data);
    } catch (e) {
      error = e;
      throw e;
    }
  }, /page text and the captured text differ/);
  assert.ok(error instanceof TextDiffers);
  assert.equal(error.reason, 'layout_changed');
  assert.deepEqual(error.where, {
    part: 3,
    parts: 3,
    kind: 'table',
    at: 'Printed words.'.replace(/ /g, '').length + '100.1Example'.length + 'Cell'.length,
    page: 'digit',
    reader: 'letter',
    pageCharacters: '100.1examplePrintedwords.cell12'.length,
    readerCharacters: '100.1examplePrintedwords.cellsecret12'.length,
  });
  assert.match(error.message, /part 3 of 3 \(a table\)/);
  // No word of the text is repeated.
  assert.doesNotMatch(JSON.stringify(error.where) + error.message, /Secret|Printed|Cell/i);
});
test('rule_R4_whole_section_default: every subsection through to the next peer', () => {
  const data = page(
    line('100.1 Example', true),
    ...Array.from('ABCDEFGHI', (c) => line('(' + c + ') Test', true)),
    line('100.1.1 Nested section', true),
    line('Printed body.'),
  );
  const captured = capture(target, data);
  assert.equal(captured.tree.blocks.filter((b) => b.type === 'heading').length, 11);
  assert.equal(captured.boundaryConfirmed, true);
  assert.deepEqual(captured.rawLines, data.coverage);
  assert.deepEqual(captured.tree.meta.heuristicsUsed, ['user_selected_section_boundary']);
  assert.throws(
    () => capture(target, page(line('100.1 First', true), line('100.2 Second', true))),
    /another numbered section/,
  );
  const partial = capture(target, { ...data, nextText: 'more body' });
  assert.equal(partial.boundaryConfirmed, false);
  assert.equal(partial.tree.blocks.at(-1)?.type, 'gap');
  // The automated reader reports the boundary it found, and a clean pull carries no review hint.
  const auto = capture(target, located(...(data.lines as VisibleLine[])));
  assert.equal(auto.boundaryConfirmed, true);
  assert.deepEqual(auto.tree.meta.heuristicsUsed, []);
  const open = capture(target, {
    ...located(...(data.lines as VisibleLine[])),
    boundary: { confirmed: false },
  });
  assert.equal(open.tree.blocks.at(-1)?.type, 'gap');
});
test('rule_R3_misspelling_preserved: markers and source spelling stay as printed', () => {
  const data = page(line('100.1 First', true), line('[OSPHD 1] Printed text.'), {
    ...line('Item.'),
    listLevel: 1,
    cssMarker: '(1)',
  });
  assert.deepEqual(capture(target, data).rawLines, [
    '100.1 First',
    '[OSPHD 1] Printed text.',
    '(1) Item.',
  ]);
  assert.equal(canonicalSection('§ 695.4_(b)(2)(a)'), '695.4(B)(2)(a)');
  const starred = capture(
    { ...target, section: '9.3.2' },
    located(line('9.3.2* Reliability.', true), line('Body.')),
  );
  assert.equal(starred.tree.blocks[0]?.type === 'heading' && starred.tree.blocks[0].marker, '9.3.2*');
});
test('article and chapter scopes begin at the printed heading', () => {
  for (const [kind, value] of [
    ['article', 'Article'],
    ['chapter', 'Chapter'],
  ] as const) {
    const request = { ...target, section: '100', scope: { kind } };
    const data = page(line(value + ' 100 Examples', true), line('100.1 First', true), line('Body.'));
    assert.equal(capture(request, data).tree.blocks[0]?.type, 'heading');
    assert.throws(() => capture(request, page(line('100 Examples', true), line('Text.'))), /printed/);
  }
});
test('headings run into their paragraphs are split at the end of the bold run', () => {
  const run = (text: string, bold: number) => line(text, false, { boldPrefix: bold });
  const data = located(
    run('[F] 100.1 General. Systems shall comply with this section.', 18),
    line('1. First condition.'),
    line('2. Second condition.'),
    run('100.1.1 Monitoring. Signals shall be distinct.', 19),
    run('Exception: Rooms under the limit.', 10),
  );
  const { tree, rawLines } = capture(target, data);
  assert.deepEqual(
    tree.blocks.map((b) => [b.type, b.depth, 'marker' in b ? b.marker : '', 'text' in b ? b.text : '']),
    [
      ['heading', 0, '100.1', 'General.'],
      ['paragraph', 0, '', 'Systems shall comply with this section.'],
      ['list_item', 0, '1.', 'First condition.'],
      ['list_item', 0, '2.', 'Second condition.'],
      ['heading', 1, '100.1.1', 'Monitoring.'],
      ['paragraph', 1, '', 'Signals shall be distinct.'],
      ['note', 1, '', 'Exception: Rooms under the limit.'],
    ],
  );
  assert.deepEqual(tree.blocks[0]?.type === 'heading' && tree.blocks[0].prefixTags, ['[F]']);
  assert.equal(rawLines.length, 7);
});
test('titled paragraphs come only from italics on the page', () => {
  const italic = (text: string, start: number, end: number) =>
    line(text, false, { spans: [{ start, end, marks: ['i'] }], indent: true });
  const data = located(
    line('100.1 Means', true),
    italic('(a) General. A single means is permitted.', 4, 12),
    italic('(b) Feeder Sources. A second means is permitted.', 4, 18),
    line('(c) Plain. No italics, so no title.'),
    italic('(d) [SFM] An amended paragraph printed entirely in italics.', 0, 59),
  );
  const { tree } = capture(target, data);
  const paragraphs = tree.blocks.filter((b) => b.type === 'paragraph');
  assert.deepEqual(
    paragraphs.map((b) => [b.variant, b.marker, b.title, b.titleTerminator]),
    [
      ['titled', '(a)', 'General', '.'],
      ['titled', '(b)', 'Feeder Sources', '.'],
      ['body', undefined, undefined, undefined],
      ['continuation', undefined, undefined, undefined],
    ],
  );
  assert.equal(paragraphs[0]?.text, 'A single means is permitted.');
});
test('heading depth follows the printed nesting, from a section or from a subsection', () => {
  const headings = (data: DomCapture, t = target) =>
    capture(t, data)
      .tree.blocks.filter((b) => b.type === 'heading')
      .map((b) => [b.marker, b.depth]);
  assert.deepEqual(
    headings(
      located(
        line('100.1 Section', true),
        line('(A) First', true),
        line('(1) One', true),
        line('(2) Two', true),
        line('(B) Second', true),
        line('(1) One again', true),
      ),
    ),
    [
      ['100.1', 0],
      ['(A)', 1],
      ['(1)', 2],
      ['(2)', 2],
      ['(B)', 1],
      ['(1)', 2],
    ],
  );
  const sub = { ...target, section: '100.1(B)', scope: { kind: 'subsection' as const, marker: '(B)' } };
  assert.deepEqual(
    headings(located(line('(B) Second', true), line('(1) One', true), line('(2) Two', true)), sub),
    [
      ['(B)', 0],
      ['(1)', 1],
      ['(2)', 1],
    ],
  );
});
test('a deeper request with no heading of its own is narrowed and says so', () => {
  const nested = {
    ...target,
    section: '100.1(B)(2)',
    scope: { kind: 'subsection' as const, marker: '(B)(2)' },
  };
  const ok = capture(nested, {
    ...located(line('(2) Two', true), line('Body.')),
    narrowedPath: ['(B)', '(2)'],
  });
  assert.equal(ok.tree.meta.targetCanonical, '100.1(B)(2)');
  assert.equal(ok.note, undefined);
  const deeper = {
    ...target,
    section: '100.1(B)(2)(a)',
    scope: { kind: 'subsection' as const, marker: '(B)(2)(a)' },
  };
  const narrowed = capture(deeper, {
    ...located(line('(2) Two', true), line('(a) Lettered text.')),
    narrowedPath: ['(B)', '(2)'],
  });
  assert.equal(narrowed.narrowedSection, '100.1(B)(2)');
  assert.equal(narrowed.tree.meta.targetCanonical, '100.1(B)(2)');
  assert.match(narrowed.note ?? '', /no separate heading/);
});
test('adopting-agency tables are kept apart from the code text', () => {
  const data: DomCapture = {
    ...located(line('100.1 Section', true), line('Body.')),
    lines: [
      line('100.1 Section', true),
      {
        kind: 'table',
        caption: 'Adopting Agency',
        header: [[{ text: 'Adopting Agency' }, { text: 'BSC' }, { text: 'SFM' }, { text: 'HCD' }]],
        rows: [[{ text: 'Adopt entire article' }, { text: 'X' }, { text: '' }, { text: 'X' }]],
        raw: ['Adopting Agency', 'Adopting Agency BSC SFM HCD', 'Adopt entire article X X'],
      },
      line('Body.'),
    ],
  };
  data.coverage = [
    '100.1 Section',
    'Adopting Agency',
    'Adopting Agency BSC SFM HCD',
    'Adopt entire article X X',
    'Body.',
  ];
  data.selection = data.coverage.join('\n');
  const built = capture(target, data);
  const table = built.tree.blocks.find((b) => b.type === 'table');
  assert.equal(table?.type === 'table' && table.provenance2, 'adoption_table');
  assert.ok(built.adoptionTable);
});
test('the header line names the chapter by number when an article is printed', () => {
  assert.equal(
    headerLine(
      'California Electrical Code 2022',
      'Chapter 6 Special Equipment',
      'Article 695 Fire Pumps',
    ),
    'California Electrical Code 2022 · Chapter 6 · Article 695 Fire Pumps',
  );
  assert.equal(
    headerLine('Example Code 2022', 'Chapter 1 General', undefined),
    'Example Code 2022 · Chapter 1 General',
  );
  assert.equal(
    headerLine('Example Code 2024', undefined, undefined, '9'),
    'Example Code 2024 · Chapter 9',
  );
  assert.equal(headerLine('Example Code 2024', undefined, undefined), 'Example Code 2024');
});

test('chapter addresses come from what the site has shown, then from numbering as a checked guess', () => {
  const chapters = [
    { n: '1', slug: 'general', title: 'Chapter 1' },
    { n: '6', slug: 'special-equipment', title: 'Chapter 6' },
    { n: '9', slug: 'fire-protection', title: 'Chapter 9' },
  ];
  const t = (section: string, kind: 'section' | 'article' | 'chapter' | 'subsection' = 'section') => ({
    ...target,
    section,
    scope: kind === 'subsection' ? { kind, marker: section.slice(section.indexOf('(')) } : { kind },
  });
  assert.deepEqual(resolveUrl(t('695.3'), { chapters: [], outlines: [] }), []);
  const guess = resolveUrl(t('695.3'), { chapters, outlines: [] });
  assert.equal(guess[0]?.confidence, 'guess');
  assert.equal(
    guess[0]?.url,
    'https://up.codes/viewer/california/example-code-2022/chapter/6/special-equipment#695.3',
  );
  assert.equal(
    resolveUrl(t('695.4(B)', 'subsection'), { chapters, outlines: [] })[0]?.url.split('#')[1],
    '695.4_(B)',
  );
  // A section seen on a loaded chapter outranks the convention.
  const learned = resolveUrl(t('903.4'), {
    chapters,
    outlines: [
      { chapter: chapters[0]!, sections: [{ marker: '903.4', title: 'Supervision', kind: 'section' }] },
    ],
  });
  assert.deepEqual(
    learned.map((r) => [r.confidence, r.chapterUrl.split('/chapter/')[1]]),
    [
      ['catalog', '1/general'],
      ['guess', '9/fire-protection'],
    ],
  );
  assert.equal(
    resolveUrl(t('695', 'article'), {
      chapters: [],
      outlines: [
        {
          chapter: chapters[1]!,
          sections: [{ marker: 'Article 695', title: 'Fire Pumps', kind: 'keyword' }],
        },
      ],
    })[0]?.confidence,
    'catalog',
  );
  assert.deepEqual(
    ['695.3', '903.4.1', '1207.11.3', '110.26', 'R301.2', '9.3.2', '90.1'].map((s) =>
      conventionChapter(t(s)),
    ),
    ['6', '9', '12', '1', '3', '9', '90'],
  );
  // A guess that names no real chapter yields no candidate at all.
  assert.deepEqual(resolveUrl(t('90.1'), { chapters, outlines: [] }), []);
  assert.deepEqual(splitSection('695.4(B)(2)(a)'), { base: '695.4', path: ['(B)', '(2)', '(a)'] });
  assert.equal(anchorFor(t('695', 'article')), '');
});
test('a whole chapter is found by its address, its printed designation, or a section in it', () => {
  const chapters = [
    { n: '1', slug: 'sample-administration', title: 'Chapter 1 Sample Administration' },
    { n: '8', slug: 'sample-wiring', title: 'Chapter 8 Sample Wiring' },
    { n: '8b', slug: 'sample-wiring-continued', title: 'Chapter 8 Sample Wiring' },
    { n: '12', slug: 'sample-interiors', title: 'Chapter 12 Sample Interiors' },
    { n: 'appendix-a', slug: 'sample-appendix', title: 'Appendix A Sample Appendix' },
  ];
  const known = { chapters, outlines: [] };
  const named = (section: string, view: Parameters<typeof namedChapter>[1] = known) => {
    const found = namedChapter(section, view);
    return found && [found.chapter.n, found.designation, found.bySection];
  };
  assert.deepEqual(named('1'), ['1', '1', false]);
  assert.deepEqual(
    named('A'),
    ['appendix-a', 'A', false],
    'an appendix by the letter its heading prints',
  );
  assert.deepEqual(named('8B'), ['8b', '8B', false], 'a continuation page by its own address');
  assert.deepEqual(named('8'), ['8', '8', false], 'never the continuation that prints the same number');
  // Named by a section in it, as a plan may name Chapter 1 "101".
  assert.deepEqual(named('101'), ['1', '1', true]);
  assert.deepEqual(named('1207.3'), ['12', '12', true]);
  assert.deepEqual(named('A101'), ['appendix-a', 'A', true]);
  assert.equal(named('3501'), undefined, 'a chapter the contents do not list is never guessed');
  assert.equal(
    named('A101', { chapters: chapters.slice(0, 4), outlines: [] }),
    undefined,
    'A101 is never Chapter 1, even where the contents have no Appendix A',
  );
  // A section a loaded page was seen to print outranks the numbering.
  assert.deepEqual(
    named('R301', {
      chapters,
      outlines: [
        { chapter: chapters[3]!, sections: [{ marker: 'R301', title: 'Invented', kind: 'section' }] },
      ],
    }),
    ['12', '12', true],
  );
  const chapter = (section: string) =>
    resolveUrl({ ...target, section, scope: { kind: 'chapter' } }, known).map(
      (r) => r.chapterUrl.split('/chapter/')[1],
    );
  assert.deepEqual(chapter('A'), ['appendix-a/sample-appendix']);
  assert.deepEqual(chapter('101'), ['1/sample-administration']);
  assert.deepEqual(chapter('8B'), ['8b/sample-wiring-continued']);
  assert.deepEqual(chapter('36'), []);
});
test('a state code numbered with a word in front is placed by its printed numbers', () => {
  // The word and the number are one identifier; the appendix beside a chapter is its own.
  assert.equal(canonicalSection('SPS 381.01'), 'SPS381.01');
  assert.equal(canonicalSection('sps 382.30 (11) (a)'), 'SPS382.30(11)(a)');
  assert.equal(canonicalSection('SPS 382 Appendix'), 'SPS382-APPENDIX');
  assert.equal(canonicalSection('AJ102.1'), 'AJ102.1');
  assert.equal(section.parse('SPS 381.01'), 'SPS381.01');
  // A model code's name in front of a number is the code, never part of the number.
  for (const typed of ['IBC 903.2', 'NFPA 13', 'IFC903.2'])
    assert.throws(() => section.parse(typed), /without the code’s name/, typed);
  const W = { ...target, jurisdiction: 'wisconsin', codeId: 'example-state-plumbing-code-1' };
  const chapters = [
    { n: 'SPS_381_', slug: 'sps-381-sample-definitions', title: 'Chapter SPS 381 Sample Definitions' },
    { n: 'SPS_382_', slug: 'sps-382-sample-design', title: 'Chapter SPS 382 Sample Design' },
    { n: 'SPS_382_APPENDIX_', slug: 'sps-382-appendix', title: 'Chapter SPS 382 Appendix' },
  ];
  const known = { chapters, outlines: [] };
  const page = (r: { chapterUrl: string }[]) => r.map((x) => x.chapterUrl.split('/chapter/')[1]);
  // A whole chapter, by its printed designation; never the appendix for the chapter.
  assert.deepEqual(page(resolveUrl({ ...W, section: 'SPS382', scope: { kind: 'chapter' } }, known)), [
    'SPS_382_/sps-382-sample-design',
  ]);
  assert.deepEqual(
    page(resolveUrl({ ...W, section: 'SPS382-APPENDIX', scope: { kind: 'chapter' } }, known)),
    ['SPS_382_APPENDIX_/sps-382-appendix'],
  );
  // Named by a section in it: the whole chapter number, not hundreds.
  assert.deepEqual(
    namedChapter('SPS382.30', known) && namedChapter('SPS382.30', known)!.designation,
    'SPS382',
  );
  // A section, by the convention first, then by what a loaded page was seen to print.
  assert.equal(conventionChapter({ section: 'SPS382.30', scope: { kind: 'section' } }), 'SPS382');
  const guessed = resolveUrl({ ...W, section: 'SPS382.30', scope: { kind: 'section' } }, known);
  assert.deepEqual(page(guessed), ['SPS_382_/sps-382-sample-design']);
  assert.equal(guessed[0]!.url.split('#')[1], 'SPS_382.30', 'the site writes the space as "_"');
  const seen = resolveUrl(
    { ...W, section: 'SPS381.01', scope: { kind: 'section' } },
    {
      chapters: [],
      outlines: [
        {
          chapter: chapters[0]!,
          sections: [{ marker: 'SPS 381.01', title: 'Sample', kind: 'section' }],
        },
      ],
    },
  );
  assert.deepEqual(page(seen), ['SPS_381_/sps-381-sample-definitions']);
  // The site's own fragment is kept with an address.
  assert.equal(
    parseViewerURL(
      'https://up.codes/viewer/wisconsin/example-state-plumbing-code-1/chapter/SPS_381_/sps-381-sample-definitions#SPS_381_',
    )?.anchor,
    'SPS_381_',
  );
});
test('a code whose title prints no year is read, and the pull says the year was given', () => {
  const data = located(line('100.1 Example', true), line('Example text.'));
  const noYear = capture(target, { ...data, title: 'Example State Code' });
  assert.match(noYear.note ?? '', /prints no edition year\. 2022 is the edition given/);
  assert.equal(noYear.tree.meta.headerLine.startsWith('Example State Code'), true);
  // A title that prints the year asked for carries no note; one that prints another is refused.
  assert.equal(capture(target, data).note, undefined);
  assert.throws(() => capture({ ...target, edition: '2020' }, data), /edition/);
  assert.throws(() => capture(target, { ...data, title: '' }), /edition/);
});
test("a code titled by its state's own year is read when its address names the edition asked for", () => {
  // North Carolina's 2024 fire code is the 2021 IFC, at `ifc-2021`: the title prints only 2024.
  const url = 'https://up.codes/viewer/north_carolina/example-fire-code-2021/chapter/1/sample';
  const C = {
    ...target,
    jurisdiction: 'north_carolina',
    codeId: 'example-fire-code-2021',
    edition: '2021',
  };
  const data = {
    ...located(line('100.1 Example', true), line('Example text.')),
    title: '2024 Example Fire Code',
  };
  const read = capture(C, data, url);
  assert.equal(
    read.note,
    'The code’s title prints 2024, not 2021. Its address on the site, example-fire-code-2021, names ' +
      'the 2021 edition asked for, and that names this pull in the library.',
  );
  assert.equal(read.tree.meta.edition, '2021');
  assert.equal(read.tree.meta.headerLine.startsWith('2024 Example Fire Code'), true);
  // The year the title prints is an edition too, with no note.
  assert.equal(capture({ ...C, edition: '2024' }, data, url).note, undefined);
  // Neither the title nor the address prints the year asked for: refused, saying what the title prints.
  assert.throws(
    () => capture({ ...C, edition: '2018' }, data, url),
    /title prints 2024, not the 2018 edition asked for/,
  );
  // An address with no year names no edition.
  const plain = 'https://up.codes/viewer/north_carolina/example-fire-code-1/chapter/1/sample';
  assert.throws(
    () => capture({ ...C, codeId: 'example-fire-code-1' }, data, plain),
    /title prints 2024, not the 2021 edition asked for/,
  );
  // A number in the address that is not a year names nothing: NFPA 2001's code is filed by its last year.
  const nfpa = 'https://up.codes/viewer/north_carolina/nfpa-2001-2022/chapter/1/sample';
  assert.throws(
    () => capture({ ...C, codeId: 'nfpa-2001-2022', edition: '2001' }, data, nfpa),
    /edition/,
  );
});
test("a state code's printed numbers are headings, kept as printed", () => {
  const W = { ...target, section: 'SPS381.01' };
  const data = located(
    line('SPS 381.01 Sample purpose.', true),
    line('Sample text.'),
    line('See 381.02 Sample words.', true),
  );
  const tree = capture(W, { ...data, title: 'Example State Code' }).tree;
  const headings = tree.blocks.filter((b) => b.type === 'heading');
  assert.deepEqual(
    headings.map((b) => b.type === 'heading' && b.marker),
    ['SPS 381.01'],
    'a word in front is taken only in capitals',
  );
  const chapter = capture(
    { ...target, section: 'SPS382-APPENDIX', scope: { kind: 'chapter' } },
    {
      ...located(line('Chapter SPS 382 Appendix', true), line('Sample notes.')),
      title: 'Example State Code',
    },
  ).tree;
  assert.equal(
    chapter.blocks.find((b) => b.type === 'heading')?.type === 'heading' &&
      (chapter.blocks.find((b) => b.type === 'heading') as { marker: string }).marker,
    'Chapter SPS 382 Appendix',
  );
});
test('a whole chapter in a plan is named as the contents print it, or refused with what they list', () => {
  const db = new Store(':memory:', path.resolve('src/db/migrations'));
  try {
    const catalog = new Catalog(db);
    const deps = { catalog, store: db, adapter: upcodes };
    catalog.saveCodes('upcodes', 'wyoming', [
      {
        jurisdiction: 'wyoming',
        codeId: 'ibc-2024',
        title: 'International Building Code 2024 (IBC 2024)',
        edition: '2024',
      },
    ]);
    const chapter = (section: string) =>
      resolveTargets(
        { codeName: 'IBC', edition: '2024', jurisdiction: 'wyoming', section, scope: 'chapter' },
        deps,
      );
    // Contents never read: kept as given. The pull reads them and decides then.
    assert.equal(chapter('101').matches[0]?.target.section, '101');
    catalog.saveToc('upcodes', 'wyoming', 'ibc-2024', [
      { n: '1', slug: 'sample-administration', title: 'Chapter 1 Sample Administration' },
      { n: '2', slug: 'sample-definitions', title: 'Chapter 2 Sample Definitions' },
      { n: 'appendix-a', slug: 'sample-appendix', title: 'Appendix A Sample Appendix' },
      { n: 'B', slug: '', title: 'Appendix B Sample Guidance', unlinked: true },
    ]);
    assert.deepEqual(
      ['101', '201', 'A101', 'A', '2'].map((s) => chapter(s).matches[0]?.target.section),
      ['1', '2', 'A', 'A', '2'],
      'a chapter named by its first section is that chapter',
    );
    const absent = chapter('36');
    assert.equal(absent.matches.length, 0);
    assert.match(absent.hint ?? '', /list no chapter or appendix "36".* one of: 1, 2, A\.$/);
    assert.match(chapter('B').hint ?? '', /without a page/);
    // A section is never held to the chapter list.
    assert.equal(
      resolveTargets(
        { codeName: 'IBC', edition: '2024', jurisdiction: 'wyoming', section: '3601.1' },
        deps,
      ).matches[0]?.target.section,
      '3601.1',
    );
  } finally {
    db.db.close();
  }
});
test('rule_R15_pacing_enforced_below_agent: every page load waits, and the hard limits cannot be exceeded', async () => {
  const kv = new Map<string, unknown>();
  const store = {
    get: <T>(k: string, f: T) => (kv.has(k) ? (kv.get(k) as T) : f),
    set: (k: string, v: unknown) => void kv.set(k, v),
  };
  const clock: Clock & { t: number; slept: number[] } = {
    t: Date.parse('2026-11-19T15:00:00Z'),
    slept: [],
    now() {
      return this.t;
    },
    random: () => 0.5,
    async sleep(ms) {
      this.slept.push(ms);
      this.t += ms;
    },
  };
  const settings = { ...defaultSettings.pacing };
  const pacing = new Pacing(store, () => settings, clock);
  await pacing.beforeLoad('a');
  assert.deepEqual(clock.slept, [], 'the first load does not wait');
  await pacing.beforeLoad('a');
  assert.deepEqual(clock.slept, [16_000], '12 s plus half of the 8 s jitter');
  await pacing.beforeLoad('b');
  assert.equal(clock.slept.length, 1, 'accounts are paced separately');
  // A setting below the hard minimum is clamped at the point of use.
  Object.assign(settings, { minDelaySec: 0, jitterSec: 0, maxPerHour: 100_000, maxPerDay: 100_000 });
  assert.equal(pacing.config().minDelaySec, 6);
  assert.equal(pacing.config().maxPerHour, 120);
  assert.equal(pacing.config().maxPerDay, 600);
  const before = clock.t;
  await pacing.beforeLoad('a');
  assert.equal(clock.t - before, 6_000);
  // Hourly cap: the next load waits until the oldest of the last hour has aged out.
  Object.assign(settings, { minDelaySec: 6, maxPerHour: 4, maxPerDay: 600 });
  const fresh = new Pacing(store, () => settings, clock);
  for (let i = 0; i < 4; i++) await fresh.beforeLoad('c');
  const started = clock.t;
  await fresh.beforeLoad('c');
  assert.ok(clock.t - started > 3_500_000, 'the fifth load of the hour waits for the window');
  assert.equal(fresh.snapshot('c').loadsLastHour, 4);
  // Daily cap: the account waits for tomorrow, and the counters survive a restart.
  Object.assign(settings, { maxPerHour: 120, maxPerDay: 2 });
  const daily = new Pacing(store, () => settings, clock);
  await daily.beforeLoad('d');
  await daily.beforeLoad('d');
  const restarted = new Pacing(store, () => settings, clock);
  assert.equal(restarted.snapshot('d').loadsToday, 2);
  const next = new Date(restarted.nextAllowedAt('d'));
  assert.notEqual(next.getDate(), new Date(clock.t).getDate(), 'the next load is tomorrow');
  // A cancelled wait does not count as a load.
  const stop = new AbortController();
  stop.abort();
  await assert.rejects(restarted.beforeLoad('d', stop.signal), /Cancelled/);
  assert.equal(restarted.snapshot('d').loadsToday, 2);
});
test('exact requests resolve without a model, and ambiguous ones do not', () => {
  const db = new Store(':memory:', path.resolve('src/db/migrations'));
  try {
    const catalog = new Catalog(db);
    const deps = { catalog, store: db, adapter: upcodes };
    const cec = parseExact('CEC 2022 695.4(B)', deps);
    assert.deepEqual(cec?.target, {
      jurisdiction: 'california',
      codeId: 'ca-electric-code-2022',
      edition: '2022',
      section: '695.4(B)',
      scope: 'subsection',
      textBasis: 'jurisdiction_adopted',
    });
    const url = parseExact(
      'https://up.codes/viewer/california/ca-electric-code-2022/chapter/6/special-equipment#695.4_(B)',
      deps,
    );
    assert.equal(url?.target.section, '695.4(B)');
    assert.equal(
      url?.sourceUrl,
      'https://up.codes/viewer/california/ca-electric-code-2022/chapter/6/special-equipment',
    );
    assert.equal(parseExact('IFC 2024 903.4.1', deps), undefined, 'no jurisdiction and nothing known');
    assert.equal(parseExact('California fire pump overcurrent', deps), undefined);
    // Once the site's own list for a jurisdiction is cached, its codes resolve by name or abbreviation.
    catalog.saveCodes('upcodes', 'wyoming', [
      {
        jurisdiction: 'wyoming',
        codeId: 'ibc-2024',
        title: 'International Building Code 2024 (IBC 2024)',
        edition: '2024',
      },
      {
        jurisdiction: 'wyoming',
        codeId: 'ifc-2024',
        title: 'International Fire Code 2024 (IFC 2024)',
        edition: '2024',
      },
    ]);
    catalog.saveCodes('upcodes', 'colorado', [
      {
        jurisdiction: 'colorado',
        codeId: 'co-fire-code-2024',
        title: 'International Fire Code 2024',
        edition: '2024',
      },
    ]);
    assert.equal(parseExact('IBC 2024 903.4.1', deps)?.target.codeId, 'ibc-2024');
    assert.equal(parseExact('Wyoming IFC 2024 § 903.4', deps)?.target.jurisdiction, 'wyoming');
    assert.equal(parseExact('IFC 2024 903.4 in Colorado', deps)?.target.codeId, 'co-fire-code-2024');
    assert.equal(parseExact('IFC 2024 903.4', deps), undefined, 'two jurisdictions publish it: ask');
    const both = resolveTargets(
      { codeName: 'International Fire Code', edition: '2024', section: '903.4' },
      deps,
    );
    assert.equal(both.matches.length, 2);
    assert.match(both.ambiguity ?? '', /2 codes match/);
    assert.equal(both.matches[0]?.location, 'needs_toc');
    const missing = resolveTargets(
      { codeName: 'IBC', edition: '2018', jurisdiction: 'Wyoming', section: '903.4' },
      deps,
    );
    assert.equal(missing.matches.length, 0);
    assert.match(missing.hint ?? '', /do not include/);
    assert.match(
      resolveTargets({ codeName: 'IBC', jurisdiction: 'Texas', section: '903.4' }, deps).hint ?? '',
      /List the site codes/,
    );
    // rule_R12: the same section in two jurisdictions never shares a key.
    assert.notEqual(both.matches[0]?.target.jurisdiction, both.matches[1]?.target.jurisdiction);
    // The catalog remembers which markers a loaded chapter printed, and searches titles it has seen.
    catalog.saveOutline(
      'upcodes',
      'wyoming',
      'ifc-2024',
      { n: '9', slug: 'fire-protection', title: 'Chapter 9 Fire Protection' },
      [
        { marker: '903.4', title: 'Sprinkler system supervision', kind: 'section' },
        { marker: 'Section 903', title: 'Automatic sprinkler systems', kind: 'keyword' },
      ],
    );
    assert.equal(
      resolveTargets(
        { codeName: 'IFC', edition: '2024', jurisdiction: 'wyoming', section: '903.4' },
        deps,
      ).matches[0]?.location,
      'catalog',
    );
    const hits = catalog.search('upcodes', 'sprinkler supervision', { jurisdiction: 'wyoming' });
    assert.equal(hits[0]?.section, '903.4');
    assert.equal(source?.jurisdiction, 'california');
  } finally {
    db.db.close();
  }
});
test("a place of two words is named as the site's addresses write it, joined by an underscore", () => {
  // The owner's address for North Carolina's codes (3 December 2026): `/codes/north_carolina`.
  // `/codes/north-carolina` is a page the site does not have.
  const states = upcodes.listJurisdictions();
  assert.equal(states.find((j) => j.name === 'North Carolina')?.slug, 'north_carolina');
  for (const [name, slug] of [
    ['New Hampshire', 'new_hampshire'],
    ['New York', 'new_york'],
    ['Rhode Island', 'rhode_island'],
    ['West Virginia', 'west_virginia'],
    ['California', 'california'],
  ])
    assert.equal(states.find((j) => j.name === name)?.slug, slug, name);
  assert.ok(
    states.every((j) => !j.slug.includes('-')),
    'no listed place is joined by a hyphen',
  );
  for (const asked of [
    'North Carolina',
    'north carolina',
    'north-carolina',
    'north_carolina',
    ' NORTH CAROLINA ',
  ])
    assert.equal(jurisdictionSlug(upcodes, asked), 'north_carolina', asked);
  assert.equal(jurisdictionSlug(upcodes, 'Wyoming'), 'wyoming');
  // A place the app does not list is written the same way, and stays a short name.
  assert.equal(jurisdictionSlug(upcodes, 'New York City'), 'new_york_city');
  assert.equal(jurisdictionSlug(upcodes, 'St. Louis County'), 'st_louis_county');
  assert.equal(jurisdictionSlug(upcodes, 'winston-salem'), 'winston-salem');
  assert.equal(codesIndexUrl('north_carolina'), 'https://up.codes/codes/north_carolina');
  assert.equal(permittedAutomated(codesIndexUrl('north_carolina')), true);
  const viewer = 'https://up.codes/viewer/north_carolina/example-state-fire-code-2024';
  assert.equal(permittedAutomated(viewer), true);
  assert.equal(parseViewerURL(viewer)?.jurisdiction, 'north_carolina');
  // A code listed for North Carolina resolves when the place is named in any of those ways.
  const db = new Store(':memory:', path.resolve('src/db/migrations'));
  try {
    const catalog = new Catalog(db);
    const deps = { catalog, store: db, adapter: upcodes };
    catalog.saveCodes('upcodes', 'north_carolina', [
      {
        jurisdiction: 'north_carolina',
        codeId: 'example-state-fire-code-2024',
        title: 'Example State Fire Code 2024',
        edition: '2024',
      },
    ]);
    for (const asked of ['North Carolina', 'north-carolina'])
      assert.equal(
        resolveTargets(
          {
            codeName: 'Example State Fire Code',
            edition: '2024',
            jurisdiction: asked,
            section: '1',
            scope: 'chapter',
          },
          deps,
        ).matches[0]?.target.jurisdiction,
        'north_carolina',
        asked,
      );
    assert.equal(
      parseExact('North Carolina Example State Fire Code 2024 903.4', deps)?.target.jurisdiction,
      'north_carolina',
    );
  } finally {
    db.db.close();
  }
});
test('a contents entry with no page is kept in the listing and never becomes an address', () => {
  const db = new Store(':memory:', path.resolve('src/db/migrations'));
  try {
    const catalog = new Catalog(db);
    catalog.saveToc('upcodes', 'nevada', 'example-mechanical-code-2024', [
      { n: '1', slug: 'administration-samples', title: 'Chapter 1 Administration Samples' },
      { n: 'B', slug: '', title: 'Informative Annex B Sample Guidance', unlinked: true },
      { n: 'appendix-a', slug: 'sample-appendix', title: 'Appendix A Sample Appendix' },
    ]);
    const facts = catalog.facts('upcodes', 'nevada', 'example-mechanical-code-2024')!;
    assert.deepEqual(
      facts.chapters.map((c) => c.n),
      ['1', 'appendix-a'],
      'only chapters with a page are chapters addresses are made from',
    );
    assert.deepEqual(
      facts.listing?.map((c) => [c.n, !!c.unlinked]),
      [
        ['1', false],
        ['B', true],
        ['appendix-a', false],
      ],
      'the listing keeps every entry, in the contents order',
    );
    const target = {
      jurisdiction: 'nevada',
      codeId: 'example-mechanical-code-2024',
      edition: '2024',
      section: 'B',
      scope: { kind: 'chapter' as const },
    };
    assert.deepEqual(
      upcodes.resolveUrl(target, catalog.view('upcodes', 'nevada', 'example-mechanical-code-2024')),
      [],
      'no page is guessed for it',
    );
    assert.ok(
      !catalog.search('upcodes', 'Informative Annex B Sample Guidance').some((h) => h.chapter?.unlinked),
      'searches never offer it as a page',
    );
    // A later outline of a real chapter leaves the listing as it was read.
    catalog.saveOutline(
      'upcodes',
      'nevada',
      'example-mechanical-code-2024',
      { n: '4', slug: 'long-samples', title: 'Chapter 4 Long Samples' },
      [],
    );
    assert.equal(catalog.facts('upcodes', 'nevada', 'example-mechanical-code-2024')!.listing?.length, 3);
  } finally {
    db.db.close();
  }
});

test('a scroll through a page is allowed the time its height needs, between the base and the most', () => {
  const base = 6 * 60_000,
    most = 25 * 60_000;
  // A page of a few windows: the base.
  assert.equal(scrollBudget({ height: 3000, view: 780 }, base, most), base);
  // The chapter that took 364 steps on a live account: more than the base, less than the most.
  const long = scrollBudget({ height: 241_000, view: 780 }, base, most);
  assert.ok(long > base && long < most, String(long));
  assert.ok(long >= 364 * 1500, 'enough for its steps at a second and a half each');
  // Twice the height, about twice the steps.
  const longer = scrollBudget({ height: 482_000, view: 780 }, base, most);
  assert.ok(longer > long * 1.8 && longer <= most);
  // However tall, never more than the most; never less than the base.
  assert.equal(scrollBudget({ height: 50_000_000, view: 780 }, base, most), most);
  assert.equal(scrollBudget({ height: 0, view: 0 }, base, most), base);
  assert.equal(scrollBudget({ height: NaN, view: NaN }, base, most), base);
  // With no more allowed than the base, the base.
  assert.equal(scrollBudget({ height: 482_000, view: 780 }, base, base), base);
});
