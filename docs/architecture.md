# CodePull architecture

CodePull is one desktop program. Its main process owns everything that matters: the database, the
library on disk, the account browser windows, the queue, and every call to Claude. The screens are a
separate, sandboxed page that can only ask the main process for named operations.

```
┌──────────────────────────── Electron main process ────────────────────────────┐
│                                                                               │
│  Workspace (src/main/workspace.ts) ── the only thing the screens can call     │
│     │                                                                         │
│     ├─ Claude tool loop (src/agent)        decides WHAT and WHERE             │
│     │      └─ agent services (src/main/agent-services.ts)                     │
│     │                                                                         │
│     ├─ Queue (src/queue/scheduler.ts)      one worker per account             │
│     │                                                                         │
│     ├─ Pull service (src/pull)             find page → read → verify → stage  │
│     │      ├─ Site adapter (src/sites/upcodes)                                │
│     │      │      └─ Page reader (src/extract)   runs inside the site page    │
│     │      ├─ Catalog (src/sites/catalog.ts)     what the app has learned     │
│     │      └─ Paced driver (src/browser)         every page load is paced     │
│     │                                                                         │
│     ├─ Documents (src/document)            tree → PDF and Word → re-read      │
│     ├─ Library (src/main/library.ts)       files, versions, bundles           │
│     └─ Store (src/db)                      SQLite: plans, jobs, pulls, logs   │
│                                                                               │
└───────────────┬───────────────────────────────────────┬───────────────────────┘
                │ typed bridge (preload)                │ one window per account
        ┌───────▼────────┐                     ┌────────▼─────────┐
        │ Screens (React)│                     │ Code site pages  │
        │ src/ui         │                     │ isolated profile │
        └────────────────┘                     └──────────────────┘
```

## The rule everything else serves

Code text comes from the page and from nowhere else. No model writes, completes, corrects or
summarizes it. Claude chooses which section to pull and where to look. Software reads the page, builds
the document and checks it. A figure, diagram or equation is kept as the picture the page drew.
Anything else the software could not reproduce is recorded as a gap in the document and in the pull's
report.

The hard rules are tested by name. Search the tests for `rule_R` to see each one exercised.

## What happens in a pull

1. **Find the page.** `PullService.pull` asks the adapter for candidate chapter pages. Candidates come
   from an address the user supplied, from the catalog of pages already seen, and from the
   chapter-numbering convention, in that order. If nothing is known about the code, one page load reads
   its contents. At most three chapter pages are opened for one section.
