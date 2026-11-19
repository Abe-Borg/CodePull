/** Normalize the cache identifier only. Printed markers stay verbatim. */
export function canonicalSection(value: string): string {
  return value
    .trim()
    .replace(/^(?:section\b|§+)\s*/i, '')
    .replace(/\s+(?=\()|_(?=\()/g, '')
    .replace(
      /^([A-Z]*\d[\dA-Z.-]*)\(([a-z])\)/i,
      (_, prefix: string, letter: string) => prefix + '(' + letter.toUpperCase() + ')',
    );
}
