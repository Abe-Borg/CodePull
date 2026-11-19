# 9. Show what Claude costs while the queue works, and the most it can still cost

**Status:** accepted, 19 November 2026.

## Context

A large queue (a whole code, a project plan with cross-references) runs for hours or days. The top
bar showed only the month's total. A user starting a batch had no way to know what Claude would cost
on it, or what it had cost so far, until it was over.

Most pulls never call Claude. It is asked about a pull only when the app cannot place it: once to
search the code's contents (`Workspace.findPage`, a `fallback_nav` run at the request limits), then,
if the user allowed it, once to look at the page (`Workspace.lookAtPage`). The cost of a queue is
therefore mostly zero, with an unpredictable number of bounded exceptions.

## Decision

- **Every Claude run made for a queued pull records the pull** (`agent_runs.job_id`, migration 0008).
  The queue sums runs per pull (`Job.claude`), per plan and over the open work. The plan's drafting
  runs are counted on the plan (`Plan.claude`). Runs saved before this were linked from the log line
  the search wrote when it started, and from the look's own result; a search whose log line was
  trimmed stays unlinked and still counts toward the month.
- **Live, at the grain of one reply.** Runs save their usage after every model reply and the screens
  are told; the queue's figures and the top bar move while Claude works. A spinning mark on the top
  bar says Claude is working.
- **A ceiling, not a guess, for what is still to run.** Each of the two calls stops at limits, and the
  queue never grants a search another allowance, so one pull has a ceiling: the search at the request
  limits plus one reply past the output limit, and the look at its fixed limits when it is on. The
  queue shows that ceiling times the pulls still waiting or running.
- **The input limit is checked before a request is sent**, for the search (`Limits.inputBeforeSending`,
  set for `fallback_nav` only) and for the look. A limit checked only against what was already sent
  lets the last request carry the run past it, by as much as that request's whole input. Before each
  request the run adds an upper bound on it: the last request's input, its reply, and the bytes of what
  was added since (a token is never shorter than a byte; for the look, a larger screenshot adds its
  extra pixels at one token per 750). The first request, the fixed instructions, is far below the
  smallest input limit. Requests and plans the user is watching keep the old check, so their limits
  behave as before.
- **The look at the page gained an input limit** (`VISUAL_LIMITS.inputTokens`, 100,000 in all). It
  had a step limit and an output limit per step but no bound on input, so its ceiling depended on
  screenshot sizes. The step limit is normally reached first.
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
  pull is left out of the history the projection learns from. Without a key, an available model or
  the accepted notice, the queue makes no Claude calls and says so.
- **One pull, counted once.** Two plans that ask for the same section share one queue job, and the
  job list holds it once for each plan. Sums over the queue go through `uniqueJobs`.
- **The arithmetic is shared and runs in the screens** (`src/shared/claude-cost.ts`). The main process
  sends only inputs: the model, the prices of the models the key offers, the look's limits and the
  history. Settings can then show the ceiling for limits the user is still typing.

## Why

- A ceiling is something the code enforces; an average is not. Showing both, labelled, gives the user
  the worst case they can rely on and the figure they will probably see.
- Recording the pull on the run, rather than inferring it from logs or transcripts, keeps the figures
  exact and cheap to sum, and works for any later kind of Claude call made for a pull.

## Not built

- A spending cap that stops Claude calls when a queue or a month passes an amount. The limits per run
  already bound each call; a cap across runs would be a new stop to design, with its own notice.
- Prices fetched from Anthropic. The price list stays an editable file in the app, and every figure
  says it is an estimate, not a bill.
