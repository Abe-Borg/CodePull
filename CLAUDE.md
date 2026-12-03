# CodePull

A desktop app (Electron, TypeScript, React) that pulls building-code sections verbatim from the
user's own code-site subscription into PDF and Word. The owner designs fire sprinkler and mechanical
systems and works on Windows.

Read `docs/architecture.md` before changing anything. Decisions and their reasons are in `docs/adr`.

## Commands

```bash
npm ci && npx --no-install install-electron   # first time
npm run build        # tsc for main and ui, then vite
npm test             # unit tests (tsx --test test/*.test.ts)
npm run test:app     # every Electron check, each with a time limit
npm run test:all     # build + unit + Electron
npm run test:visual  # one Electron check: the screenshot fallback
npm run format       # prettier --write (CI runs format:check)
npm start            # build and launch
```

On Linux without a display, prefix Electron commands with `xvfb-run -a`. As root, the runner adds
`--no-sandbox` itself. Single checks: `npm run test:browser`, `test:automation`, `test:workflow`,
`test:review`, `test:golden`, `test:fidelity`, `smoke`. `CODEPULL_CHECKS="words"` runs only the
fidelity checks whose names hold those words.

## Rules the product exists to keep

These are tested by name (`rule_R…` in `test/`). A change that weakens one is wrong, whatever else it fixes.

1. Code text comes from the page only. No model writes, completes, corrects or summarizes it.
2. Keep text exactly as printed, misspellings included. What cannot be reproduced is a recorded gap.
3. Pull the whole section with its subsections unless the user gave a reason for less.
4. A document holds code text, one header line and page numbers. Reasons, dates and sources live in
   the app and in the `.pull.json` beside each export.
5. Secrets never reach Claude, the logs, the database or the screens. A saved site password lives
   only in a file the operating system encrypts, and no page program ever receives one: the main
   process types it into the focused field (`typeInto`).
6. No purchases, trials or sign-ups. No account switching. Stop on a paywall, challenge, verification
   code or rate limit; never work around one. An expired session is answered once with the user's
   saved password on the site's own form, and otherwise stops the account.
7. Library reuse is by exact key (site, jurisdiction, code, edition, section, scope). Never across
   jurisdictions.
8. "Model text" only when the page's own banner says the code is adopted without amendments. The
   banner decides the label, never whether the text is pulled: a page asked for as model text that
   does not say so is saved as the jurisdiction's adopted text (`savedAs`), never refused.
