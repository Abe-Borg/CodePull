const spaces = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * True when `quote` occurs in the user's own text, ignoring case and line breaks. Only such a
 * quote may be shown as the user's words. Anything else is shown as what Claude gave.
 */
export function quotedIn(sourceText: string, quote: string): boolean {
  const wanted = spaces(quote);
  return !!wanted && spaces(sourceText).includes(wanted);
}
