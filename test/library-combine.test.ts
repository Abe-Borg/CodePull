import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chapterOf,
  codeOrder,
  compareNumbers,
  containedIn,
  type Orderable,
} from '../src/shared/combine';
import { combineRequest } from '../src/shared/validation';
import { replaceTogether } from '../src/main/replace';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const pull = (
  section: string,
  more: Partial<Orderable['target']> & { title?: string; chapter?: string } = {},
): Orderable & { label: string } => {
  const { title = 'Example Building Code 2021', chapter, ...target } = more;
  return {
    label: (target.scope === 'chapter' ? 'Chapter ' : '§ ') + section + ' ' + title,
    title,
    chapter,
    target: {
      jurisdiction: 'virginia',
      codeId: 'example-building-code-2021',
      edition: '2021',
      section,
      scope: 'section',
      textBasis: 'jurisdiction_adopted',
      ...target,
    },
  };
};

test('section numbers compare part by part, as numbers', () => {
  const sorted = [
    '1001.1',
    '913.2',
    '903.3.1.1',
    '903.3',
    '903.10',
    '903.2',
    '695.4(B)',
    '695.4(A)',
    '695.4(B)(2)',
    '9.3.2',
    '10.1',
    'A101.1',
  ].sort(compareNumbers);
  assert.deepEqual(sorted, [
    '9.3.2',
    '10.1',
    '695.4(A)',
    '695.4(B)',
    '695.4(B)(2)',
    '903.2',
    '903.3',
    '903.3.1.1',
    '903.10',
    '913.2',
    '1001.1',
    'A101.1',
  ]);
  assert.equal(compareNumbers('903.2', '903.2'), 0);
  assert.ok(compareNumbers('35', 'A') < 0, 'chapters before appendices');
});

test('a section sorts into the chapter it was read from', () => {
  assert.equal(chapterOf(pull('903.2', { chapter: '9' })), '9');
  assert.equal(chapterOf(pull('903.2')), '9', 'I-code numbering by hundreds');
  assert.equal(chapterOf(pull('1207.1')), '12');
  assert.equal(chapterOf(pull('9.3.2')), '9', 'standards number by chapter');
  assert.equal(chapterOf(pull('SPS382.30')), 'SPS382', 'a state code keeps its whole chapter number');
  assert.equal(chapterOf(pull('10', { scope: 'chapter' })), '10');
  // § 903.2 is in chapter 9, so it goes ahead of chapter 10 although 903 is more than 10.
  const list = [pull('10', { scope: 'chapter', chapter: '10' }), pull('903.2', { chapter: '9' })].sort(
    codeOrder,
  );
  assert.deepEqual(
    list.map((p) => p.label),
    ['§ 903.2 Example Building Code 2021', 'Chapter 10 Example Building Code 2021'],
  );
});

test('a state code numbered with a word sorts by its whole chapter number, the appendix after', () => {
  const state = { title: 'Example State Plumbing Code', codeId: 'example-state-plumbing-code-1' };
  const list = [
    pull('SPS383.01', state),
    pull('SPS382-APPENDIX', { ...state, scope: 'chapter' }),
    pull('SPS382.30', state),
    pull('SPS382', { ...state, scope: 'chapter' }),
    pull('SPS381.02', state),
  ].sort(codeOrder);
  assert.deepEqual(
    list.map((p) => p.target.section),
    ['SPS381.02', 'SPS382', 'SPS382.30', 'SPS382-APPENDIX', 'SPS383.01'],
  );
});

test('by code and section number: jurisdiction, code, chapter, the chapter first, then sections', () => {
  const fire = { title: 'Example Fire Code 2021', codeId: 'example-fire-code-2021' };
  const list = [
    pull('913.2', { ...fire, chapter: '9' }),
    pull('903.3.1.1', { jurisdiction: 'ohio', title: 'Ohio Example Code 2024', edition: '2024' }),
    pull('903.3.1.1.1', { chapter: '9' }),
    pull('9', { ...fire, scope: 'chapter', chapter: '9' }),
    pull('903.2', { chapter: '9' }),
    pull('903.2', { chapter: '9', scope: 'custom' }),
    pull('403.3.1.1', { chapter: '4' }),
    pull('903.3.1.1', { ...fire, chapter: '9' }),
  ];
  assert.deepEqual(
    [...list].sort(codeOrder).map((p) => p.label),
    [
      '§ 903.3.1.1 Ohio Example Code 2024',
      '§ 403.3.1.1 Example Building Code 2021',
      '§ 903.2 Example Building Code 2021',
      '§ 903.2 Example Building Code 2021',
      '§ 903.3.1.1.1 Example Building Code 2021',
      'Chapter 9 Example Fire Code 2021',
      '§ 903.3.1.1 Example Fire Code 2021',
      '§ 913.2 Example Fire Code 2021',
    ],
  );
  const sorted = [...list].sort(codeOrder);
  assert.equal(sorted[2]!.target.scope, 'section', 'the whole section before its partial pull');
  assert.equal(sorted[3]!.target.scope, 'custom');
});

