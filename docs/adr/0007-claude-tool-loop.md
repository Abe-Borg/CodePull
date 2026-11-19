# 7. Claude chooses what and where; software does the rest

**Status:** accepted

## Decision

Claude runs in a tool loop owned by the app (`src/agent/runtime.ts`), with tools that return opaque
refs. It never receives an address, a cookie or, by default, a line of code text.

## Details

- **Models are discovered, not hard-coded.** The app lists the models the user's key can call and the
  user picks one for requests and one for planning. `assets/models.default.json` holds only first
  preferences for a fresh install. `assets/pricing.json` is an editable estimate, not a bill.
- **Sixteen tools**, grouped by what they touch: the library (`search_library`, `read_excerpt`,
  `list_xrefs`), the catalog (`list_accounts`, `list_site_codes`, `resolve_code`), the browser
  (`open_page`, `site_search`, `get_section`), documents (`verify`, `render_document`, `save_pull`) and
  planning (`ask_user`, `record_project_facts`, `plan_pulls`, `enqueue`). Each kind of run is allowed
  only the tools it needs.
- **Text sharing has three levels.** `none`: markers and counts only. `outline` (default): headings
  too. `excerpts`: `read_excerpt` may return a bounded passage from a pull already in the library.
- **A plan is a draft.** `plan_pulls` validates every item against the catalog and returns the ones it
  rejects. `enqueue` refuses a plan the user has not approved.
- **Budgets.** Turns, input tokens, output tokens and working time are capped per run. At a cap the run
  pauses and asks. A run nobody is watching is stopped instead. Because the queue's own search for a
  page is such a run, what it can cost has a ceiling the queue shows
  ([decision 9](0009-claude-cost-in-the-queue.md)).
- **Transcripts are append-only.** Reasoning blocks are sent back unchanged, as the API requires. When
  the prompt or tools change under a stored run, its earlier reasoning is dropped once.
- **Refusals.** For model families that support it, the request opts into Anthropic's server-side
  fallback. Otherwise a refusal ends the run with a plain message.
- **Requests that need no model get none.** A section number with a code, or a pasted viewer address,
  is resolved locally.

## Why

- The model's strengths are understanding a request and knowing which sections matter to a project.
  Its weakness is exact recall. The split uses the first and removes any reliance on the second.
- Refs instead of addresses make "go to this URL" injection from page text ineffective: there is no
  tool that accepts one.
- Discovering models at run time means a new model works the day the key can see it.

## Not built

Model triage of cross-references, described as optional in the plan. The queue follows
cross-references by rule, within the plan's caps.

The screenshot fallback for pages the reader cannot handle is a separate, bounded loop with its own
pointing tools: see [decision 8](0008-screenshot-fallback.md).
