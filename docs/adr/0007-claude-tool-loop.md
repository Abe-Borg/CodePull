# 7. Claude chooses what and where; software does the rest

**Status:** accepted. Revised on 1 December 2026 by
[decision 11](0011-chosen-for-the-user.md): the app chooses the models, effort and limits for the
user, no kind of run has a token budget, and a monthly spending limit stops every call. Where the
text below says otherwise, decision 11 stands; the section at the end lists what changed here.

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
- **A whole chapter is named as the contents print it.** On 1 December 2026 a project plan for a whole
  Wyoming IBC 2024 named every chapter by its first section ("101", "201", … "A101"), and every job
  failed: the reader finds a chapter by its printed heading. `namedChapter` (`src/sites/catalog.ts`)
  now places a chapter by its address, its printed designation (`A` for `appendix-a`), or a section
  in it: the chapter whose page printed that section, else the one its number points to (101 → 1,
  C401 → C4, A101 → A; a letter is never dropped, so A101 is never Chapter 1). `resolveTargets`
  renames such an item when the contents are known and rejects a chapter they do not list, naming
  the ones they do; the pull renames it too, after reading the contents, and the pull's note says so.
  Contents never read leave an item as given. Rejected: refusing a chapter named by a section. It is
  plain what was meant, and the owner wants the code pulled.
- **Budgets.** Steps (model calls) and working time are capped per run. At a cap the run pauses and
  asks. A run nobody is watching is stopped instead. Tokens are not capped: the owner removed the
  input and output token limits on 19 November 2026. Each call's `max_tokens` is the model's own
  output maximum as the Models API reports it (64,000 when it reports none; calls are streamed). The
  step limit is what bounds a run's size and cost, together with the byte cap on every tool result
  (`maxResultBytes`) and the 4 KB cap on site notes. A call that still reaches the model's output or
  context limit ends the run with a message to split the request. Stored settings from earlier
  versions are read without the token keys, and migration 0008 removes them.
- **One exception: the queue's own search for a page.** On 20 November 2026 the owner chose fixed
  token budgets for the `fallback_nav` run the queue starts, and only for it (`QUEUE_SEARCH_TOKENS`:
  150,000 input and 24,000 output tokens, not a setting). Its input budget is checked against each
  request before it is sent. Nobody watches that run, and with the budgets what one queued pull can
  cost has a ceiling the queue shows ([decision 9](0009-claude-cost-in-the-queue.md)). Requests and
  plans keep no token limit.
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

## Added 30 November 2026

- **A page the user gave.** A "Source page address" typed with a plain-language request never
  reached a service, while the opening message said it had been applied. It now travels in the
  run's call options, stays with the software, and is tried first by `open_page`, `get_section` and
  a queued pull for a ref of the same code that has no page of its own. The opening message says
  only that there is one.
- **A unit keeps its scope.** A queued job for a whole chapter or article was described to Claude
  as "§ N" and `get_section` forced scope `section`, so the pull could never equal the job's key.
  The search text names the unit and its scope, and naming a ref's own section keeps the ref's
  scope.
- **A re-plan keeps the user's items.** `plan_pulls` deleted every item of the draft. Items the user
  added and cross-references they ticked are carried over after Claude's own, with their ticks, up
  to the most a plan may hold; the result says how many. A title the user typed is kept as well.
  The software tells an edited title from an untouched one by the title Claude last gave the plan,
  which `plan_pulls` records in `projects.name` on every draft: only a title that differs from it
  is the user's. An untouched one takes Claude's new title, because the corrections may have
  changed what the project is. Rejected: always keeping the old title, which would freeze Claude's
  first guess, and asking Claude to keep it, which leaves a rule about the user's text to a model.
- **Facts survive a restart.** A plan run's facts and plan lived in memory only, so a run answered
  after a restart drafted a plan with none. They are kept in `settings` under `run_facts:<run id>`
  until the run ends.
- **A save the library refuses is a stop.** `save_pull` reports a capture with far less text than
  the saved pull as `blocked` with its reason, not as a fault inside the app.
- **`render_document` has no default for the adopting-agency table.** Left out, the saved documents
  stay as they are.

## Changed 1 December 2026 ([decision 11](0011-chosen-for-the-user.md))

- **Models are still discovered, and now chosen for the user.** The user no longer picks: an empty
  setting means automatic, the first model in `assets/models.default.json` the key offers, worked
  out when it is used (`resolveModel`). Both roles prefer an Opus. A pick by hand still wins.
- **Effort.** High for requests and the queue's search, xhigh for plans, fitted to the levels the
  model reports (`effortFor`).
- **Budgets.** Defaults are 40 steps for a request and 60 for a plan, a plan of up to 60 items, and
  60 minutes of working time before a run pauses to ask.
- **The exception is gone.** The queue's search for a page has no token budget
  (`QUEUE_SEARCH_TOKENS` was removed) and 24 steps of its own (`QUEUE_SEARCH_STEPS`), which no
  setting changes.
- **Tool results** are capped at 8 to 64 KB, so a code list or a long outline arrives whole.
- **The month's spending limit** is read before a run starts and before every call
  (`RuntimeDeps.spend`). Reached, the run suspends with a `budget` question and sends nothing until
  the user has raised the limit and chosen Continue.
