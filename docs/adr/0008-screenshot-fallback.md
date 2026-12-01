# 8. Screenshot fallback: Claude points, the reader reads

**Status:** accepted, 19 November 2026. Requests revised the same day for models that refuse a forced
tool choice and always think (see "Requests to current models"). Revised on 1 December 2026 by
[decision 11](0011-chosen-for-the-user.md): the fallback is **on by default**, it has no token
limits, and it stops at the month's spending limit. Where the text below says otherwise, decision 11
stands; the section at the end lists what changed here.

## Context

The page reader finds a section by its printed heading in the page's structure. When a site's layout
changes, or a section sits on a page no catalog entry or numbering convention leads to, the reader
cannot place it and the pull stops. For unattended pulls, the owner asked for a screenshot-driven
fallback. The plan described one using Anthropic's computer-use tool, off by default, that may only
navigate; the reader, not the model, extracts the text.

## Decision

- **Off by default** until 1 December 2026, and on by default since (see the end) (Settings → Claude → "Let Claude look at the page when CodePull cannot find a
  section on it"). Screenshots show code text, and rule 9 keeps section text from Claude unless the
  user allows it.
- When a pull stops with `not_found` or `layout_changed` and the setting is on, the queue runs it
  once per job (`Workspace.lookAtPage`, after the text-based page search for `not_found`).
- **Claude can only point.** The page is screenshotted with numbered marks drawn by app code: blue on
  links, red on whole text blocks, placed in the margin or above each block so they never cover a
  section number. Claude has five tools: `open_link(mark)`, `scroll(direction)`, `mark_start(mark)`,
  `mark_end(mark, include)`, `give_up(reason)`. None takes an address, a path or text. They are
  strict tools, and every choice is parsed with zod before app code acts on it.
- **App code checks and carries out every choice.** A link is opened only if its address passes
  `permittedAutomated`, through the paced driver, with the usual stop detection. Purchase and sign-up
  links are never offered as openable. Marks are renumbered on every screenshot.
- **The reader reads.** The two pointed-to blocks become a selection, and `captureSelection` reads it
  exactly as a capture by hand, with the same checks; a start that is not the requested section is
  refused and Claude is told why. The pull is saved with the review hint `visual_section_boundary`.
- **Bounds:** 15 steps, 4 page loads, at most 16,000 output tokens per step, thinking included (the
  model's own output cap from the Models API when that is lower), and 100,000 input tokens in all,
  checked against each request before it is sent. One screenshot per request (the latest); none is
  written anywhere. The run is recorded with its cost like any Claude run, and with the job it worked
  for.
- A hidden window paints nothing, so while it looks the account window is shown without taking the
  focus (`ElectronViewDriver.look`) and hidden again afterwards (`stopLooking`), unless the user has
  taken it.

## Requests to current models

The default models, Claude Sonnet 5.5 for requests and Claude Opus 5.5 for plans, changed three things
the first version of this loop relied on.

- **No forced tool choice.** Claude Opus 5.5, Claude Sonnet 5.5 and Claude Fable 5.1 and 5.2 answer
  `tool_choice: {type: "any"}` or `{type: "tool"}` with HTTP 400. Each step sends
  `tool_choice: {type: "auto", disable_parallel_tool_use: true}`: at most one call. The system prompt
  asks for exactly one of the five tools on every turn. A reply without a tool call ends the look as
  a give-up ("Claude did not point at anything."), as before.
- **Strict tools.** Each tool has `strict: true`, so its arguments always fit its schema. Strict
  schemas need `additionalProperties: false` and `required`, and allow no numeric or length bounds, so
  `minimum` and `maxLength` were removed. App code already checked them: a mark must be a number on
  the current screenshot, and the give-up reason is cut to 200 characters. `strict` is left off only
  for a model whose Models API entry says it does not support structured outputs.
- **Thinking cannot be turned off.** Claude Opus 5.5 rejects `thinking: {type: "disabled"}` at every
  effort, and Claude Sonnet 5.5 rejects it too. Thinking counts against `max_tokens`, so a 1,024-token
  step could end in thinking before the tool call. A step may now use 16,000 tokens. With the effort
  control reported by the Models API, a step asks for `output_config: {effort: "low"}` so it stays
  quick. A step that stops at its output limit (`stop_reason: "max_tokens"`) ends the look with a
  give-up that names the limit. A tool call in such a reply may be cut off and is never carried out.

### Reasoning and the one-screenshot rule

Claude's whole reply, thinking blocks included, goes back unchanged in the next request. Current
models tie each thinking block to everything before it in the conversation. For accounts created on
or after 31 August 2026, a request is refused when it replays a thinking block whose earlier history
was edited.

Replacing an earlier screenshot with the line "[An earlier screenshot.]" edits that user turn, so it
would invalidate every thinking block after it. The loop therefore leaves out the thinking from every
assistant turn before the newest screenshot (`outgoing` in `src/agent/visual.ts`). That is always a
leading run of the conversation's thinking, which the check allows. Between screenshots each request
is the one before it with turns appended. In practice, reasoning carries across steps that did not
change the page, such as a refused choice, and starts again with each new screenshot.

Considered: send every screenshot again on every request. The history would then never be edited, all
reasoning would carry over and the prompt cache would work. It was not chosen, because it would end
the one-screenshot-per-request rule and send each screenshot of code text up to 15 times. It remains
an option if reasoning across screenshots proves to matter.

Not done: the server-side fallback on a classifier refusal (`fallbacks`), which the main tool loop
uses. A refusal here still ends the look with "Claude declined to look at this page."

## Why not the computer-use tool

The computer-use tool works in screen coordinates and can type. A click at a coordinate cannot be
checked before it happens: it could land on a purchase button or a sign-out link, and typing could
reach a field. Numbered marks let app code know exactly which element each choice means, check it,
and refuse it, and the reader keeps its role as the only source of text (rule 1).

## Consequences

- A section found this way needs a person to compare its start and end with the page: it is marked
  Needs review with a note.
- Text on the page can try to instruct Claude. The worst it can achieve is a wrong choice among the
  checked ones: opening another code or chapter page, or a wrong boundary, which the reader's checks
  or the review catch. The synthetic test page carries such an instruction.
- Cost: a few image requests per stopped pull, counted in the month's total and shown on the pull. The
  bounds give it a ceiling the queue shows ([decision 9](0009-claude-cost-in-the-queue.md)).
- Added 30 November 2026. The look is not started for a whole chapter (`cannotLook`): its start and
  its end are further apart than the 15 steps of one look, so every such look ran to its limit and
  gave up, at a cost. The queue does not ask, no run is recorded, and the pull says to capture the
  chapter by hand or pull its sections. For an article or a subsection Claude is told what the unit
  is and where one starts and ends. A section saved by a look records the adapter version and
  follows the adopting-agency table setting; one with far less text than the saved pull is refused
  as the queue's own would be.

## Changed 1 December 2026 ([decision 11](0011-chosen-for-the-user.md))

- **On by default.** The owner's decision, and a change to rule 9. It is still a setting
  (Settings → Show advanced settings), the user can turn it off, and an install that had it off as
  the earlier default is moved to on once. What Claude can do is unchanged: it points, app code
  checks, the reader reads.
- **Bounds:** 40 steps and 4 page loads. No output cap per step (each asks for the model's own
  output maximum, 64,000 when unknown) and no input budget. The month's spending limit is read
  before every step (`VisualDeps.spend`); reached, the look ends as a give-up with the stop message.
- **Effort:** medium, from `assets/models.default.json` (`look.effort`), fitted to the model and
  passed in by the workspace (`VisualDeps.effort`). The model in use is the one for requests, now an
  Opus by default.
- A step that ends at `max_tokens` is still a give-up; its message no longer names a figure.
- A whole chapter is still not looked for (`cannotLook`): 40 steps do not reach across one either.
