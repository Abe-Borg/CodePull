import { createHash } from 'node:crypto';
import type { Settings } from '../shared/bridge';
import type { RunKind } from './safety';
import type { RunRecord } from './services';

const siteNotesLimit = 4096;

/** At most 4 KB of site notes reach Claude, cut at a line so no sentence is left half-said. */
export function boundSiteNotes(notes: string): string {
  const text = notes.trim();
  if (Buffer.byteLength(text, 'utf8') <= siteNotesLimit) return text;
  let kept = '';
  for (const line of text.split('\n')) {
    if (Buffer.byteLength(kept + line + '\n', 'utf8') > siteNotesLimit) break;
    kept += line + '\n';
  }
  return kept.trimEnd();
}

/**
 * The limits Claude is told about. They are the same for every kind of run, so the system prompt
 * stays byte-identical across runs until a setting or the site notes change.
 */
export function describeLimits(settings: Settings): string {
  const b = settings.budgets;
  const sharing = {
    none: 'Text sharing is off: you receive section markers only, and read_excerpt and reference context are unavailable.',
    outline:
      'Text sharing is set to outlines: you receive headings and markers, and read_excerpt and reference context are unavailable.',
    excerpts:
      'Text sharing is set to excerpts: read_excerpt and reference context are available for relevance judgments.',
  }[settings.textSharing];
  return [
    `A plan holds at most ${b.maxPlanItems} items (the software never accepts more than 60).`,
    `A single request gets ${b.requestIterations} tool rounds and a project plan gets ${b.planIterations}; when one runs out the user decides whether to continue.`,
    'Software follows cross-references within the caps on the plan, so do not queue them yourself.',
    sharing,
  ].join(' ');
}

export function buildSystemPrompt(template: string, siteNotes: string, settings: Settings): string {
  const notes = boundSiteNotes(siteNotes) || 'No site notes are available.';
  const limits = describeLimits(settings);
  let text = template.trim();
  // Function replacers keep `$` sequences in the notes literal.
  text = text.includes('{{limits}}')
    ? text.replace('{{limits}}', () => limits)
    : text + '\n\n## Limits\n\n' + limits;
  text = text.includes('{{site_notes}}')
    ? text.replace('{{site_notes}}', () => notes)
    : text + '\n\n## Site notes\n\n' + notes;
  return text;
}

/** Identifies the cached prefix a run was started with: system text, tool definitions and site notes. */
export function promptHash(system: string, toolDefinitions: unknown, siteNotes: string): string {
  return createHash('sha256')
    .update(system)
    .update('\0')
    .update(JSON.stringify(toolDefinitions))
    .update('\0')
    .update(boundSiteNotes(siteNotes))
    .digest('hex');
}

const kindBrief: Record<RunKind, string> = {
  request:
    'A single request. Pull what the user asked for, then summarize what was pulled and what was not.',
  project_plan:
    "A project plan. Record the facts, then draft a plan for the user's approval. Do not extract or save sections in this run.",
  xref_expand:
    'Cross-reference triage. For the pulls named in the context, judge which cross-references matter to the project facts and queue those. You cannot ask the user.',
  fallback_nav:
    'Fallback navigation. The software could not find the page that holds the target the request names. Find the right page with site_search and open_page, then extract and save exactly that target: a whole chapter or article stays a whole chapter or article. You cannot ask the user. If a few steps do not find it, report that.',
};

/**
 * Everything that varies per run goes here, after the cached prefix: the user's words, the form
 * options, the date and any context from the app.
 */
export function firstUserMessage(
  spec: {
    kind: RunKind;
    userText: string;
    context?: Record<string, unknown>;
    options: RunRecord['options'];
  },
  now: number,
): string {
  const o = spec.options;
  const lines = [
    '<run>',
    'kind: ' + spec.kind + '. ' + kindBrief[spec.kind],
    'date: ' + new Date(now).toISOString().slice(0, 10),
    o.accountId
      ? `account_id: ${o.accountId} (the account the user chose; use it and no other)`
      : 'account_id: none chosen on the form',
    'word_document_requested: ' + (o.includeDocx ? 'yes' : 'no'),
    'force_refresh_requested: ' + (o.forceRefresh ? 'yes' : 'no'),
    // The address stays with the software: Claude is told that there is one and what is done with it.
    ...(o.sourceUrl
      ? [
          'source_page: supplied by the user. The software keeps the address; open_page and get_section try that page first for a ref of the same code that has no page of its own.',
        ]
      : []),
    '</run>',
    '<request>',
    spec.userText.trim(),
    '</request>',
  ];
  if (spec.context && Object.keys(spec.context).length)
    lines.push('<context>', JSON.stringify(spec.context, null, 1), '</context>');
  return lines.join('\n');
}
