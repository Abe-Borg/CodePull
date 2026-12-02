// What a pull is a pull of, in words, and what the queue asks Claude when it cannot place one.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Target } from '../src/shared/bridge';
import { pageSearchRequest, unitName } from '../src/shared/units';

const target = (section: string, scope: Target['scope']): Target => ({
  jurisdiction: 'california',
  codeId: 'example-building-code-2022',
  edition: '2022',
  section,
  scope,
  textBasis: 'jurisdiction_adopted',
});

test('a unit is named as a person names it', () => {
  assert.equal(unitName(target('903.2', 'section')), '§ 903.2');
  assert.equal(unitName(target('695.4(B)', 'subsection')), '§ 695.4(B)');
  assert.equal(unitName(target('695', 'article')), 'Article 695');
  assert.equal(unitName(target('5', 'chapter')), 'Chapter 5');
  assert.equal(unitName(target('7A', 'chapter')), 'Chapter 7A');
  assert.equal(unitName(target('A', 'chapter')), 'Appendix A');
  // A state code's units are named as it prints them; a model code's appendix sections stay joined.
  assert.equal(unitName(target('SPS381', 'chapter')), 'Chapter SPS 381');
  assert.equal(unitName(target('SPS382-APPENDIX', 'chapter')), 'Chapter SPS 382 Appendix');
  assert.equal(unitName(target('SPS381.01', 'section')), '§ SPS 381.01');
  assert.equal(unitName(target('AJ102.1', 'section')), '§ AJ102.1');
  assert.equal(unitName(target('903.2', 'custom')), '§ 903.2');
});

test('the search for a whole chapter asks for the chapter, never for a section with its number', () => {
  const text = pageSearchRequest(target('5', 'chapter'));
  assert.match(text, /^Find and pull one unit of a code: the whole of Chapter 5, every section in it\./);
  assert.match(text, /get_section naming section 5 with scope \{"kind":"chapter"\}/);
  assert.match(
    text,
    /so that the whole chapter is pulled and not a section numbered 5, and save_pull\./,
  );
  assert.match(text, /If the chapter is not on the site, say so and stop\.$/);
  assert.doesNotMatch(text, /§/, 'a chapter is never written as a section');
  // The code is still named exactly, and the text basis given.
  assert.match(
    text,
    /in the code "example-building-code-2022" \(edition 2022, jurisdiction "california"\) from its own catalog\./,
  );
  assert.match(text, /Text basis: jurisdiction_adopted\./);
});

test('the search names an appendix, an article, a section and a subsection each for what it is', () => {
  const appendix = pageSearchRequest(target('A', 'chapter'));
  assert.match(
    appendix,
    /the whole of Appendix A, every section in it \(some codes call an appendix an annex\)\./,
  );
  assert.match(appendix, /with scope \{"kind":"chapter"\}, so that the whole appendix is pulled/);
  assert.match(appendix, /If the appendix is not on the site/);

  const article = pageSearchRequest(target('695', 'article'));
  assert.match(article, /^Find and pull one unit of a code: the whole of Article 695\./);
  assert.match(
    article,
    /get_section naming section 695 with scope \{"kind":"article"\}, and save_pull\./,
  );
  assert.match(article, /If the article is not on the site/);

  const section = pageSearchRequest(target('903.2', 'section'));
  assert.match(section, /^Find and pull one unit of a code: § 903\.2, with all of its subsections\./);
  assert.match(
    section,
    /get_section naming section 903\.2 with scope \{"kind":"section"\}, and save_pull\./,
  );
  assert.match(section, /If the section is not on the site/);

  const subsection = pageSearchRequest(target('695.4(B)', 'subsection'));
  assert.match(subsection, /^Find and pull one unit of a code: subsection § 695\.4\(B\)\./);
  assert.match(subsection, /with scope \{"kind":"subsection"\}/);
  // Every scope names its kind in the call it asks for.
  for (const text of [appendix, article, section, subsection])
    assert.match(
      text,
      /site_search, confirm the page with open_page, then call get_section naming section /,
    );
});