2. **Open it.** The adapter opens the chapter through the paced driver. A chapter that is already
   loaded and less than ten minutes old is reused without a page load, even while its pictures are
   still arriving. Sign-in forms, paywalls, verification challenges and rate-limit responses are
   recognized here and stop the account.
   - **A page still loading.** A page is read as soon as its document is ready, while its pictures
     may still be arriving. Electron's own call into the isolated world waits for the whole load, so
     while a page that is read in is still loading, page programs go through the account view's
     preload (`src/browser/page-relay.ts`) into the same world, at once. While another page is on its
     way in, they wait as before. A section that holds a picture the page is still fetching waits
     for that picture only, at most a minute, and is read again
     ([decision 2](adr/0002-reading-the-page.md#pages-still-loading)).
   - **The whole page.** A chapter page may load its sections only as it is scrolled, and a hidden
     window runs no scroll, frame or intersection callbacks, so it would load nothing more. For a
     whole chapter, the adapter scrolls through the page once before reading it
     (`ElectronViewDriver.loadWholePage`, through `pacedDriver`): the window is shown without
     focus, the page is moved down a step at a time (`scrollStep` in `src/extract/page.ts`), each
     step waits for the page to settle, and at the end the page must stay the same twice. It loads
     no page itself; a pause, a site-wide stop or the user taking the window ends it at once. The
     page is complete only when the end stayed the end, frames were drawn while it scrolled, and no
     control at the end offers more. A page that loses its first headings or a fifth of its text
     while it scrolls keeps only a window of itself and is refused (`layout_changed`). The result is
     kept per page load, so a page is scrolled through once.
3. **Read it.** `src/extract/page.ts` runs in the page's isolated world. It finds the printed heading of
   the requested section, takes everything up to the next heading of the same or a higher level, and
   returns lines with their formatting (computed italics, bold, superscript and subscript, and the
   styling of markers). Site controls are dropped, including promotion boxes, carousels, badges and
   cards of related pages placed inside the section. Tables are parsed with their cells' formatting,
   their rows kept in the order the page draws them (the first header group on top, the first footer
   group at the bottom, every other group where it stands) and compared in the order the page holds
   them, which is how Chromium's selection reads them.
   Pictures (svg, img, canvas, MathML) are recorded with their position and printed size; anything
   else that is not text becomes a gap. A picture that has not loaded yet is a pending gap, never
   an icon. Each table cell keeps the alignment of the block that holds its text (centred, to the
   right, or from the left). When the section, its end or one of its pictures is not on the part of
   the page loaded so far, the page is scrolled through once and read again.
   - **Characters that print nothing.** A soft hyphen, zero-width spaces and joiners, a
     left-to-right mark, a word joiner, the invisible operators of equation markup and a byte-order
     mark are left out of every text that is kept, a table's cells and caption included
     (`UNPRINTED`, in `src/document/tree.ts` and repeated in the page reader). The comparisons leave
     them out too, and so do both renderers, for trees read before the reader did. A soft hyphen
     kept in a document prints as a hyphen wherever a line breaks at it; the others print nothing,
     so the PDF read back never holds them. Marks that turn text from right to left are kept.
   - **Where a unit ends without a next heading.** The box around the page's numbered headings is
     taken for the box around the code, and text after it is left out. When that box holds headings
     and no text, as for a chapter whose only numbered heading is its own, it says nothing: the unit
     is then what shares a box with its heading and the text after it, with the review hint
     `end_without_numbered_headings`. A whole chapter that reads as its heading alone and does not
     print itself as reserved gets `chapter_heading_only`, an unconfirmed end, and a fresh load of
     its page next time (`headingAlone` in the site module).
   - **Pictures.** The main process scrolls each recorded picture into view, waits for a picture that
     is still loading, checks it is the same element at the same size and that nothing from
     elsewhere on the page (a fixed or sticky bar, a tooltip, a dialog) is drawn over it, and
     captures that rectangle (`ElectronViewDriver.captureElements`). A covered picture is moved to
     the top and the bottom of the window, then tried once more after a moment. A captured picture
     becomes an image block; one that cannot be captured stays a gap. The account window is shown
     without focus for this, because a hidden window draws nothing. A pause, a stop or the user
     taking the window ends the pull there: pictures not yet reached never pass for pictures that
     could not be kept.
   - **The same page throughout.** After the pictures, the page must still be the one read: the same
     load at the same address, whatever the fragment (`pageKey`). A new load, or another page shown
     by a route inside it, stops the pull (`layout_changed`). Pictures still arriving do not.
4. **Check the reading.** The reader also returns what Chromium itself would select over the same
   range. `src/extract/build-tree.ts` compares the two letter for letter and refuses the capture when
   they differ.
5. **Build the tree.** The lines become a typed section tree: headings, paragraphs, list items, notes,
   exceptions, tables, images and gaps, each with its depth and its text runs. Then the blocks
   verification will flag are captured from the page as pictures for review (they stay in the
   library, never in a document).
6. **Make and check the documents.** `src/document` renders the tree to PDF (Chromium print) and Word.
   In the print page, wide tables are measured and set smaller to fit, or on a landscape page; Word
   follows that layout. Lead-ins, captions and header rows keep with what follows, and an equation
   with its "For SI:" line and the "where" of its terms. Cells keep their alignment. Output is
   reproducible: the same tree gives the same bytes (`src/document/stable.ts`). A picture taller
   than a page is printed smaller, in proportion, so that all of it is on one page
   (`pictureScale`); Word follows. The verifier then reads the PDF text and the Word XML back and
   compares them with the tree, setting aside only header rows repeated at the top of a
   continuation page, and counts the pictures in both. A table row taller than a page is cut with
   its cells side by side, so a page holds parts of several cells: when the plain reading fails,
   the PDF is read once more with a cell allowed to be left unfinished and gone on with at the
   top of each following page until it is finished, and nothing else allowed (`readSplitRows`;
   the report says `cellsAcrossPages`).
   - **What a failed check says.** The report names where the documents first differ: the page of
     the PDF, the block (`blockAt`), and the two characters, a letter or a digit only as its kind
     and anything else as its code point (`charClass`). `explainFailure` turns that into the
     sentence on the blocked pull, and `failedChecks` is what the queue logs on `job.blocked`. None
     of it repeats code text.
7. **Save.** A pull that passes is staged, then committed to the library in one transaction with its
   files, checksums, source address, date, account label and versions.
   - **Far less text than the saved pull.** `Library.commit` refuses a capture with fewer than half
     the lines of the active pull of the same exact key, when that pull has eight lines or more
     (`ShorterCapture`, a `layout_changed` stop). A page that had not loaded its text reads as a
     short section that passes every check, and would otherwise take the fuller pull's place in the
     library and in reuse. Capture by hand saves it anyway (`byHand`): a person is looking at the
     page. The queue does not ask Claude to look at such a page, and `save_pull` reports the stop.
   - **Removing the current pull** (`Store.deletePull`) makes the revision it replaced active again
     in the same transaction, so the library and reuse fall back to it.
   - **The trash** is the removed pulls that still have `artifacts` rows (`Store.trash`); `removed_at`
     orders it. `Store.putBack` returns one to the library: active again when it is newer than the
     key's active pull, or the key has none, otherwise superseded. `Library.emptyTrash` deletes the
     `artifacts` and `reissues` rows of removed pulls, every one or only those named, in one
     transaction, and only then their document folders, so a pull put back meanwhile is either kept
     whole or refused. `Library.prune` names only the revisions it drops, so it never empties the
     user's trash.
   - **Every save records the same things.** `Library.publish` takes the adapter version and the
     adopting-agency table setting, so a capture by hand and one found on a screenshot are saved as
     a queued pull is.

The same steps serve the queue, Claude's `get_section` tool and the "capture by hand" recovery.

When step 1 or 3 fails with `not_found` or `layout_changed`, two bounded fallbacks may run once per
job: a text-based Claude search for the page (`fallback_nav`, for `not_found`), then, if the user
allowed it, the screenshot fallback (`Workspace.lookAtPage`, [decision 8](adr/0008-screenshot-fallback.md)).
In the screenshot fallback Claude only points at numbered marks; app code opens checked links through
the paced driver and reads the section between the two pointed-to blocks with the same reader as a
capture by hand. The pull is saved with a review hint.

A chapter-scope pull reads a whole chapter, appendix or annex as one unit. Its page is scrolled
through first; when that completes, the end of the page confirms the end of the chapter
(`boundary.pageEnd`), so the document ends with no gap mark. A page that prints only
"[Reserved]" for it ends the job complete with no document (`ReservedChapter`). So does a page
with no heading at all whose own contents strike the chapter's entry through, as the site shows a
chapter the jurisdiction deleted from the code it adopted (`chapterStruck`, `DeletedChapter`,
logged `job.chapter_deleted`). Neither counts toward stopping the account.

When step 2 finds the account signed out and the user saved a password, the queue signs in once on
the site's own form (`signIn` in the site module, typed by `ElectronViewDriver.typeInto`;
[decision 4](adr/0004-secrets.md)) and runs the pull again. A refused password, a verification code,
a human check, a third-party sign-in or a second sign-out within half an hour stops the account.

Whether an account is signed in is read from the page (`inspectSession` in
`src/sites/upcodes/session.ts`): a visible sign-out control, or the home page's account menu and
personal welcome, proves it, and a sign-in form disproves it. Most code pages do neither, because the
site keeps its sign-out control in a closed menu. While the user has an account window open,
`watchSignIn` reads the page every two seconds once it is read in, even while its pictures are still
arriving (`pageReady`, not `isLoading`). `Store.session` records each result, but a read that proves
nothing does not take back a sign-in proved earlier while the account is usable or stopped: a stop is
not a sign-out. A sign-in form, a pull that met one (the account is marked expired), or clearing the
account's browser data (`forget`) ends that proof. The Accounts screen shows when it was proved
(`Account.confirmedAt`).

## Where Claude fits

`src/agent/runtime.ts` runs a tool loop against the Anthropic API. The tools are defined in
`src/agent/tools`. They call the contract in `src/agent/services.ts`, which `src/main/agent-services.ts`
implements on top of the pull service, catalog, library and store.

- Tools return **refs**, not addresses. Claude cannot name a URL, click, type or sign in.
- Tool results carry outlines, counts, warnings and identity. They do not carry section text, unless
  the user raised the sharing level to allow bounded excerpts.
- Website text that reaches Claude (titles, banners) is in fields named `untrusted_…` and is cleaned
  first. Outbound requests are scanned for credentials and the run is refused if one is found.
- Each run has limits on steps (model calls) and working time. Tokens are not capped: each call may
  use the model's whole output. At a limit the run stops and asks. See "Claude's context" below.
- A request that names an exact section, or pastes a viewer address, never reaches Claude at all.
- A page address the user gave with a plain-language request stays with the software
  (`CallCtx.options.sourceUrl`): `open_page`, `get_section` and a queued pull try it first for a ref
  of the same code that has no page of its own, after `parseViewerURL` has rebuilt it. Claude is
  told that there is one, never what it is.
- What the user types is checked for credentials before it is stored, not only before it is sent: a
  request is recorded with `[redacted]` in place and ends without a call, an answer is refused, and
  `savePlan` and `approve` refuse a plan whose title, facts or reasons hold one (rule 5).
- A queued job for a whole chapter or an article stays one: the search names the unit and its scope
  (`pageSearchRequest`), `get_section` keeps the ref's scope when the section named is the ref's
  own, and the screenshot fallback is not started for a whole chapter (`cannotLook`).
- A re-plan carries over the previous draft's `user` and `xref` items after Claude's
  (`PlanPullsResult.carried_over`), up to the most a plan may hold. It also keeps a title the
  user typed (`title_kept`): `projects.name` holds the title Claude last gave the plan, so a draft
  whose title differs from it was edited. An untouched title follows Claude's new one; with no
  record of what Claude gave, the title there is kept.
- The facts and plan of a plan run live in `settings` under `run_facts:<run id>` until the run
  ends, so a run that waits across a restart keeps them. They are swept at start for runs that are
  no longer waiting, and removed by Delete all content.
- Each run records its tokens and an estimated cost after every reply (`addUsage`, priced from
  `assets/pricing.json`). A run made for a queued pull also records the pull (`agent_runs.job_id`), so
  the queue shows what Claude cost on each pull, each plan and the open work, while it works
  ([decision 9](adr/0009-claude-cost-in-the-queue.md)).

Four kinds of run exist: `request` (one plain-language request), `project_plan` (facts and a draft
plan; cannot pull), `fallback_nav` (find one page the catalog could not place; cannot ask) and
`xref_expand` (reserved; the queue follows cross-references deterministically today). The screenshot
fallback (`src/agent/visual.ts`) is not a tool-loop run: it has its own five pointing tools, no
access to the library or the catalog, and is recorded as a `fallback_nav` run for its cost.

## What Claude costs while the queue works

A pull calls Claude at most twice, and only when the app cannot place it: a `fallback_nav` search
(`QUEUE_SEARCH_STEPS` steps), then the look at the page within `VISUAL_LIMITS`. Neither has a token
budget, and neither do requests and plans ([decision 11](adr/0011-chosen-for-the-user.md)), so one
pull has no ceiling of its own. `src/shared/claude-cost.ts` works out:

- what was spent, from each job's runs (`Job.claude`, summed in `Store.jobs`), each job counted once
  although the job list holds a job shared by two plans once for each (`uniqueJobs`). Tokens of runs
  costed at nothing, on a model with no listed price, are kept apart as unpriced, so the spend shows
  as unknown rather than free;
- what the pulls still to run are likely to cost (`likelyFor`), at the average Claude cost per pull
  over the last 200 finished pulls (`Store.claudeHistory`), once at least 10 have finished;
- what is left under the month's spending limit (`leftUnderLimit`).

`Workspace.state` sends the inputs (`State.claude`: the model in use for each role and what
automatic stands for, the prices of the models the key offers, the month's spending against the
limit, and the history); the screens do the arithmetic. A run saves its usage after every reply and
the screens are told, so the figures move while the queue runs.

## The month's spending limit

`Settings.spendLimitUsd` (whole dollars, 0 for none, $200 by default) is a kill switch on every call
to Claude ([decision 11](adr/0011-chosen-for-the-user.md)).

- `Workspace.spend()` is `spendState(Store.monthSpend(first of the month), limit)`: the estimated
  cost of every reply recorded this month, from `claude_months`, against the limit. `runs.save`
  adds what each save added to a run's usage to the month of the save, so a run continued in a
  later month counts there.
- It is read before a run starts and before each model call in `runtime.ts` (`RuntimeDeps.spend`;
  `heldAtSpendLimit`, also before a request is sent again, after its partial usage is saved),
  before each step in `visual.ts` (`VisualDeps.spend`), and before `findPage`, `lookAtPage` and
  `startRun` begin anything.
- Reached: a tool-loop run suspends with a `budget` question (`Header.spendStop`; Continue checks
  again and uses up no allowance), a look gives up, a new run is refused, and the scheduler
  (`SchedulerDeps.claudeStopped`) puts the stop message on the pull and leaves its `searched` and
  `looked` marks unset so a retry may ask Claude later.
- Pulls that need no help from Claude are not stopped by it.
- It is checked before a call, so the call that crosses it finishes; and it counts by
  `assets/pricing.json`, so a model with no price there is not seen by it.

## Settings the app chose

Settings shows the API key, the model in use, the spending limit and About. The rest renders only
while the advanced part is shown (`src/ui/advanced.ts`; `localStorage`), and saving a refused value
in the hidden part shows it. An empty model setting is automatic (`resolveModel`, with
`assets/models.default.json`); effort per kind of work is in the same file and fitted to the model
(`effortFor`). Migration 0011 moves an existing install to the new defaults once.

## Claude's context

A run is one conversation, sent whole with every step (`src/agent/runtime.ts`). It is append-only
while live, because reasoning blocks must go back unchanged. What keeps it small:

- Tool results are refs, counts and short titles, never section text. Each tool has a byte cap
  (`maxResultBytes`, 8 to 64 KB); `boundResult` shortens the longest lists until the result fits.
- Site notes are cut to 4 KB (`boundSiteNotes`). The system prompt and tools are a frozen prefix
  with a cache marker, and the conversation uses automatic caching, so repeated input is billed at
  cache-read rates.
- Steps are capped per run (`limitsFor`). A run the user continues gets another allowance of the
  same size and keeps its conversation. The queue's search for a page has its own step limit and
  cannot be continued. No run has a token budget.
- `max_tokens` is the model's own output maximum from the Models API (64,000 when it reports none).
- On `max_tokens` or `model_context_window_exceeded` the run ends with a message to split the
  request. There is no compaction or context editing during a run.
- A finished transcript is compacted for storage (`compactTranscript`): reasoning removed, tool
  results older than six turns reduced to one line.

The screenshot fallback (`src/agent/visual.ts`) keeps only the latest screenshot in its messages and
replaces earlier ones with a line.

## The home screen's lists and deleting content

The home screen lists recent requests and pulls. Taking one off sets `dismissed_at` on its row
(`Store.dismiss`); nothing else changes, and a request still running stays listed. Whether a list is
folded is kept in the page's `localStorage`.

The home screen's lists hold the user's own runs (`request`, `project_plan`); the queue's
`fallback_nav` runs show on their pulls. `Workspace.state` sends the newest 12 runs and every run
still working or waiting for an answer (`Store.shownRuns`). The queue screen orders rows by plan and
by the item's place in it, shows a job shared by plans once, and counts jobs (`queueRows`,
`openJobs` in `src/ui/format.ts`).

