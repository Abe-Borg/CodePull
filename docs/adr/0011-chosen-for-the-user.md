# 11. CodePull chooses the settings; the user sets one spending limit

**Status:** accepted, 1 December 2026. The owner's decision. It revises decisions
[7](0007-claude-tool-loop.md), [8](0008-screenshot-fallback.md) and
[9](0009-claude-cost-in-the-queue.md), and rule 9 in `CLAUDE.md`.

## Context

Settings asked the user to choose: a model for requests and one for plans, how much of a page Claude
may see, whether Claude may look at a page, step limits, pacing, library housekeeping. A user who
only wanted to pull sections had to read a page of controls first, and the defaults were cautious
ones: a mid-tier model for requests, small step limits that paused work to ask, and token budgets on
the queue's own calls that could end a search or a look before it had found anything.

The owner asked for the opposite. The user should have nothing to choose. The app should be
well resourced and should work: an Opus for both roles, appropriate thinking, no limits on what
Claude may read or write. Cost matters less than working, without being wasteful. Nothing that
exists should be removed, only hidden. And one money control should remain, set by the user, that
stops everything when it is reached.

## Decision

### Settings are chosen, and hidden

- **Settings opens short.** The API key, a line saying which model is in use, the monthly spending
  limit, the month's usage, and About. Everything else is behind **Show advanced settings**, with
  the values the app chose. Nothing was removed from the screens or the code. The choice to show the
  advanced part is remembered on the computer (`src/ui/advanced.ts`, `localStorage`).
- **A refused value is never refused out of sight.** Saving with a value outside its limits in the
  hidden part shows that part.
- **Links to a hidden setting open it** (pacing, from the queue and the home screen).

### What was chosen

| Setting | Before | Now |
|---|---|---|
| Model for requests, and the queue's search and look | Claude Sonnet 5.5 | Automatic: the first Opus the key offers |
| Model for project plans | Claude Opus 5.5 | Automatic: the same |
| Effort: requests and the queue's search | medium | high |
| Effort: project plans | high | xhigh |
| Effort: each step of a look at a page | low | medium |
| Steps for one request | 14 (2 to 40) | 40 (2 to 200) |
| Steps for one project plan | 24 (2 to 60) | 60 (2 to 200) |
| Largest plan Claude may draft | 30 | 60, the software's own maximum |
| Working time before a run pauses to ask | 15 minutes | 60 minutes |
| The queue's search for a page | request steps; 150,000 input and 24,000 output tokens | 24 steps of its own; no token budget |
| A look at a page | 15 steps; 16,000 output tokens a step; 100,000 input tokens | 40 steps; the model's whole output a step; no input budget |
| Tool result size caps | 1 to 8 KB | 8 to 64 KB; a contents search returns 25 hits, not 10 |
| Let Claude look at the page | off | on |
| Monthly spending limit | none | $200 |

Left as they were: pacing (rule 10 is what keeps an account in good standing; "powerful" does not
mean more page loads), text sharing at Outlines (rule 9: no section text by default), the page
loads one look may make (4), the three-tool-errors stop, and the library and pulling switches.

- **Automatic models.** An empty `Settings.model` or `plannerModel` means automatic: the first model
  in `assets/models.default.json` `roles.<role>.prefer` that the key offers, worked out when it is
  used (`resolveModel`). Nothing writes a model ID into the user's settings any more; `setModels`
  only puts a hand-picked model the key stopped offering back to automatic. A later version that
  ships a newer preference moves every install that is on automatic, and none that picked by hand.
  Model IDs still live only in the asset file, never in `src`.
- **Effort is per kind of work and fitted to the model.** The Models API reports which levels a
  model offers (`Model.efforts`). `effortFor` sends the highest offered level that is not above the
  one wanted, and nothing to a model without the control. A model list saved before levels were
  recorded is read as offering low, medium and high, and is read once more from Anthropic before the
  next request that is about to call it anyway (`Workspace.freshenModels`, once per start).
  Effort is not a setting: it lives in `assets/models.default.json`.
- **No token limit anywhere.** The queue's search lost `QUEUE_SEARCH_TOKENS`, and the look lost its
  per-step output cap and its input budget. Every call asks for the model's own output maximum.
  What remains stops a run that goes in circles, and none of it is a token limit: steps, working
  time, three failed tool calls in a row, and for the look its page loads.
- **The queue's search has its own step limit** (`QUEUE_SEARCH_STEPS`, 24, not a setting). It used
  to follow the request step limit. Nobody watches it and each step may spend one of the account's
  paced page loads, so raising the request limit to 40 must not also let a failing search spend 40
  page loads.
- **Larger tool results.** The caps were small enough to cut a jurisdiction's list of codes or a
  long section's outline, which Claude checks subsections against. They still exist, as a bound on
  what one page's worth of untrusted titles can add to a request.

### An install that already exists

Preferences are stored whole, so new defaults alone would never reach an existing install. Migration
0011 moves it once: both models to automatic (the app cannot tell a model it picked from one the
user picked, so a pick by hand is reset too, and the README says so); a step limit or plan size
that still equals the earlier default is taken out, so the new default applies, while a value
changed by hand stays; and a stored `visualFallback: false` is taken out, because off was the
earlier default and not a choice. Nothing else is touched.