test('a pull whose text another ticked pull already holds is found', () => {
  const chapter = pull('9', { scope: 'chapter' });
  const inChapter = pull('903.3.1.1', { chapter: '9' });
  const otherChapter = pull('1004.5', { chapter: '10' });
  const otherCode = pull('903.2', { chapter: '9', codeId: 'example-fire-code-2021' });
  const section = pull('695.4', { chapter: '6' });
  const subsection = pull('695.4(B)(2)', { chapter: '6', scope: 'subsection' });
  const sibling = pull('695.40', { chapter: '6' });
  const partial = pull('695.4', { chapter: '6', scope: 'custom' });
  const list = [chapter, inChapter, otherChapter, otherCode, section, subsection, sibling, partial];
  assert.equal(containedIn(inChapter, list), chapter);
  assert.equal(containedIn(subsection, list), section, 'a subsection is inside its section');
  assert.equal(containedIn(partial, list), section, 'a partial pull is inside the whole section');
  assert.equal(containedIn(otherChapter, list), undefined);
  assert.equal(containedIn(otherCode, list), undefined, 'another code is never the same text');
  assert.equal(containedIn(sibling, list), undefined, '695.40 is not part of 695.4');
  assert.equal(containedIn(chapter, list), undefined);
  assert.equal(containedIn(section, list), undefined, 'a partial pull never holds a whole one');
  // Another edition, or the model text read from another page, is another text.
  assert.equal(containedIn(pull('903.3.1.1', { chapter: '9', edition: '2018' }), list), undefined);
  assert.equal(
    containedIn(pull('903.3.1.1', { chapter: '9', textBasis: 'model_via_unamended_page' }), list),
    undefined,
  );
});

test('a combine request is checked before anything is read', () => {
  const ids = [crypto.randomUUID(), crypto.randomUUID()];
  const ok = { pullIds: ids, order: 'code', format: 'pdf', name: 'Sprinkler sections' };
  assert.deepEqual(combineRequest.parse(ok), ok);
  for (const bad of [
    { ...ok, pullIds: [ids[0]] },
    { ...ok, pullIds: [ids[0], ids[0]] },
    { ...ok, pullIds: [ids[0], '../../etc'] },
    { ...ok, format: 'docx' },
    { ...ok, order: 'random' },
    { ...ok, name: '' },
    { ...ok, name: 'x'.repeat(101) },
    { ...ok, extra: true },
  ])
    assert.throws(() => combineRequest.parse(bad), JSON.stringify(bad).slice(0, 80));
});

test('a combined PDF and its record replace the earlier pair together, or not at all', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codepull-replace-'));
  try {
    const pdf = path.join(dir, 'Sections.pdf'),
      record = path.join(dir, 'Sections.pull.json');
    await replaceTogether([
      [pdf, 'first pdf'],
      [record, 'first record'],
    ]);
    const read = () => [fs.readFileSync(pdf, 'utf8'), fs.readFileSync(record, 'utf8')];
    assert.deepEqual(read(), ['first pdf', 'first record']);
    // The record is held open by another program: the new PDF is put back to the earlier one.
    const locked = async (from: string, to: string) => {
      if (to === record && !from.endsWith('.old')) {
        const error = Object.assign(new Error('busy'), { code: 'EBUSY' });
        throw error;
      }
      await fs.promises.rename(from, to);
    };
    await assert.rejects(
      replaceTogether(
        [
          [pdf, 'second pdf'],
          [record, 'second record'],
        ],
        locked,
      ),
      /could not be replaced, so both were left as they were/,
    );
    assert.deepEqual(read(), ['first pdf', 'first record']);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['Sections.pdf', 'Sections.pull.json']);
    await replaceTogether([
      [pdf, 'second pdf'],
      [record, 'second record'],
    ]);
    assert.deepEqual(read(), ['second pdf', 'second record']);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['Sections.pdf', 'Sections.pull.json']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
