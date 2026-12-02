import test from 'node:test';
import assert from 'node:assert/strict';
import { chapterDesignation, harvestEstimate, reservedLabel, reservedText } from '../src/shared/harvest';
import { harvestRequest, plan as planSchema, section } from '../src/shared/validation';
import { reservedChapter } from '../src/pull/pull-service';
import type { SectionTree } from '../src/document/tree';

const pacing = {
  minDelaySec: 12,
  jitterSec: 8,
  maxPerHour: 40,
  maxPerDay: 250,
  intraChapterDelayMs: 1500,
  activeWorkers: 2,
};

test('a chapter or appendix is named by its printed designation, never guessed', () => {
  assert.equal(chapterDesignation('Chapter 3 Sample Systems', '3'), '3');
  assert.equal(chapterDesignation('Chapter 12A Sample Annex Chapter', '12a'), '12A');
  assert.equal(chapterDesignation('Appendix A Sample Appendix', 'appendix-a'), 'A');
  assert.equal(chapterDesignation('Annex B Informative Sample', 'annex-b'), 'B');
  // The address alone names a number only when it is one.
  assert.equal(chapterDesignation('Sample Definitions', '2'), '2');
  assert.equal(chapterDesignation('Sample Definitions', 'definitions'), undefined);
});

test('a state code numbered with a word in front is placed, and its appendix is a unit of its own', () => {
  // As the contents print them, and as the site writes them into the address.
  assert.equal(chapterDesignation('Chapter SPS 381 Sample Definitions', 'SPS_381_'), 'SPS381');
  assert.equal(chapterDesignation('Chapter SPS 382 Appendix', 'SPS_382_APPENDIX_'), 'SPS382-APPENDIX');
  assert.equal(chapterDesignation('Sample Definitions', 'SPS_381_'), 'SPS381');
  assert.equal(chapterDesignation('Sample Notes', 'SPS_382_APPENDIX_'), 'SPS382-APPENDIX');
  // The appendix is never the chapter it explains.
  assert.notEqual(
    chapterDesignation('Chapter SPS 382 Appendix', 'SPS_382_APPENDIX_'),
    chapterDesignation('Chapter SPS 382 Sample Design', 'SPS_382_'),
  );
  // Both are identifiers a plan item may carry.
  for (const unit of ['SPS381', 'SPS382-APPENDIX']) assert.equal(section.parse(unit), unit);
  assert.equal(section.parse('Chapter SPS 382 Appendix'.slice(8)), 'SPS382-APPENDIX');
  // A chapter that is only words, or a model code's chapter, is unchanged.
  assert.equal(chapterDesignation('Chapter Sample Definitions', 'sample'), undefined);
  assert.equal(chapterDesignation('Chapter 10 Sample Egress', '10'), '10');
  // A long designation fits a whole-code plan.
  assert.ok(
    planSchema.shape.harvest
      .unwrap()
      .shape.chapters.element.shape.designation.safeParse('SPS382-APPENDIX').success,
  );
});

test('a reserved chapter is recognised from the contents and from the page', () => {
  assert.equal(reservedLabel('Chapter 3 [Reserved]'), true);
  assert.equal(reservedLabel('Chapter 7 Reserved'), true);
  assert.equal(reservedLabel('Chapter 7 Reserved Sample Parking'), false);
  assert.equal(reservedText('[Reserved]'), true);
  assert.equal(reservedText('Reserved.'), true);
  assert.equal(reservedText('Reserved sample rooms shall be marked.'), false);
  const tree = (blocks: unknown[]) => ({ blocks }) as unknown as SectionTree;
  const heading = (text: string) => ({
    id: 'h',
    depth: 0,
    type: 'heading',
    marker: 'Chapter 6',
    text,
    spans: [],
  });
  const paragraph = (text: string) => ({
    id: 'p',
    depth: 0,
    type: 'paragraph',
    variant: 'body',
    text,
    spans: [],
  });
  const gap = { id: 'g', depth: 0, type: 'gap', reason: 'not_visible' };
  assert.equal(reservedChapter(tree([heading('[Reserved]'), gap])), true);
  assert.equal(reservedChapter(tree([heading('Sample Plumbing'), paragraph('[Reserved]')])), true);
  assert.equal(reservedChapter(tree([heading('Sample Plumbing')])), false);
  assert.equal(
    reservedChapter(tree([heading('[Reserved]'), paragraph('Sample text that is code.')])),
    false,
    'a chapter with any text is pulled',
  );
});

