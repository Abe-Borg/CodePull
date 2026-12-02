/**
 * What a pull is a pull of, in words: a section, an article, or a whole chapter or appendix. Pure;
 * shared by the main process and tests.
 */
import type { Target } from './bridge';

type Unit = Pick<Target, 'section' | 'scope'>;

/**
 * A unit of a code as a person names it: "§ 903.2", "Article 695", "Chapter 5", "Appendix A". A
 * whole chapter or appendix is requested by its designation alone, as the contents print it: a
 * designation that starts with a digit is a chapter, one that starts with a letter an appendix.
 * A state code's chapter numbered with a word in front is named as printed: "Chapter SPS 381",
 * "Chapter SPS 382 Appendix", and its sections "§ SPS 381.01".
 */
export function unitName(t: Unit): string {
  if (t.scope === 'chapter') {
    const prefixed = /^([A-Z]{2,4})(\d+[A-Z]?)(-APPENDIX)?$/.exec(t.section);
    if (prefixed) return 'Chapter ' + prefixed[1] + ' ' + prefixed[2] + (prefixed[3] ? ' Appendix' : '');
    return (/^\d/.test(t.section) ? 'Chapter ' : 'Appendix ') + t.section;
  }
  if (t.scope === 'article') return 'Article ' + t.section;
  // Two capitals stay joined: "AJ102.1" is printed so in an appendix of a model code.
  const word = /^([A-Z]{3,4})(\d.*)$/.exec(t.section);
  return '§ ' + (word ? word[1] + ' ' + word[2] : t.section);
}

/**
 * What the queue asks Claude when CodePull cannot place a job's unit by itself. It names the unit
 * and its scope, so a whole chapter is neither searched for nor pulled as a section that happens to
 * carry the chapter's number. Every part comes from the job's target, which is checked to be short
 * names and a section identifier before it is queued; no page text and no request text is in it.
 */
export function pageSearchRequest(t: Target): string {
  const scope = t.scope === 'custom' ? 'section' : t.scope;
  const name = unitName({ section: t.section, scope });
  const what =
    scope === 'chapter'
      ? `the whole of ${name}, every section in it` +
        (name.startsWith('Appendix') ? ' (some codes call an appendix an annex)' : '')
      : scope === 'article'
        ? `the whole of ${name}`
        : scope === 'subsection'
          ? `subsection ${name}`
          : `${name}, with all of its subsections`;
  const kind = scope === 'chapter' ? (name.startsWith('Appendix') ? 'appendix' : 'chapter') : scope;
  return (
    `Find and pull one unit of a code: ${what}. The software could not place it in the code ` +
    `"${t.codeId}" (edition ${t.edition}, jurisdiction "${t.jurisdiction}") from its own catalog. ` +
    `Search that code's contents with site_search, confirm the page with open_page, then call ` +
    `get_section naming section ${t.section} with scope {"kind":"${scope}"}` +
    (scope === 'chapter'
      ? `, so that the whole ${kind} is pulled and not a section numbered ${t.section}`
      : '') +
    `, and save_pull. Text basis: ${t.textBasis}. ` +
    `If the ${kind} is not on the site, say so and stop.`
  );
}