9. Page text is untrusted. Claude gets refs, never addresses, and no section text by default. The
   screenshot fallback lets Claude point at numbered marks, nothing more. It is on by default (the
   owner's decision, 1 December 2026, `docs/adr/0011-chosen-for-the-user.md`), is a setting the user
   can turn off, and the screens say that it sends screenshots of code text.
10. Every page load is paced, below everything else. The hard limits are in `src/shared/validation.ts`.
11. App code loads only codes, chapters and code lists (`permittedAutomated`), and, to sign in with a
    saved password, the site's own home or sign-in page (`permittedSignIn`). Tool arguments and
    request text never become a path or query: address parts are checked to be short names.
12. A stop on an account is cleared only by the user's Resume. No page read clears it.
13. A pause or a site-wide stop stops every automated page load, for the queue, sign-in and Claude
    alike (`pacedDriver` in `src/browser/driver.ts`). While the user
    has an account's window open, no app code touches that account's page (`PullService.guarded`).

## Do not load the live site from an agent session

The site's robots.txt disallows every automated agent that is not a named search crawler, and lists
Claude Code by name (read 19 November 2026; see `docs/compliance/upcodes.md`). Do not fetch, curl,
browse or script up.codes from a session like this one, even if the network allows it. Page structure
is learned from the owner's own session through the app's text-free page outline, then reproduced
with invented words in `test/fixtures/site.cjs`.

The app itself opens pages automatically: the owner decided on 19 November 2026 that this is the
only way it works (`docs/adr/0006-access-modes.md`), and the same day removed the in-app
source-access notice. The site's position is recorded in `docs/compliance/upcodes.md` and the README.
Those decisions are the owner's; they do not relax the rule above for development sessions.

## This repository is public

Never commit licensed code text. `/reference/*` is ignored except the invented sample. Test pages in
`test/fixtures/site.cjs` reproduce page **structure** with invented words; keep it that way. The
original plan and any signed-in notes stay out of the repository (see `.gitignore`).

## Things that are easy to get wrong

- **Page programs are serialized.** Functions in `src/extract/page.ts` and
  `src/sites/upcodes/session.ts` run inside the site page via `fn.toString()`. They cannot close over
  anything or import anything. Shared helpers come from `domKit()`, passed as the first argument.
- **A page is read while it is still loading.** Electron's `executeJavaScriptInIsolatedWorld` waits
  for the whole load, so while a page that is read in is still loading, `ElectronViewDriver.evaluate`
  sends the program through the account view's preload (`src/browser/page-relay.ts`) into the same
  world. A sandboxed preload cannot import: its world and channel names are repeated there, and
  `test/security.test.ts` checks they match `src/browser/isolated.ts`. Never run a page program in
  the page's own world (`mainFrame.executeJavaScript`). To ask whether the page changed, compare
  `pageKey` (load and address without the fragment), never `isLoading`: a page whose pictures are
  still arriving is still the same page. `pageReady` says a page is read in with no other on its way.
- **Bump `ADAPTER_VERSION`** (`src/sites/upcodes/urls.ts`) when what the reader returns could change.
- **A new bridge operation touches four places:** `src/shared/bridge.ts`, `src/main/preload.ts`, the
  `actions` list in `src/main/index.ts`, and `Workspace`. `test/security.test.ts` checks they agree.
  The screens test keeps its own copy of the action list (`test/review-renderer.electron.cjs`): add
  the name there too, or the screen gets "No handler registered".
- **"Delete all content" must know every content table.** A new table that holds the user's pulls,
  plans, jobs, requests or log lines is emptied in `Store.clearContent`; one that holds accounts,
  sign-ins, settings or the catalog is not. `test/store.test.ts` lists what must be empty afterwards.
- **What the user types is checked for credentials before it is stored**, not only before it is
  sent: `Runtime.start` and `answer`, and `Workspace.savePlan` and `approve`. A new place that
  stores typed text needs the same check (`holdsSecret`).
- **Removing a pull is not deleting it.** `Store.deletePull` moves it to the trash: a removed pull
  that still has `artifacts` rows can be put back (`Store.putBack`). Only the user's **Empty trash**
  deletes every removed pull's files; anything else that deletes files names its own pulls
  (`Library.emptyTrash(ids)`, as `prune` does).
- **A capture far shorter than the saved pull is refused in `Library.commit`** (`ShorterCapture`).
  Only a capture by hand passes `byHand`. Do not add another bypass.
- **A folder written and then renamed uses `renameRetrying`** (`src/main/replace.ts`). On Windows
  another program may hold a file for a moment. File and folder names go through `safeName` or
  `folderName` (`src/shared/file-names.ts`), which never give a device name.
- **Validate at the boundary.** Everything arriving from the screens or from Claude's tool arguments
  is parsed with zod before use.
- **Models are discovered from the user's key.** Do not hard-code a model id in `src`. The models
  the app chooses, and how hard Claude thinks for each kind of work, are in
  `assets/models.default.json`. An empty `Settings.model` means automatic: read the model through
  `resolveModel` (`Workspace.modelFor`), never straight from settings, and never write a model ID
  into the user's settings. Send an effort only through `effortFor`. Every model the app may choose
  by itself needs a price in `assets/pricing.json`, or the spending limit cannot see it.
- **The user chooses nothing in Settings.** Every setting has a value that works, and all but the
  API key and the spending limit render only under **Show advanced settings** (`src/ui/advanced.ts`).
  A new setting goes in the advanced part with a default that needs no thought, and is never removed
  to hide it. Stored preferences hold every value, so a changed default needs a migration to reach an
  existing install (`0011_chosen_for_the_user.sql` is the pattern). Do not speed up the pacing
  defaults to make the app "more powerful": rule 10.
- **An Electron test script that throws while loading would hang on a dialog.** Always run them
  through `test/run-electron.cjs`.
- **The synthetic site is the only site the tests touch.** Nothing in CI reaches the network.
- Database changes are new numbered files in `src/db/migrations`. Never edit an applied migration.
  Each number is used once: a data folder records only the highest number applied. When two branches
  each add the next number, the one merged second renumbers its files first. `Store` refuses a shared
  number before it opens the database (`migrationScripts`), so every test fails on one.
- **The app opens the data folder the version before it wrote.** Same folder, same `app.db`. When what
  a column holds changes form, the old rows need a migration and the reader needs a shape check
  (`readRun` in `src/db/store.ts`). `test/upgrade.test.ts` opens a database built from real 0.1.3 rows
  (`test/fixtures/workspace-0.1.3.json`), and `npm run test:review` starts from one. Check a release
  the same way: build the previous version, let it write a data folder, and start the new one on it.
- **A screen that throws while drawing shows `ScreenGuard`'s notice, never an empty window.** Keep
  every screen inside one (`src/ui/App.tsx`).
- **A Claude call made for a queued pull names the pull** (`RunSpec.jobId`, or `jobId` on a run the
  caller records itself). Without it, its cost is missing from the pull, the plan and the queue's
  Claude cost panel.
- **No call to Claude has a token budget, and every call checks the month's spending limit first.**
  The owner removed the token budgets on 1 December 2026; do not add one back. What stops a run that
  goes in circles is its steps and its working time. What bounds the money is
  `Settings.spendLimitUsd`, a kill switch: a new place that calls Claude reads the spend state
  (`Workspace.spend`, passed as `spend` to the runtime and to `lookForSection`) before each request
  and sends nothing while it is reached, or the limit stops being true. That includes a request sent
  again after a failure: save what the failed attempt cost, then check. Never reset or skip it for a
  kind of work. The month's spending is `claude_months`, which `runs.save` adds to as a run's usage
  grows; record a Claude call's usage through `runs.save` and it is counted. That table is not
  content: `clearContent` must keep it.
- **Saved site passwords:** page programs in `src/sites/upcodes/sign-in.ts` take field names only;
  `test/security.test.ts` checks it. Focus a field with `evaluate(…, { afterLoad: true })`: `typeInto`
  refuses a page that is still loading. Sign-in uses `ctx.driver.openSignIn` and `ctx.driver.pace` so
  it is paced and halted like any load. Never retry a failed sign-in by itself.
- **A hidden window runs nothing.** No scroll event, frame or `IntersectionObserver` callback fires
  in a hidden account window, so a page that loads as it is read loads nothing there, and a lazy
  picture never arrives. Whatever must make the page load or draw shows the window without focus
  first (`loadWholePage`, `captureElements`, `look`). A minimized window draws nothing either, and
  on Windows Electron's `isVisible()` is false for one: ask `isOpen` (open, minimized or not) and
  `drawing` separately in `src/browser/driver.ts`, never `isVisible()` alone, or a minimized window
  is taken for a closed one and pulled back up. One the user minimized goes back down after it has
  drawn (`lowerAfter`). A page counts as whole only when `loadWholePage` says `complete`: the end stayed the end, frames were drawn, nothing offered more.
  Never read a page that took text away while it scrolled, and never join pieces of one.
- **Characters that print nothing are one class in two places.** `UNPRINTED` in
  `src/document/tree.ts` is repeated in `src/extract/page.ts`, because a page program cannot import;
  `test/document.test.ts` checks they match. Every text the reader keeps goes through it, table
  cells and captions included, and so does every text a renderer prints. Never add a visible
  character to it, or a mark that turns text from right to left.
- **The reader's account is compared with Chromium's selection, letter for letter.** Its
  `coverage` holds what Chromium would select: running text without `user-select: none` pieces, a
  table's cells and an equation through `selectableText`. What is kept may hold more (a cell keeps a
  note letter it prints but marks unselectable). Never build `coverage` from a selection: the check
  would pass by construction. Never leave hidden content (a closed `details`) out of both to make it
  pass: the document would be silently short. A difference throws `TextDiffers`, which says where
  (part, kind, characters by kind), never what.
