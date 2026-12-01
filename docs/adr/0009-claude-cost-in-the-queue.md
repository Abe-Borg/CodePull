# 9. Show what Claude costs while the queue works, and the most it can still cost

**Status:** accepted, 19 November 2026. Revised on 20 November 2026, when the request token limits
were removed ([decision 7](0007-claude-tool-loop.md)): the queue's own calls keep fixed budgets.
**Partly superseded on 1 December 2026** by [decision 11](0011-chosen-for-the-user.md): the owner
removed the queue's token budgets too, so one pull no longer has a ceiling, and a monthly spending
limit bounds all of Claude's work instead. The section at the end lists what still holds.

## Context

A large queue (a whole code, a project plan with cross-references) runs for hours or days. The top
bar showed only the month's total. A user starting a batch had no way to know what Claude would cost
on it, or what it had cost so far, until it was over.

Most pulls never call Claude. It is asked about a pull only when the app cannot place it: once to
search the code's contents (`Workspace.findPage`, a `fallback_nav` run), then, if the user allowed
it, once to look at the page (`Workspace.lookAtPage`). The cost of a queue is therefore mostly zero,
with an unpredictable number of exceptions.

Requests and plans have no token limit: the owner removed them on 19 November 2026, and a run is
bounded only by its steps and working time. With the model's whole output allowed on every step and
no bound on input but the context window, the worst case for one queued pull was roughly $90 with
Claude Sonnet 5.5: a figure that bounds nothing in practice.

## Decision

- **Fixed token budgets for the queue's own calls, and only for them.** The owner's choice on
  20 November 2026. The search has `QUEUE_SEARCH_TOKENS` (150,000 input and 24,000 output tokens in
  all; `Limits.tokens`, set only for `fallback_nav`). The look has `VISUAL_LIMITS.inputTokens`
  (100,000) and its existing limit of 15 steps of at most 16,000 output tokens. Neither is a
  setting. A search that reaches its budget stops like one at its step limit: nobody is watching, so
  it is stopped instead of asking, and the pull stops for the user as not found. Requests and plans
  keep no token limit.
- **Every Claude run made for a queued pull records the pull** (`agent_runs.job_id`, migration 0009).
  The queue sums runs per pull (`Job.claude`), per plan and over the open work. The plan's drafting
  runs are counted on the plan (`Plan.claude`). Runs saved before this were linked from the log line
  the search wrote when it started, and from the look's own result; a search whose log line was
  trimmed stays unlinked and still counts toward the month.
- **Live, at the grain of one reply.** Runs save their usage after every model reply and the screens
  are told; the queue's figures and the top bar move while Claude works. A spinning mark on the top
  bar says Claude is working.
- **A ceiling, not a guess, for what is still to run.** Each of the two calls stops at its budget, and
  the queue never grants a search another allowance, so one pull has a ceiling: the search's budgets
  plus one whole reply past its output budget (a reply may ask for the model's whole output), and the
  look's budgets when it is on. The queue shows that ceiling times the pulls still waiting or running.
  With Claude Sonnet 5.5 at the listed prices that is about $1.90 for the search and $2.65 for the
  look.
- **The input budget is checked before a request is sent**, for the search and for the look. A
  budget checked only against what was already sent lets the last request carry the run past it, by
  as much as that request's whole input. Before each request the run adds an upper bound on it: the
  last request's input, its reply, and the bytes of what was added since (a token is never shorter
  than a byte; for the look, a larger screenshot adds its extra pixels at one token per 750). The
  first request, the fixed instructions, is far below the budget.
- **The look at the page gained an input limit** (`VISUAL_LIMITS.inputTokens`, 100,000 in all). It
  had a step limit and an output limit per step but no bound on input, so its ceiling depended on
  screenshot sizes and on the reasoning it sends back. The step limit is normally reached first.
- **Every input token is priced at the dearest input rate** (a cache write) in the ceiling: a request
  that misses the cache is billed that way. Most of a search's input is a cache read at a twentieth of
  that or less, so the ceiling errs high, never low.
- **A projection beside the ceiling.** The pulls still to run times what Claude cost per pull over the
  last 200 finished pulls (`Store.claudeHistory`), shown once at least 10 have finished, and never
  above the ceiling.
- **Unknown is not zero.** A model with no entry in `assets/pricing.json` shows its amounts as
  unknown, with tokens still counted. A recorded run that used tokens and was costed at nothing ran on
  such a model (`estimateCost` prices it at 0): its tokens are counted as unpriced
  (`ClaudeSpend.unpricedTokens`), what was spent shows as unknown or "over" the priced part, and its
  pull is left out of the history the projection learns from. Without a key or an available model,
  the queue makes no Claude calls and says so.
- **One pull, counted once.** Two plans that ask for the same section share one queue job, and the
  job list holds it once for each plan. Sums over the queue go through `uniqueJobs`.
- **The arithmetic is shared and runs in the screens** (`src/shared/claude-cost.ts`). The main process
  sends only inputs: the model, the prices of the models the key offers, the search's and the look's
  budgets with what one request may ask for, and the history. Settings can then show the ceiling for
  a model the user has chosen but not saved.

## Why

- A ceiling is something the code enforces; an average is not. Without budgets on the queue's own
  calls the only true ceiling was too large to mean anything; with them it is a few dollars a pull,
  and the user's own requests keep working without a token limit. Showing both, labelled, gives the user
  the worst case they can rely on and the figure they will probably see.
- Recording the pull on the run, rather than inferring it from logs or transcripts, keeps the figures
  exact and cheap to sum, and works for any later kind of Claude call made for a pull.

## Not built

- A spending cap that stops Claude calls when a queue or a month passes an amount. The budgets per
  call already bound each pull; a cap across runs would be a new stop to design, with its own notice.
- Prices fetched from Anthropic. The price list stays an editable file in the app, and every figure
  says it is an estimate, not a bill.

## Changed 1 December 2026 ([decision 11](0011-chosen-for-the-user.md))

Gone:

- The fixed token budgets (`QUEUE_SEARCH_TOKENS`, `VISUAL_LIMITS.inputTokens` and the look's output
  cap), and with them the check of each request's input against a budget.
- The ceiling for one pull (`pullCeiling`, `runCeiling`), "At most for the rest" on the queue and on
  a plan, and the line under the limits in Settings. Without budgets the only true ceiling for one
  pull is the context window times the steps, which bounds nothing in practice.

In their place, the month's spending limit (`Settings.spendLimitUsd`): the queue's third figure is
**Left under your limit**, the limit less the month's estimate (`leftUnderLimit`). That is a ceiling
the code enforces, for all of Claude's work and not only the queue's.

Still as decided here:

- Every Claude run made for a queued pull records the pull, and figures are live at the grain of one
  reply.
- The projection from the last 200 finished pulls (`likelyFor`), shown once 10 have finished. It is
  no longer capped by a ceiling, there being none.
- Unknown is not zero, and one pull is counted once.
- The arithmetic is shared and runs in the screens.

"Not built: a spending cap" no longer holds: it is built, as a cap for the month.
