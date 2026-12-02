/**
 * A whole code, pulled chapter by chapter: what the contents say about each chapter, and how long
 * the pull takes at the user's pacing. Pure functions, shared by the main process and the screens.
 */
import type { Pacing } from './bridge';
import { canonicalSection } from './section';

/**
 * A chapter numbered with a word in front, as a state's own code numbers them: "Chapter SPS 381
 * Definitions and Standards", and the appendix the site lists beside one, "Chapter SPS 382
 * Appendix". The word is two to four capitals; the number follows a space.
 */
const PREFIXED_CHAPTER = /^Chapter\s+([A-Z]{2,4}\s+\d+[A-Z]?(?:\s+Appendix)?)(?=[\s.:—–-]|$)/i;
/** The same chapter in the site's address: `SPS_381_`, `SPS_382_APPENDIX_`. */
const PREFIXED_ADDRESS = /^([A-Z]{2,4})_(\d+[A-Z]?)(_APPENDIX)?_?$/i;

/**
 * A chapter or appendix as printed in the contents, e.g. "Chapter 3" → "3", "Appendix A" → "A",
 * "Chapter SPS 381" → "SPS381", "Chapter SPS 382 Appendix" → "SPS382-APPENDIX".
 */
export function chapterDesignation(label: string, n: string): string | undefined {
  const printed = /^(?:Chapter|Appendix|Annex)\s+([A-Z]?\d+[A-Z]?|[A-Z]{1,2})(?=[\s.:—–-]|$)/i.exec(
    label.trim(),
  )?.[1];
  if (printed) return printed.toUpperCase();
  const prefixed = PREFIXED_CHAPTER.exec(label.trim())?.[1];
  if (prefixed) return canonicalSection(prefixed);
  if (/^\d+[A-Z]?$/i.test(n)) return n.toUpperCase();
  const address = PREFIXED_ADDRESS.exec(n);
  if (address) return canonicalSection(address[1] + ' ' + address[2] + (address[3] ? ' Appendix' : ''));
  return undefined;
}

/** The contents print the chapter as reserved: "[Reserved]", or a title that ends in "Reserved". */
export const reservedLabel = (label: string) => /\[\s*reserved\s*\]|\breserved\s*$/i.test(label.trim());

/** The words a reserved chapter prints in place of text. */
export const reservedText = (text: string) => /^[[(]?\s*reserved\s*[\])]?\.?$/i.test(text.trim());

/**
 * How long `pageLoads` page loads take at this pacing: each waits the minimum delay plus half the
 * random part on average, and no rolling hour or day holds more than its limit. One load per
 * chapter; the contents were read when the plan was drafted.
 */
export function harvestEstimate(pageLoads: number, pacing: Pacing) {
  const each = pacing.minDelaySec + pacing.jitterSec / 2;
  const at: number[] = [];
  for (let i = 0; i < pageLoads; i++) {
    let t = i ? at[i - 1]! + each : 0;
    if (i >= pacing.maxPerHour) t = Math.max(t, at[i - pacing.maxPerHour]! + 3600);
    if (i >= pacing.maxPerDay) t = Math.max(t, at[i - pacing.maxPerDay]! + 86_400);
    at.push(t);
  }
  const seconds = pageLoads ? at[pageLoads - 1]! + each : 0;
  return {
    pageLoads,
    seconds,
    /** The pull runs into more than one day because of the daily limit. */
    days: Math.max(1, Math.ceil(pageLoads / pacing.maxPerDay)),
    /** The hourly limit, not the delay between loads, sets the pace. */
    hourBound: pageLoads > pacing.maxPerHour,
  };
}