`Workspace.clearContent` deletes the user's content without a restart: the scheduler is held in
memory (`Scheduler.hold`), every pull in flight is aborted and awaited (`Scheduler.settle`), every
Claude run is stopped and every section Claude read but did not save is discarded (agent services'
`dispose`), then `Store.clearContent` empties the content tables in one transaction and
`Library.clearFiles` removes the files. Accounts, their session records, saved passwords, browser
profiles, settings, the API key and the catalog stay. The copies of the database made before an
update (`app.db.bak-<n>`) are removed as well, and the file is rebuilt so the deleted text leaves
it; a document folder another program holds is reported after the rest has gone and swept at the
next start. `wipeAll` removes the database first and always reaches the restart
(`wipeDataFolder`). Request rows keep only their token counts and
cost, emptied of text, so the month's usage stays true; rows without request text are not listed.

## Whole codes and reissues

`Workspace.harvest` drafts a plan for a whole code: the contents (one paced page load, or the saved
list), then one chapter-scope item per chapter and appendix, each with its page address, in order.
That page load is refused for an account that is stopped or signed out, and a stop met on the way
is applied to the account, as for a pull (`readContentsFor`).
Chapters the contents mark reserved get no item, and nor do chapters the contents strike through
(`contentsEntries` returns `struck`, `TocChapter.deleted`); contents that strike every chapter are
taken for a styling change, not deletions. An entry the contents print like a chapter with no
link (`contentsEntries`, `TocChapter.unlinked`), as for a chapter the site does not host, gets no
item and no address: it is recorded as a gap, with the contents page as its source. The catalog
keeps such entries only in its ordered `listing`, never among the `chapters` addresses are made
from. The plan records every chapter (`Plan.harvest`), the
review screen shows the page loads and time at the user's pacing (`src/shared/harvest.ts`), and the
bundle lists every chapter as TEXT, RESERVED, DELETED or GAP with its pages and checksum.