- **A table is compared in the order the page holds it and kept in the order it draws it.** A
  selection reads a caption and rows in tree order; the page draws the first shown `thead` on top,
  the first shown `tfoot` at the bottom, and every other group in place. Never read rows through
  `table.rows`, which puts every header group first and every footer group last. Only the group
  drawn on top is a document's `header` (repeated on each page); a second `thead` is a body row.
- **The PDF is read a second way only for table cells cut across pages** (`readSplitRows`), and
  only after the plain reading failed. A cell left unfinished goes on at the top of the next page,
  and of every page after until it is finished: a page that holds none of it is refused, so no
  later row is read before it. Every line must be the exact expected text. Never loosen it to
  compare words without their order, and never let it take up a cell again on the page it was left
  on. A line two cells both hold may be read as either's; the ways tried are counted
  (`SPLIT_ROW_TURNS`), and running out refuses the document.
- **A failed check says where, never what.** Verification details hold block IDs, page numbers,
  counts and character codes (`charClass`: a letter or digit only as its kind). Never put a piece
  of code text into a report, an error message or a log line.
- **Diagnostics say what happened, never what was pulled.** A log line holds codes, counts,
  durations, IDs and addresses as host and path (`loggedAddress`); error messages go through
  `quietMessage` (an engine's JSON error quotes its input) and stacks through `framesOf` (the install
  folder holds the user's name). Work in a pull that takes time or ends it is logged with `ms`: a
  job's end lines carry `RunClock` stages, and the paced driver logs every page load. A new way for a
  job to go back to the queue logs `job.requeued` with a `why`; a new Claude ending passes an
  `EndReason`. The export comes from `diagnosticsFiles` (`src/main/diagnostics.ts`): name a plan by
  what it pulls, never its title, and an account by its ID, never its label.
  `test/diagnostics.test.ts` searches every export file for invented code text and names.
- **A sign-in check that proves nothing takes nothing back.** Most code pages show no proof either
  way (the site's sign-out control sits in a closed menu). `Store.session` keeps a proved sign-in
  through an `unknown` read while the account is usable or stopped; only a sign-in form, a pull that
  met one (`expired`) or clearing browser data (`forget`) ends it. Gate page reads on `pageReady`,
  not `isLoading`, here too (`watchSignIn`).
- **A document that fails its check is not trouble with the site.** It never counts toward stopping
  an account (`pageTrouble` in `src/queue/scheduler.ts`).
- **The end of a unit with no next heading** comes from the box around the numbered headings, and
  only when that box holds text. Otherwise the reader says so (`end_without_numbered_headings`). A
  whole chapter that reads as its heading alone is never a clean pull (`chapter_heading_only`).
- **A page that does not answer is not a network fault.** `ElectronViewDriver.evaluate` throws
  `PageTimeout`; only `NetworkError` is retried by the queue. `waitFor` returns nothing when the
  page answered without what was waited for, and throws when it never answered at all.
- **A refusal can come after the load.** `open()` reports a navigation the guard stops while it is
  loading. One the page tries later is kept in `refused` and thrown by the site module's
  `stopIfBlocked`. New code that reads a page for long should end with that check.
- **A whole chapter is found by the heading its page prints.** A chapter target's section is that
  designation ("1", "11B", "A"), never its address (`appendix-a`) or its first section ("101").
  `namedChapter` (`src/sites/catalog.ts`) places one; `resolveTargets` and `PullService.asChapter`
  rename a chapter named by a section in it, once the contents are known. A letter is never
  dropped: "A101" is Appendix A or nothing, never Chapter 1.
- **A deleted chapter is decided by the strike, never by the notice's words.** A contents entry
  struck through (`domKit().struck`: `del`/`s`/`strike` or a computed line-through over every
  printed piece) marks a chapter the jurisdiction deleted: no plan item, no load, DELETED in the
  bundle. A chapter page with no heading whose own contents strike it ends `DeletedChapter`, which
  never counts toward stopping an account. Whole chapters only: struck text inside a chapter is
  read as ordinary text ([decision 2](docs/adr/0002-reading-the-page.md)).
- **A covered account window must keep drawing.** `src/main/index.ts` turns off Chromium's
  occluded-window backgrounding (`disable-backgrounding-occluded-windows`,
  `CalculateNativeWinOcclusion`). Without it, on Windows, a chapter scrolled behind other windows
  draws no frames and ends `page_not_fully_loaded`.
- **A state's own code numbers with a word in front.** "Chapter SPS 381", "SPS 381.01": two to four
  capitals and a space are part of the number. `canonicalSection` joins them (`SPS381.01`,
  `SPS382-APPENDIX`), and `unitKey` in `src/extract/page.ts` repeats that, because a page program
  cannot import; `test/document.test.ts` checks they agree. An outline marker keeps the word only in
  capitals, so a sentence never reaches diagnostics. A model code's name in front ("IBC 903.2") is
  not part of the number (`MODEL_CODE_NAME`). A code title that prints no year is read, and the
  pull's note says the year is the user's.
- **A code's title may print the state's year, its address the model code's.** North Carolina's
  2024 fire code is the 2021 IFC at `ifc-2021`. `buildCapture` accepts a title that prints another
  year when the last year in the code's address is the year asked for, and the pull's note says what
  the title prints. A year that neither the title nor the address prints is refused, naming the
  title's year. `pageMeta` returns the code's name whatever year it prints: the reader never decides
  the edition.
- **A place's words are joined by `_` in the site's addresses, a code's by `-`.** North Carolina's
  list is `/codes/north_carolina` (the owner's address, 3 December 2026); `/codes/north-carolina`
  is no page. A listed place's slug comes from `placeSlug` (`src/sites/upcodes/urls.ts`), and a
  name or any spelling of one resolves to it through `jurisdictionSlug`. Never build a place's
  address part with `slugify`, which is for code names.
- **A contents entry with no link has no page.** `TocChapter.unlinked` entries live only in the
  catalog's `listing` and in a whole code's record as gaps. Never turn one into an address.
- **Screenshot fallback:** Claude's tools there are pointing tools only (`src/agent/visual.ts`). Any
  page it leads to is checked with `permittedAutomated` and loaded through the paced driver; the text
  is read by `captureSelection`. A hidden window paints nothing, so `driver.look` shows it without
  focus and `stopLooking` hides it. Requests use `tool_choice: auto` with strict tools, because
  current models refuse a forced choice. Thinking goes back unchanged, except thinking from before
  the newest screenshot: replacing an older screenshot edits that turn (`outgoing`, decision 8).
- **Documents are reproducible.** The same tree must give the same PDF and Word bytes: reissue decides
  what changed by checksum. Never put a time, a random ID or a path into a rendered file;
  `src/document/stable.ts` removes the two times Chromium and the Word writer add.
- **Image blocks need their pictures.** The bytes live beside the tree as `images/<sha256>.png`, never
  in it. Anything that renders a tree passes them (`Library.images`); a missing or altered picture fails
  V7 instead of printing a gap. Pictures are captured from what the window drew
  (`captureElements`), never downloaded.
- **Review pictures stay local.** `review/<block id>.png` is shown in the viewer only. Never write it
  into a document, an export, a bundle, `.pull.json` or anything sent to Claude; only its count enters
  the verification report (V9).
- **Formatting is checked in the finished files.** `test/fidelity.electron.cjs` reads the PDF with
  pdf.js (font names need `fontExtraProperties`) and the Word XML. Add a fixture section with invented
  words to `test/fixtures/site.cjs` for each new case.
- **The combined PDF** of a bundle, or of pulls ticked in the library, copies verified pages unchanged
  and is checked page for page (`src/document/combine.ts`, `Library.combineChecked`). Never restamp or
  re-render those pages. The library's order and "printed twice" rules are in `src/shared/combine.ts`;
  the name the user types names the file only and is never printed.
- **Library rows keep their places while the screen is open** (`keepPlaces` in `src/ui/format.ts`).
  A section pulled again from its row takes its old row's place, so nothing moves under the mouse.
  Do not sort the rows by date again on every state change. A row's **Pull again** stays on the
  library and gets **Undo** only for jobs this screen queued that no other plan has joined
  (`undoable`); never cancel another plan's job from there ([decision 13](docs/adr/0013-pull-again-from-the-library.md)).
- **The update check runs only when the user chooses Check for updates** (`Workspace.checkForUpdates`,
  `src/main/updates.ts`, [decision 9](docs/adr/0009-update-check.md)). Never add a check at start-up
  or on a timer, and never download or install. The page `openDownloadPage` opens is built from the
  version number by `releasePage`, never taken from GitHub's answer or the screens. It is the only
  `shell.openExternal` in `src`; `test/security.test.ts` fails on another. Tests answer with a recorded
  GitHub (`WorkspaceOptions.releases`), so nothing reaches GitHub in CI.
- **Install dependencies with Node 24's npm**, as CI does. An older npm rewrites unrelated parts of
  `package-lock.json`.

## Not validated yet

Nothing here has been run against the live site. `docs/live-validation.md` is the checklist (for a
person, on their own machine with their own account), and
`docs/compliance/upcodes.md` records what the owner still has to decide about the site's terms. Do
not describe live behaviour as confirmed until someone has checked it.

## Documentation

When behaviour changes, update `README.md` (keep it complete; do not trim it), `docs/user-guide.md`
and the relevant decision record. This is a Node project: dependencies live in `package.json`, with
exact versions.