test('the estimate follows the delay between loads, and the hourly and daily limits', () => {
  const few = harvestEstimate(10, pacing);
  assert.equal(few.seconds, 10 * 16, 'ten loads, sixteen seconds apart on average');
  assert.equal(few.hourBound, false);
  const code = harvestEstimate(45, pacing);
  // The 41st load waits until an hour after the first.
  assert.equal(code.hourBound, true);
  assert.equal(code.seconds, 3600 + 4 * 16 + 16);
  assert.equal(code.days, 1);
  assert.equal(harvestEstimate(300, pacing).days, 2);
  assert.equal(harvestEstimate(0, pacing).seconds, 0);
});

test('a whole-code request and plan are checked at the boundary', () => {
  const request = {
    jurisdiction: 'nevada',
    codeId: 'example-mechanical-code-2024',
    edition: '2024',
    textBasis: 'jurisdiction_adopted',
    accountId: '7f3f4c1e-0a4d-4b8e-9f0e-6b2f4b0e8a11',
    includeDocx: false,
  };
  assert.ok(harvestRequest.safeParse(request).success);
  assert.ok(!harvestRequest.safeParse({ ...request, codeId: '../../logout' }).success);
  assert.ok(!harvestRequest.safeParse({ ...request, textBasis: 'whatever' }).success);
  // An appendix is pulled whole by its letter; anything else still needs a section number.
  assert.equal(section.parse('A'), 'A');
  assert.ok(!section.safeParse('ABC').success);
  assert.ok(!section.safeParse('../x').success);
  const plan = {
    id: '7f3f4c1e-0a4d-4b8e-9f0e-6b2f4b0e8a12',
    title: 'Whole code',
    mode: 'quick',
    request: '',
    status: 'draft',
    createdAt: new Date().toISOString(),
    accountId: '',
    items: [],
    facts: [],
    questions: [],
    includeDocx: false,
    harvest: {
      jurisdiction: 'nevada',
      codeId: 'example-mechanical-code-2024',
      edition: '2024',
      readAt: new Date().toISOString(),
      chapters: [
        {
          title: 'Chapter 3 [Reserved]',
          url: 'https://up.codes/viewer/nevada/example-mechanical-code-2024/chapter/3/reserved',
          contents: 'reserved',
        },
      ],
    },
  };
  assert.deepEqual(planSchema.parse(plan).harvest, plan.harvest, 'the chapter list survives saving');
  const elsewhere = structuredClone(plan);
  elsewhere.harvest.chapters[0]!.url = 'https://example.com/viewer/x';
  assert.ok(!planSchema.safeParse(elsewhere).success, 'a chapter address is a viewer address');
});

test('a reissue finds a delivered document by its pull, whatever its name starts with', async () => {
  const { Library } = await import('../src/main/library');
  const library = new Library({} as never, '/library', 'test');
  const pullId = 'abcdef12-0a4d-4b8e-9f0e-6b2f4b0e8a11';
  const archive = {
    directories: ['pdf', 'docx'],
    files: [
      { name: 'pdf/07-sample-code_A_nevada_20261119_abcdef.pdf', bytes: 1, sha256: 'pdf-sum' },
      { name: 'pdf/07-sample-code_A_nevada_20261119_abcdef.pull.json', bytes: 1, sha256: 'side-sum' },
      { name: 'docx/07-sample-code_A_nevada_20261119_abcdef.docx', bytes: 1, sha256: 'docx-sum' },
      { name: 'pdf/01-sample-code_1_nevada_20261119_123456.pdf', bytes: 1, sha256: 'other' },
    ],
  };
  assert.deepEqual(library.delivered(archive, pullId), { pdf: 'pdf-sum', docx: 'docx-sum' });
  // Two files that both could be it name neither.
  archive.files.push({ name: 'pdf/02-other_abcdef.pdf', bytes: 1, sha256: 'twin' });
  assert.equal(library.delivered(archive, pullId).pdf, undefined);
});