`Workspace.reissue` renders every document of a plan's last bundle again from the saved captures, with
no page load (`Library.reissue`). Only a document whose content differs from the delivered copy is
rebuilt; earlier files are kept and recorded in `reissues`. A new bundle is written beside the delivered
one with the old and new checksums.

## Combining pulls from the library

The library screen keeps the pulls the user ticked, in the order they were ticked, through searches
and filters. **Combine into one PDF…** opens a dialog that orders them and warns about text that would
print twice; the rules are pure functions in `src/shared/combine.ts`, shared by the screens and tests:

- `codeOrder`: jurisdiction, code title, edition, text basis, chapter, a chapter pull ahead of its
  sections, section number compared part by part as numbers (`compareNumbers`), a partial pull after
  the whole one. The chapter is the one the pull's header line names (`CombineEntry.chapter`), so an
  I-code § 903.2 sorts in Chapter 9; without one, the usual numbering is assumed (`chapterOf`). A
  state code numbered with a word in front keeps its whole chapter number: `SPS382.30` is in
  `SPS382`, and the appendix `SPS382-APPENDIX` sorts after that chapter.
- `containedIn`: a pull whose text another ticked pull of the same code, edition and text basis holds
  whole: a section in a ticked chapter, a subsection in its section, a partial pull beside the whole
  section. A partial pull never holds another.

