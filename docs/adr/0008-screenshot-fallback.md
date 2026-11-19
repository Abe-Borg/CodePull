# 8. Screenshot fallback: Claude points, the reader reads

**Status:** accepted, 19 November 2026.

## Context

The page reader finds a section by its printed heading in the page's structure. When a site's layout
changes, or a section sits on a page no catalog entry or numbering convention leads to, the reader
cannot place it and the pull stops. For unattended pulls, the owner asked for a screenshot-driven
fallback. The plan described one using Anthropic's computer-use tool, off by default, that may only
navigate; the reader, not the model, extracts the text.

## Decision

- **Off by default** (Settings → Claude → "Let Claude look at the page when CodePull cannot find a
  section on it"). Screenshots show code text, and rule 9 keeps section text from Claude unless the
  user allows it.
- When a pull stops with `not_found` or `layout_changed` and the setting is on, the queue runs it
  once per job (`Workspace.lookAtPage`, after the text-based page search for `not_found`).
- **Claude can only point.** The page is screenshotted with numbered marks drawn by app code: blue on
  links, red on whole text blocks, placed in the margin or above each block so they never cover a
  section number. Claude has five tools: `open_link(mark)`, `scroll(direction)`, `mark_start(mark)`,
  `mark_end(mark, include)`, `give_up(reason)`. None takes an address, a path or text.
- **App code checks and carries out every choice.** A link is opened only if its address passes
  `permittedAutomated`, through the paced driver, with the usual stop detection. Purchase and sign-up
  links are never offered as openable. Marks are renumbered on every screenshot.
- **The reader reads.** The two pointed-to blocks become a selection, and `captureSelection` reads it
  exactly as a capture by hand, with the same checks; a start that is not the requested section is
  refused and Claude is told why. The pull is saved with the review hint `visual_section_boundary`.
- **Bounds:** 15 steps, 4 page loads, 1,024 output tokens per step, 100,000 input tokens in all
  (checked before each request). One screenshot per request (the latest); none is written anywhere.
  The run is recorded with its cost like any Claude run, and with the job it worked for.
- A hidden window paints nothing, so while it looks the account window is shown without taking the
  focus (`ElectronViewDriver.look`) and hidden again afterwards (`stopLooking`), unless the user has
  taken it.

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
