/**
 * Normalize the cache identifier only. Printed markers stay verbatim.
 *
 * A state code may number its chapters and sections with a short word in front, as Wisconsin's
 * administrative code does: "SPS 381.01", "Chapter SPS 381". The word and the number are one
 * identifier, "SPS381.01", as "AJ102.1" already is. The appendix the site lists beside such a
 * chapter, "Chapter SPS 382 Appendix", is "SPS382-APPENDIX", never the chapter itself.
 */
export function canonicalSection(value: string): string {
  return value
    .trim()
    .replace(/^(?:section\b|§+)\s*/i, '')
    .replace(/^([A-Z]{2,4})\s+(?=\d)/i, (_, word: string) => word.toUpperCase())
    .replace(
      /^([A-Z]{2,4}\d+[A-Z]?)[\s-]+APPENDIX$/i,
      (_, chapter: string) => chapter.toUpperCase() + '-APPENDIX',
    )
    .replace(/\s+(?=\()|_(?=\()/g, '')
    .replace(
      /^([A-Z]*\d[\dA-Z.-]*)\(([a-z])\)/i,
      (_, prefix: string, letter: string) => prefix + '(' + letter.toUpperCase() + ')',
    );
}