`Workspace.combinePreview` returns each pull's contents entry (its number and printed heading, its
header line, its verified PDF's page count, its chapter) and lays the contents page out in the order
shown to count its pages (`contentsPageCount`), so the dialog shows the page each section starts on.
Rows are never split across contents pages, so a long list in another order can take another page:
the dialog asks again whenever the order changes.

`Workspace.combine` takes the pull IDs in the order chosen, asks where to save, and calls
`Library.combine`, which runs the bundle's own path (`combineChecked`): the verified bytes of each
section's PDF, `combinePdfs`, then `verifyCombined` page for page. One PDF gets a `.pull.json` beside
it with the combined checksum, the order and each section's full record. A folder is laid out like a
bundle (`COMBINED-with-contents.pdf`, `pdf/`, `docx/`, `INDEX.md`, `manifest.json`), written to a
temporary folder and renamed, never over an existing one. The name the user types names the file or
folder only: it passes `safeName` and is never printed. One PDF and its `.pull.json` replace an earlier
pair together or not at all (`replaceTogether`), so a new PDF never sits beside the record of the old
one. Nothing is stored in the database; the last
path is kept in memory for **Show in folder** (`revealCombined`). See
[decision 10](adr/0010-combining-library-pulls.md).

The combined PDF holds no creation time, so the same sections in the same order give the same bytes.