### The screenshot fallback is on by default

Rule 9 said the fallback is off by default, because screenshots show code text. The owner changed
that: it is the setting that most decides whether a pull the reader cannot place still succeeds
without the user, and everything saved that way is marked Needs review. It is still a setting, the
user can turn it off, and what it can do is unchanged: Claude points at numbered marks, app code
checks every choice, and the reader reads the text. Settings, the README and the user guide say
that screenshots of code text go to Anthropic while it is on.

### One spending limit, and it is a kill switch

- **`Settings.spendLimitUsd`**: whole US dollars for one calendar month, 0 to 100,000, $200 by
  default, 0 for no limit. It is the one value on the short Settings page.
- **What it counts.** The estimated cost of every reply recorded in the calendar month (UTC), from
  `claude_months` (`Store.monthSpend`; migration 0012): the same figure the top bar shows. A run
  saves its usage after every reply, and `runs.save` adds what the save added to the month it is
  recorded in. Counting a run by the month it began, as the top bar did until now, would have let a
  run paused in one month and continued in the next go on uncounted. Runs recorded before the table
  count in the month they began.
- **Where it is checked: before every call to Claude, in both loops.** `runtime.ts` reads
  `deps.spend()` before a run starts and before each model call, a call sent again after a reply
  that could not be read included; what the interrupted reply had cost is saved first, so the
  check sees it. `visual.ts` reads it before each step. While it is reached nothing is sent, by any
  kind of work.
- **What happens to work in hand.** A tool-loop run suspends with a `budget` question whose text is
  the stop message. Continue checks again: still reached, it asks again and sends nothing; raised,
  the run goes on and no step allowance is used up (`Header.spendStop`). A run nobody watches is
  stopped, as at any limit. A new request is refused with the same message
  (`Workspace.startRun` and `Runtime.start`). A look ends as a give-up with it.
- **The queue.** `Workspace.findPage` and `lookAtPage` do not start past the limit, and the
  scheduler (`claudeStopped`) says so on the pull and leaves the job's `searched` and `looked`
  marks unset, also when the limit was reached while Claude worked, so Retry asks Claude once the
  limit is raised. Pulls that need no help from Claude are not affected: they cost nothing.
- **Shown everywhere it matters.** `State.claude.spend` (`monthUsd`, `limitUsd`, `reached`); the top
  bar, the queue's cost panel, the New request screen, the plan bar and Settings say Claude is
  stopped, with the same words (`spendStopMessage`).
- **It replaces the ceiling.** With no token budgets a pull has no ceiling of its own, so the
  queue's "At most for the rest" and the Settings line under the limits are gone. The panel shows
  what was spent, what the rest will likely cost, and what is left under the limit, which is the
  most Claude can still cost this month.

## What the limit does not do

- **It can be passed by one call.** It is checked before a call, not during one. With several
  accounts working, each call in flight when the limit is reached finishes. A reply may use the
  model's whole output, so the overshoot is bounded by a few replies, not by a figure.
- **It is an estimate.** Costs come from `assets/pricing.json`. A model with no price there costs
  nothing by this count, so the limit cannot stop work on it. Every model the app chooses by itself
  is priced, and a test keeps it so; a model picked by hand may not be.
- **It is not Anthropic's limit.** A workspace spend limit in the Anthropic Console is the hard one.
  This one stops the app from calling.
- **Deleting all content does not reset it.** `claude_months` is not content.

## Why

- A value nobody has to choose is a value nobody gets wrong. The settings stay for the user who has
  a reason, and the advanced part says the values work as they are.
- The token budgets on the queue's calls were the limits most likely to end work that was going
  well. The search's input budget counted every token of every request, cached or not, and a search
  resends its whole conversation with each step, so the budget could run out before the steps did.
  Steps and time stop a run that is stuck without stopping one that is working.
- One figure in dollars is a limit a user can reason about, and it covers every kind of call. A
  ceiling per pull covered only the queue's calls and was a number of tokens times a price.
- Automatic keeps "models are discovered, not hard-coded" true while giving every user the model the
  owner chose, and lets a later version move them all with one line in an asset file.

## Considered

- **Web search and web fetch for Claude.** Not added. Web fetch takes addresses, which rule 9 keeps
  from Claude, and could load the code site outside the paced driver (rules 10 and 11). Web search
  would send queries built from project notes to a search provider and bring untrusted web text
  into a run, for little gain: what is adopted and where a section is printed are answered by the
  site's own catalog and contents, which Claude already has tools for. Letting those tools return
  whole lists helps more.
- **Compaction or context editing during a run.** Not added. Current models hold a million tokens,
  tool results are capped, and steps are capped; a run would need hundreds of continued steps to
  fill that. If a run ever ends at the context limit, this is the next thing to add.
- **Stopping the whole queue at the limit.** Not done. A pull that needs no help from Claude costs
  nothing, and stopping it would make the limit cost the user their unattended pulls for no saving.
- **A re-pick of the models on upgrade instead of automatic.** It would have written a model ID into
  each install's settings again, and the next change of preference would have needed another
  migration.
- **Keeping a per-pull ceiling beside the limit.** That needs token budgets on the queue's calls,
  which is what the owner asked to remove.
