# 12. Diagnostics show what each run did

**Status:** accepted, 1 December 2026. Asked for by the owner: the diagnostics must capture a lot of
what happens during a run, as long as it is useful. It extends the activity log of
[decision 1](0001-desktop-shell.md) and keeps rules 4, 5 and 9 in `CLAUDE.md`.

## Context

The export held the app's versions, the settings, the queue's states and the last 5,000 lines of
the activity log. The log said how a pull ended, and measured a few things on the page well
(`page.scrolled`, `page.pictures`, `extract.section`, `page.requests_failed`). It did not say what
happened during a run, and each live problem so far needed a new log line before it could be
diagnosed:

- three chapters failed check V2 on 30 November, and "could not be diagnosed from an export of the
  diagnostics" ([decision 3](0003-documents.md#what-a-failed-check-reports));
- chapters scrolled behind other windows on 1 December were found from `page.scrolled`, which had
  been added for another question ([decision 2](0002-reading-the-page.md)).

What was missing:

- **When anything started.** No line marked a pull's start or its stages, and the export left out
  the times the database holds. How long a chapter took, and whether that time was pacing, the site,
  scrolling or making the documents, could not be told.
- **Saved pulls.** A pull's end line held its page-load count only. Why one needed review was in the
  database, not the export.
- **Claude.** The export had a start line for the queue's search and the look's outcome. Nothing
  said which model ran, how many steps, which tools it called or which failed, why it ended, or what
  it cost. Requests and plans logged nothing.
- **Page loads.** The browser driver logged nothing: not the address, the status, the wait for
  pacing, the load's time, a failed load's error, a refused address or a crashed page.
- **Silent returns to the queue.** A pause, a site-wide stop, the user's window, the page-load
  limit, a cancel and a search cut short sent a pull back without a line. A stalled overnight run
  could not say why.
- **The app itself.** No line marked a start, a version change or a stop. An uncaught error in the
  main process or the screens, or a Chromium process that died, left nothing. The README asked the
  user to copy a screen's error by hand.
- **A whole run.** Nothing summed a plan up.

## Decision

### The log records a run's timeline, in codes, counts and times

- **A pull** logs `job.started` (plan, attempt, scope), `job.stage` at each change of stage with
  the time spent in the one before, and one line for however the run ended: `job.complete`,
  `job.blocked`, `job.error`, `job.reserved`, `job.chapter_deleted`, `job.requeued` (with `why`: `halted`,
  `taken_by_user`, `page_limit`, `search_cut_short`, `look_cut_short`, `sign_in_cut_short`,
  `signed_in_again`, `interrupted`, `closing`) or `job.stopped` (cancelled). Each carries `ms` and
  `stages`, the milliseconds of each stage, Claude's search, Claude's look and a sign-in included
  (`RunClock` in `src/queue/scheduler.ts`). A pull reused from the library logs `job.reused`. A
  blocked pull names what the page came to before Claude was asked (`after`), and whether Claude
  searched or looked. A fault the app does not know logs where it was thrown.
- **A page load** logs `page.load`: the address as host and path (`loggedAddress`, never a query or
  a fragment), the status, `pacedMs` (the wait for its turn), `loadMs`, where it landed if
  elsewhere, and for a failed load Chromium's error code and name. The paced driver writes it, so
  every automated load is logged, Claude's and sign-in's included. The workspace adds the job the
  account is working on and its stage (`Scheduler.jobFor`), so a load made in Claude's search is
  counted as Claude's time. The driver also logs `page.failed`, `page.refused`, `page.gone` (a
  renderer that died, with its reason), `page.unresponsive` and `page.preload_failed`.
- **The pull service** logs the chapter pages it chose (`candidates`: addresses and how sure each
  was) and each that did not print the section (`section_not_on_page`). The site module logs the
  figures it captured (`page.figures`) and the review pictures of flagged blocks
  (`page.review_pictures`), each with how many and how long. What the reader returns is unchanged,
  so `ADAPTER_VERSION` stays.