## Pulling library rows again

Each library row's **Pull again** calls `library('refresh')`, as the button on a pull's page does: a
quick plan with one item, `forceRefresh`, the pull's own account and source address, approved at once.
It answers with the job (`LibraryOutcome.jobId`). Before writing the plan it asks
`Store.pendingJob` for an open job with the same dedup key (exact key, account, text basis,
refresh), the key `Store.approve` joins work by; if there is one, it names that job with
`alreadyWaiting` and writes nothing. The screen keeps the IDs of the jobs it queued itself, and only
those get **Undo** (`job('cancel')`), and only while they wait and no other plan has joined them:
cancelling a job ends it for every plan item linked to it, and `state.jobs` lists a shared job once
per plan (`undoable`).

A row finds its section's open job in `state.jobs` (`sameTarget`) and shows its stage instead of the
button. The rows' order is `keepPlaces` (`src/ui/format.ts`): while the screen stays open, a new
pull of a section takes the place of the pull it replaced, other new pulls go where newest-first puts
them among the rows still in that order, and ticks follow a replaced pull to its new one. The screen
starts again from newest first when it opens. `Pull.accountId` lets a row grey the button when the
pull's account was removed. See [decision 13](adr/0013-pull-again-from-the-library.md).

## The queue

`src/queue/scheduler.ts` runs approved jobs (see [decision 6](adr/0006-access-modes.md)). A job
belongs to one account for its whole life. There is no code path that moves work to another account;
only the user can do that, one job at a time, and it is logged.

- State changes are compare-and-swap updates, so a crash or a double start cannot corrupt a job.
- One open job exists per pull (section, account, text basis, refresh choice). A request for a pull
  whose job is stopped joins that job and says so (`stoppedRequestNote`); retrying or capturing a
  failed job while another open one holds the same key is refused in words
  (`Store.requireNoOpenSibling`), before the database's unique index would refuse it.
- Jobs that share a loaded chapter run back to back without another page load.
- A stop (sign-in needed, paywall, challenge, rate limit) pauses the account. A challenge or a rate
  limit pauses every account on the site until the user resumes. A sign-in needed is first answered
  once with the saved password, if there is one.
- Only network faults and server errors are retried, after 30 seconds and then 2 minutes. After three
  failed page loads in a row an account's waiting pulls rest for ten minutes. A page that loaded
  but did not answer a page program in time is not one of them (`PageTimeout`): the pull fails
  once with those words and the page is loaded afresh next time. Waiting for something on a page
  that never answers at all ends the same way, never as "the page does not hold it".
