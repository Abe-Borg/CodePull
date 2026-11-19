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
the document and checks it. Anything the software could not reproduce as text is recorded as a gap in
the document and in the pull's report.

The hard rules are tested by name. Search the tests for `rule_R` to see each one exercised.

## What happens in a pull

1. **Find the page.** `PullService.pull` asks the adapter for candidate chapter pages. Candidates come
   from an address the user supplied, from the catalog of pages already seen, and from the
   chapter-numbering convention, in that order. If nothing is known about the code, one page load reads
   its contents. At most three chapter pages are opened for one section.
2. **Open it.** The adapter opens the chapter through the paced driver. A chapter that is already
   loaded and less than ten minutes old is reused without a page load. Sign-in forms, paywalls,
   verification challenges and rate-limit responses are recognized here and stop the account.
3. **Read it.** `src/extract/page.ts` runs in the page's isolated world. It finds the printed heading of
   the requested section, takes everything up to the next heading of the same or a higher level, and
   returns lines with their formatting. Site controls are dropped. Tables are parsed. Images and
   anything else that is not text become gaps.
4. **Check the reading.** The reader also returns what Chromium itself would select over the same
   range. `src/extract/build-tree.ts` compares the two letter for letter and refuses the capture when
   they differ.
5. **Build the tree.** The lines become a typed section tree: headings, paragraphs, list items, notes,
   exceptions, tables and gaps, each with its depth and its text runs.
6. **Make and check the documents.** `src/document` renders the tree to PDF (Chromium print) and Word.
   The verifier then reads the PDF text and the Word XML back and compares them with the tree.
7. **Save.** A pull that passes is staged, then committed to the library in one transaction with its
   files, checksums, source address, date, account label and versions.

The same steps serve the queue, Claude's `get_section` tool and the "capture by hand" recovery.

When step 1 or 3 fails with `not_found` or `layout_changed`, two bounded fallbacks may run once per
job: a text-based Claude search for the page (`fallback_nav`, for `not_found`), then, if the user
allowed it, the screenshot fallback (`Workspace.lookAtPage`, [decision 8](adr/0008-screenshot-fallback.md)).
In the screenshot fallback Claude only points at numbered marks; app code opens checked links through
the paced driver and reads the section between the two pointed-to blocks with the same reader as a
capture by hand. The pull is saved with a review hint.

When step 2 finds the account signed out and the user saved a password, the queue signs in once on
the site's own form (`signIn` in the site module, typed by `ElectronViewDriver.typeInto`;
[decision 4](adr/0004-secrets.md)) and runs the pull again. A refused password, a verification code,
a human check, a third-party sign-in or a second sign-out within half an hour stops the account.

## Where Claude fits

`src/agent/runtime.ts` runs a tool loop against the Anthropic API. The tools are defined in
`src/agent/tools`. They call the contract in `src/agent/services.ts`, which `src/main/agent-services.ts`
implements on top of the pull service, catalog, library and store.

- Tools return **refs**, not addresses. Claude cannot name a URL, click, type or sign in.
- Tool results carry outlines, counts, warnings and identity. They do not carry section text, unless
  the user raised the sharing level to allow bounded excerpts.
- Website text that reaches Claude (titles, banners) is in fields named `untrusted_…` and is cleaned
  first. Outbound requests are scanned for credentials and the run is refused if one is found.
- Each run has limits on turns, tokens and time. At a limit the run stops and asks.
- A request that names an exact section, or pastes a viewer address, never reaches Claude at all.

Four kinds of run exist: `request` (one plain-language request), `project_plan` (facts and a draft
plan; cannot pull), `fallback_nav` (find one page the catalog could not place; cannot ask) and
`xref_expand` (reserved; the queue follows cross-references deterministically today). The screenshot
fallback (`src/agent/visual.ts`) is not a tool-loop run: it has its own five pointing tools, no
access to the library or the catalog, and is recorded as a `fallback_nav` run for its cost.

## The queue

`src/queue/scheduler.ts` runs approved jobs once the user has accepted the source-access notice
(see [decision 6](adr/0006-access-modes.md)). A job belongs to one account for its whole life. There is no code path that moves work to another account; only the user can do
that, one job at a time, and it is logged.

- State changes are compare-and-swap updates, so a crash or a double start cannot corrupt a job.
- Jobs that share a loaded chapter run back to back without another page load.
- A stop (sign-in needed, paywall, challenge, rate limit) pauses the account. A challenge or a rate
  limit pauses every account on the site until the user resumes. A sign-in needed is first answered
  once with the saved password, if there is one.
- Only network faults and server errors are retried, after 30 seconds and then 2 minutes. After three
  failed page loads in a row an account's waiting pulls rest for ten minutes.
- Three pulls in a row that could not be read stop the account. Only Resume starts it again.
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

Three things stop automated browsing: the user's pause, a site-wide stop after a verification
challenge or a rate limit, and a source-access notice not accepted (or withdrawn). The check
sits beside pacing, under every automated page load, and runs again after the pacing wait. It holds
for the queue, for Claude's tools and for catalog reads alike. Work that meets a stop goes back to the
queue; it is not a fault and not a block on the account.

Opening an account's window hands that account to the user. Whatever app code was doing with its page
ends at once, and nothing else uses the page until they choose Done.

## Storage

Everything is local, under the app's data folder (`%APPDATA%\CodePull` on Windows).

| What | Where |
|---|---|
| Plans, jobs, pulls, catalog, runs, logs | `app.db` (SQLite, with full-text search over pulled text) |
| Documents and trees | `artifacts/` |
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

## Module map

| Folder | Responsibility |
|---|---|
| `src/main` | Start-up, IPC allowlist, the Workspace, library and bundles, saved site passwords, logging, request resolver |
| `src/ui` | Screens. No network access, no Node access |
| `src/shared` | Types and validation shared by both sides |
| `src/db` | SQLite store, migrations, cross-reference expansion |
| `src/browser` | Account windows, navigation policy, pacing |
| `src/sites` | The site adapter contract, the registry, the catalog, and the UpCodes module |
| `src/extract` | The page reader, the tree builder, and the screenshot fallback's marks |
| `src/document` | Tree schema, HTML, PDF, Word, verification, cross-reference parsing, the combined bundle PDF |
| `src/pull` | The pull procedure |
| `src/queue` | The scheduler |
| `src/agent` | Claude client, prompts, tools, budgets, safety checks, runtime, the screenshot navigator |
| `assets` | System prompt, site notes, model preferences, price list, icons |

Decisions and their reasons are in [docs/adr](adr).