- **A saved pull**, from any path, logs `pull.saved` (`Library.onSaved`): what its checks came to
  (`verifySummary`: status, failed and skipped checks, warning codes with counts and block IDs,
  heuristic names, stats, tables scaled or set landscape), how long the documents took, and whether
  it replaced a pull and changed its text.
- **A Claude run** logs `run.started`, `run.working` (model, effort, step allowance), `run.call` for
  each model call (time, stop reason, the model that answered, tokens, the tools it called),
  `run.call_failed` (attempt, kind, HTTP status), `run.tool` for each tool (ok, error code, time),
  `run.waiting` and `run.ended` (`reason`: `finished`, `refusal`, `max_tokens`, `tool_errors`,
  `spend_limit`, `api_error`, `stopped` and the rest; steps, working time, tokens, cost, tools
  called and their error codes, from the transcript by `toolTally`). The screenshot fallback logs
  `look.step` (time, the pointing tool, what came of it as a code) and ends with its cost and a
  `VisualGiveUp` code.
- **The app** logs `app.started` (versions, the version it was updated from, the database steps
  applied, pulls a crash interrupted: `Store.opened`), `app.stopping`, `app.error` for an uncaught
  error or an unhandled rejection in the main process, `app.process.gone` for a Chromium process
  that died, `app.screens.gone` and `app.screens.unresponsive`. `uncaughtExceptionMonitor` only
  watches, so what an uncaught error does is unchanged.
- **The screens** send what `ScreenGuard` caught, and errors nothing caught, through a new bridge
  operation, `reportProblem`. The main process checks it with zod and logs `screens.error`: the
  screen, the error's kind, its message and where it was thrown. One line a minute for each message
  and a hundred in a session, so a screen that fails on every frame does not fill the log.

Levels mean something: `warn` for a stop or a fault the app knows, `error` for a fault it does not.

### What a line may hold

Codes, counts, durations, IDs, section numbers, block IDs, versions, and addresses as host and path.
Never code text, what the user typed, what Claude wrote, what a tool returned, a password, a key or
an account's name. Two new paths could have carried text, and are closed:

- **An engine's own messages.** A JSON parse error repeats the start of what it could not read.
  `quietMessage` leaves out quoted text from every error message the log keeps.
- **Stack traces.** On Windows the folder the app is installed in holds the user's name.
  `framesOf` keeps each frame from the app's own folders on (`dist/queue/scheduler.js:412:19`).

`redact` still runs on every line, as before.

### The export is built from the log and the database, and summarized

`diagnosticsFiles` (`src/main/diagnostics.ts`) reads the store and returns the files; the workspace
zips them. It is pure apart from the store, so the tests build an export without a window.

- `SUMMARY.md`: each plan, newest first, named from what it pulls (never its title, which the user
  typed), with every pull: its outcome, the time it worked and where that went (pacing, loading,
  scrolling, pictures, checking, Claude, the rest, which add up to the whole: `breakdown`), its page loads and
  the codes that explain it. Then why pulls needed review, the slowest pulls, Claude's runs and
  every kind of problem logged. A run with no end line, still working at the export or cut off by
  a crash, is timed up to the export or to the app's next start, and its notes say which: its page
  loads are never counted without its time.
- `runs.json`, `queue.json` (now with when each pull was queued, started and finished), `pulls.json`,
  `claude.json`, `problems.json`, `environment.json` (now with uptime, the version updated from,
  each account's state and pacing, counts) and `logs.jsonl`: every retained line, oldest first,
  with its data as an object.
- `README.txt` says what each file is.

## Consequences

- The next live problem should be diagnosable from the first export, without a new log line first.
- A pull writes a few more lines: its start, two stage changes, its candidates, one per page load
  and its save, about a dozen in all. The log keeps 20,000 lines, well over a thousand pulls.
- `Delete all content` still empties the log. The `app_version` setting, kept to tell an update
  from a start, is not content.
- `test/diagnostics.test.ts` runs the queue on a real store and library, exports, and checks every
  file for invented code text, the plan's title and the account's name. The app check
  (`test/automation.electron.cjs`) exports after a whole code and checks each chapter's outcome and
  time; the screens check (`test/review-renderer.electron.cjs`) checks a screen's error reaches the
  log once.