- Three pulls in a row that could not be read stop the account. Only Resume starts it again. A
  pull whose documents failed their check is not one of them: its page was read.
- A model-text request is pulled whatever the page's banner says. `savedAs`
  (`src/pull/pull-service.ts`), used by the queue, the screenshot fallback and capture by hand,
  saves it as model text only when the banner says "Adopts Without Amendments", and otherwise as the
  jurisdiction's adopted text with a note saying why. Nothing refuses the page for its banner.
- Every line a queued pull logs carries its job (`PullRequest.jobId`), and so does a capture by
  hand, a cancel and a retry. Each run of a job logs its start, each change of stage and how it
  ended, with the milliseconds of each stage (`RunClock`); a pull sent back to the queue says why.
  See "The activity log and diagnostics" below. After each pull, the requests its pages made that failed are logged
  by host, error and kind of resource (`page.requests_failed`, from `webRequest.onErrorOccurred`;
  never a path). A certificate the machine does not trust shows there. Nothing is done about a
  failed request beyond recording it, and a certificate error is never worked around.
- A stop on an account is cleared only by the user's Resume. Reading its page never clears one.
- On start, jobs that were interrupted return to the queue for the same account.

## What app code may load

App code loads three kinds of page and nothing else: a code, one of its chapters, and a
jurisdiction's list of codes (`permittedAutomated` in `src/sites/upcodes/urls.ts`). To sign in with a
saved password it may also load the site's home page or its own sign-in page, with no query string
(`permittedSignIn`), and follow the site's own sign-in link and form; a third-party provider is never
opened by app code. Address parts
that come from a tool argument or a request are checked to be short names before they are used, so
none of them can become a path or a query. A person browsing in an account window may go further,
but never to a purchase, trial or sign-up page.

## Pacing

`src/browser/pacing.ts` sits under every page load, including Claude's. It cannot be bypassed by a
setting, a tool argument or a plan. Defaults: 12 seconds plus up to 8 random seconds between page
loads, 40 an hour and 250 a day per account, two accounts working at once. The settings can lower
these freely and raise them only as far as the hard limits in `src/shared/validation.ts`.

## Stops

Two things stop automated browsing: the user's pause, and a site-wide stop after a verification
challenge or a rate limit. The check
sits beside pacing, under every automated page load, and runs again after the pacing wait. It holds
for the queue, for Claude's tools and for catalog reads alike, and between the steps of a scroll
through a page, which loads no page itself but may make the page fetch the rest of its text. Work that meets a stop goes back to the
queue; it is not a fault and not a block on the account.

A page that, after it has loaded, tries to send itself to a purchase, sign-up or sign-in address is
refused as any such address is, and the refusal is kept for whoever reads the page next
(`ElectronViewDriver.refused`): the site module's stop check throws it, and so does the end of a
read, so a pull never keeps what such a page left behind. Only while app code has the page; a
person browsing in the window is told in the toolbar, as before.

Opening an account's window hands that account to the user. Whatever app code was doing with its page
ends at once, and nothing else uses the page until they choose Done.

## Checking for updates

`Workspace.checkForUpdates` runs only when the user chooses **Check for updates** in Settings → About.
Nothing checks at start-up or on a timer. It makes one request, with Electron's `net.fetch` and no
cookies, to GitHub's latest-release endpoint for this repository (`src/main/updates.ts`), and compares
the release's version number with the app's. The answer stays in memory for the session
(`State.update`). Release notes are turned into plain text in the main process before the screens see
them. Nothing is downloaded or installed.

**Open download page** opens the release page in the default browser. The address is built from the
version number alone (`releasePage`), never taken from GitHub's answer or from the screens. It is the
app's only `shell.openExternal`, and `test/security.test.ts` keeps it that way. See
[decision 9](adr/0009-update-check.md).

## Storage

Everything is local, under the app's data folder (`%APPDATA%\CodePull` on Windows).

| What | Where |
|---|---|
| Plans, jobs, pulls, catalog, runs (with their tokens, estimated cost and the job each worked for), logs | `app.db` (SQLite, with full-text search over pulled text) |
| Documents and trees | `artifacts/` |
| Pictures of image blocks, named by checksum | `artifacts/<year>/<pull>/images/` |
| Pictures of flagged blocks' source, for review in the app only | `artifacts/<year>/<pull>/review/` |
| Earlier versions of reissued documents | where they were written; listed in the `reissues` table |
| Anthropic API key | `anthropic-key.bin`, encrypted by the operating system |
| Saved site passwords | `site-passwords/<account id>.bin`, encrypted by the operating system; not kept without encryption |
| Site sessions | one Chromium profile per account, `Partitions/acct-<id>` |

The database and documents are not encrypted beyond what the operating system provides. They hold
code text the user is licensed to read, not credentials.

The data folder is the one earlier versions used, so the first start after an update opens their
database. Before applying new migrations the store copies `app.db` to `app.db.bak-<version>`. Where a
column's contents changed form between versions, a migration converts or closes the old rows and the
reader checks the shape of what it parses (`readRun` in `src/db/store.ts`). `test/upgrade.test.ts`
opens a database built from rows 0.1.3 wrote, and the screens check starts from one.

A screen that throws while drawing is replaced by `ScreenGuard`'s notice (`src/ui/components.tsx`).
Each screen has its own, so the others keep working.

## The activity log and diagnostics

Everything that happens during a run is a line in `logs` (`createLog` in `src/main/log.ts`): a
component, an event, a level, the job, pull, account and Claude run it is about, and data that
`redact` has made safe. Lines hold codes, counts, durations, IDs, section and block numbers,
versions and addresses as host and path (`loggedAddress`). They never hold code text, what the user
typed, what Claude wrote or what a tool returned. Error messages lose quoted text
(`quietMessage`: an engine's JSON error quotes its input), and stacks keep only the app's own
files (`framesOf`). See [decision 12](adr/0012-diagnostics.md) for every event.

- **The queue** logs each run of a job: `job.started`, `job.stage`, and one end line
  (`job.complete`, `job.blocked`, `job.error`, `job.reserved`, `job.chapter_deleted`, `job.requeued`,
  `job.stopped`) with
  `ms` and `stages`.
- **The paced driver** logs every automated page load (`page.load`: address, status, `pacedMs`,
  `loadMs`). The driver logs a failed load's Chromium error, a refused address, a renderer that went
  away and a page that stopped answering (`DriverEvents.logged`). The workspace adds the job the
  account is working on and the stage it is in (`Scheduler.jobFor`).
- **The library** reports every saved pull (`Library.onSaved`), logged as `pull.saved` with
  `verifySummary` of its report and the time its documents took.
- **The runtime** logs each Claude run's start, each call, each tool, each wait and its end with a
  reason code (`RuntimeDeps.logEvent`). The screenshot fallback logs each step (`VisualDeps.step`)
  and ends with a `VisualGiveUp` code.
- **The app** logs its start (`Store.opened`: database steps applied, pulls a crash interrupted),
  its stop, uncaught errors, Chromium processes that died, and errors in the screens, which arrive
  through `reportProblem`, a few a minute at most.

**Export diagnostics** zips what `diagnosticsFiles` (`src/main/diagnostics.ts`) builds from the store:
`SUMMARY.md` (each plan's pulls with outcome, time and where it went: pacing, loading, scrolling,
pictures, checking, Claude and the rest, which `breakdown` makes add up;
Claude's runs; the problems), `runs.json`, `queue.json`, `pulls.json`, `claude.json`, `problems.json`,
`environment.json`, `logs.jsonl` and a `README.txt`. A plan is named from the codes it pulls, never
by the title the user typed, and accounts by their ID, never their name.

## Module map

| Folder | Responsibility |
|---|---|
| `src/main` | Start-up, IPC allowlist, the Workspace, library and bundles, saved site passwords, the activity log and the diagnostics export, request resolver, the update check |
| `src/ui` | Screens. No network access, no Node access |
| `src/shared` | Types and validation shared by both sides, the whole-code helpers and estimate, what Claude may cost in the queue, and the order and overlap rules for combining pulls |
| `src/db` | SQLite store, migrations, cross-reference expansion |
| `src/browser` | Account windows, navigation policy, pacing, the account view's preload that runs page programs while a page is still loading |
| `src/sites` | The site adapter contract, the registry, the catalog, and the UpCodes module |
| `src/extract` | The page reader, the tree builder, and the screenshot fallback's marks |
| `src/document` | Tree schema, HTML, PDF, Word, verification, cross-reference parsing, reproducible output, the combined PDF of a bundle or of library pulls |
| `src/pull` | The pull procedure |
| `src/queue` | The scheduler |
| `src/agent` | Claude client, prompts, tools, budgets, safety checks, runtime, the screenshot navigator |
| `assets` | System prompt, site notes, model preferences, price list, icons |

Decisions and their reasons are in [docs/adr](adr).
