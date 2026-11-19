# CodePull

CodePull is a desktop app that pulls building-code sections from your own UpCodes subscription and
files them as PDF and Word documents. You ask for a section by number, by pasting its page address, or
in plain words. The app reads the section exactly as printed, checks its own work and saves it with
its source address and the date it was pulled.

It can also read a description of a project, propose the sections that project needs, and pull the
ones you approve into one bundle.

It has two ways of working. In **assisted** mode, where it starts, you open each page and the app
reads the section from it. In **automated** mode the app finds and opens the pages itself, at the
pace of a person.

It runs on Windows, macOS and Linux. Windows is the main target.

> **Before you rely on it**
>
> - **UpCodes asks automated tools not to access its site.** Its robots.txt turns away every
>   automated agent except a few named crawlers. That is why the app starts in assisted mode.
>   Automated mode is built and tested, but you turn it on yourself, in Settings, knowing the site's
>   position. [UpCodes: access and terms](docs/compliance/upcodes.md) has the details and a note you
>   can send to ask for permission.
> - **The site's terms have not been reviewed for your use.** That decision is yours.
> - **It has not been run against the live site yet.** Everything is proven against a synthetic site
>   that reproduces the page structures. Half an hour with
>   [the live-validation checklist](docs/live-validation.md), in assisted mode on your own machine,
>   closes that gap.

## Contents

- [What it does](#what-it-does)
- [What it never does](#what-it-never-does)
- [Install and run](#install-and-run)
- [First run](#first-run)
- [Pull a section](#pull-a-section)
- [Plan a project](#plan-a-project)
- [The pull queue](#the-pull-queue)
- [The library](#the-library)
- [Assisted and automated access](#assisted-and-automated-access)
- [What Claude sees, and what it costs](#what-claude-sees-and-what-it-costs)
- [Settings](#settings)
- [Where your data is](#where-your-data-is)
- [When something goes wrong](#when-something-goes-wrong)
- [Build, test and package](#build-test-and-package)
- [How the code is organized](#how-the-code-is-organized)
- [What is not built](#what-is-not-built)

## What it does

- **Pulls whole sections, word for word.** The text comes from the page and from nowhere else. No
  model writes, completes or corrects it. Italic amendments, bracketed agency tags, list markers,
  notes, exceptions and tables are kept as printed, including any misspelling on the page.
- **Checks its own work.** The app compares what it read with what the browser itself would select
  over the same range, then reads the finished PDF and Word file back and compares them with the
  source. A pull that fails a check is not saved. A pull with something to look at is marked
  **Needs review**, with the reason.
- **Marks what it could not reproduce.** A figure, a diagram or an unusual table becomes a visible
  gap in the document and a line in the pull's report. Nothing is filled in.
- **Keeps documents clean.** A PDF or Word file holds the code text, one header line (code, chapter,
  article) and page numbers. The reason for the pull, its date, source address and account are kept in
  the app and in a small `.pull.json` file written beside every export.
- **Works at the pace of a person, when it works by itself.** In automated mode: one page at a time
  per account, at least 12 seconds apart, with hourly and daily ceilings. Sections on a chapter page
  that is already open cost no extra page load.
- **Understands plain requests.** With an Anthropic API key, you can ask for "fire pump power sources
  in the California Electrical Code 2022". Claude works out the code, edition and section. The app
  does the reading.
- **Plans a project.** Paste your project notes. Claude records the facts it found, quoting your own
  words, and drafts a list of sections with one reason each. Nothing is pulled until you approve.
- **Follows cross-references, within limits you set.** When a pulled section points to another
  section of the same code, the plan can add it.
- **Remembers.** Every pull goes into a searchable library. Ask for the same section again and you get
  the saved copy, with its date, unless you ask for a fresh one.
- **Delivers a bundle.** A plan exports as a folder: the documents, an index with every reason, a
  report of gaps and anything that was not pulled, the project facts, and a manifest.

## What it never does

- Buy, start a trial, sign up or upgrade. Those pages cannot load in the app.
- Open anything by itself except code pages, chapter pages and a jurisdiction's list of codes.
- See, store or type your site password. You sign in by hand, in a window that belongs to that account.
- Switch accounts to get past a limit. A pull stays with the account you gave it. Only you can move a
  stopped pull to another of your accounts, one at a time.
- Work around a sign-in prompt, a paywall, a human check or a "slow down" response. Each one stops the
  account and tells you why. A human check or a slow-down stops every account until you resume.
- Send section text to Claude, unless you turn that on. See
  [What Claude sees](#what-claude-sees-and-what-it-costs).
- Upload, share or sync your library. It is a folder on your computer.

## Install and run

You need [Node.js 24](https://nodejs.org) and Git.

```bash
git clone https://github.com/Abe-Borg/CodePull.git
cd CodePull
npm ci
npx --no-install install-electron
npm start
```

`npm ci` installs the dependencies. `install-electron` downloads the desktop runtime once. `npm start`
builds the app and opens it.

If PowerShell refuses to run npm scripts, use `npm.cmd` and `npx.cmd` in place of `npm` and `npx`.

To get an installer instead of running from source, see
[Build, test and package](#build-test-and-package).

### Try it with no account and no key

Open **New request** and choose **Open sample pull**. It opens § 210.7 of a made-up *Field Recording
Handbook*, so you can see a pull, its checks and its exports without touching any site.

## First run

The **New request** screen shows a short checklist. Do the three steps once.

1. **Source-access notice.** Choose **Review notice**. In **Settings → Source access**, read the
   notice, tick **I have read this notice, and I may access and export the material I pull**, and
   choose **Save settings**. Nothing touches the site before this. **Assisted** is already selected.
   Leave it there unless you have decided to use automated access; see
   [Assisted and automated access](#assisted-and-automated-access).
2. **UpCodes account.** Choose **Add account**, give it a name such as "Work subscription", then
   **Open sign-in window**. Sign in to UpCodes as you normally do. The window's toolbar says when the
   app can see you are signed in. Choose **Done**.
3. **Anthropic API key (optional).** In **Settings → Claude**, paste a key and choose **Save key**. The
   app lists the Claude models your key can use and picks one for requests and one for project plans.
   You can change both. Without a key you can still pull by section number or page address, and use
   the library.

The key is encrypted by Windows and kept on this computer. If your system offers no encryption, the
key is held only until you close the app.

## Pull a section

On **New request**, choose **Quick pull**. There are three ways to say what you want.

| You have | Do this | Uses Claude |
|---|---|---|
| The section number and the code | Choose **Enter exact section** and fill in jurisdiction, code, edition and section | No |
| The page address | Paste the UpCodes viewer address, with or without `#695.3` on the end, into the request box | No |
| A short exact request for a code the app already knows | Type it, for example `CEC 2022 695.3` | No |
| A description | Type it: "fire pump power sources in the California Electrical Code 2022" | Yes |

Then pick the **Source account**, choose **PDF** or **PDF and Word document**, and choose **Start**.

What happens next depends on the access mode.

- **Assisted (the default).** The pull is queued and waits for you. Open **Pull queue**, choose
  **Open source page**, go to the chapter that prints the section, and choose **Capture selection**.
  You do not have to highlight anything: the app finds the requested section on the page you opened.
- **Automated.** The request shows its progress in plain lines: checking the library, opening the
  page, reading the section, checking the documents. Page loads are paced, so a pull that needs a new
  page can take half a minute.

If Claude needs to know something that changes which page is pulled, such as the edition, it asks one
question with buttons to answer.

When the pull is done, choose **Open pull** to see the section, its checks and its exports.

**Options**

- **Scope.** A whole section with all its subsections is the default. You can ask for one subsection,
  such as `695.4(B)`, a whole article or a whole chapter.
- **Text basis.** *As adopted by the jurisdiction* is the jurisdiction's own text, amendments
  included. *Model code text* is the unamended model code. The app accepts a page as model text only
  when the page's own banner says the code is adopted **without** amendments, and it records that
  banner as printed.
- **Pull again even if the section is already in the library.** Otherwise a saved copy is reused and
  its pull date is shown.

## Plan a project

On **New request**, choose **Project plan** and paste your notes: location, the codes that apply,
occupancy, size, and the systems involved. Tick the box that confirms your notes will be sent to
Claude, and choose **Start**.

Claude reads the notes and drafts a plan. Nothing is pulled yet. Open it from **Project plans**.

- **Project facts.** Each fact is marked *Stated* (with your own words quoted), *Inferred* (Claude
  worked it out; check it) or *Unknown*. A quote you did not write is never shown as yours.
- **Sections.** Each has one line saying why it is there, and shows whether the library already holds
  it and from what date. Untick what you do not want. Choose **Add section** to add your own.
- **Cross-references.** Set how many levels to follow, how many sections one section may add, and how
  many may be added in all. Zero levels turns it off.
- **Open questions.** Anything Claude could not settle. Add detail and choose **Re-plan** if you want
  another draft.

Choose **Save draft** to keep it, or **Approve & run** to send its sections to the queue. The plan
tells you first how many page loads that is and about how long it will take at your pacing. When the
pulls are done, choose **Export bundle** and pick a folder. You get:

| File | What it holds |
|---|---|
| `pdf/` and `docx/` | One document per section, with its `.pull.json` |
| `INDEX.md`, `INDEX.csv` | Every section with its reason, status, pull date, account and source address |
| `GAPS.md` | What stopped, failed or was not pulled, what needs review, gaps inside pulls, sections reused from the library, and cross-references that were not followed, with the reason |
| `FACTS.md` | The project facts, your notes as entered, and open questions |
| `manifest.json` | The same record for software: limits, counts, checksums |

**Save ZIP** packs a bundle into one file after checking that nothing in it has changed.

## The pull queue

Approved pulls go to **Pull queue**. In assisted mode each one waits for you to capture it. In
automated mode each account works through its own pulls, one at a time.

| State | Meaning |
|---|---|
| Waiting | In line for its account, or held by pacing |
| Finding the page / Reading the section / Checking the documents | Running |
| Done | Saved in the library. **Open pull** shows it |
| Needs attention | Stopped for a reason only you can deal with. It is never retried by itself |
| Failed | A network or server fault that lasted through three tries, or an unexpected fault. Nothing else is retried |
| Cancelled | You cancelled it |

The **Pacing** panel shows each account's page loads this hour and today against its limits.
**Pause all** stops everything at once, including a pull that is in the middle of running. It goes
back to waiting and loses nothing. **Resume** carries on.

### When a pull needs attention

| Shown as | What happened | What to do |
|---|---|---|
| Sign-in expired | The page asked you to sign in | **Sign in**, then **Done**. The pull continues |
| Subscription needed | The account cannot view that page | Check the subscription. The app will not buy anything |
| Human check | The site asked for verification | Open the account window, complete it yourself, then **Resume**. Every account waits until you do |
| Asked to slow down | The site sent a rate-limit response | Wait a while, then **Resume**. Every account waits until you do |
| Section not found | The section is not printed on the pages the app opened | Check the number, or start a new request with the page address. In automated mode with an API key, Claude is asked once to find the page before this is shown |
| Page not recognised | The page did not look the way the reader expects | **Capture by hand**, or export diagnostics (see below) |
| Check failed | The documents did not match the source | **Retry**. If it repeats, compare the page yourself |
| Network problem | No connection, or a server fault, after three tries | Check the connection, then **Retry** |

An account that is stopped stays stopped until you choose **Resume account**. Opening and closing its
window, or checking its sign-in, does not clear a stop.

Two safeguards keep a queue from running into trouble over and over:

- After three pulls in a row that could not be read on one account, that account is stopped and you
  are told. Look at the site in the account window before resuming.
- After three failed page loads in a row, the account's waiting pulls rest for ten minutes.

**Re-assign to…** moves a stopped pull to another of your accounts. The app never does this by itself.

## The library

Every pull is kept, with its source address, pull date, account label and check results. Search by
code, section or words in the text.

Open a pull to see:

- The section as it will print.
- **Source details**: address, date, account, the adoption banner as printed, versions of the app and
  of the page reader.
- The checks, each passed, flagged or skipped, and any gaps.
- Cross-references to other sections of the same code, each marked as part of this pull, already in
  your library, or not pulled. **Queue pull** fetches one. Pointers into other standards are listed
  and never followed.
- Earlier versions of the same section. A refresh that finds different text is marked **Text
  changed**.

From there you can **Export PDF**, **Export Word document**, **Pull again**, **Make documents again**
from the saved copy without visiting the site, **Mark as reviewed**, save a partial pull that keeps
only some parts (with your reason, which is recorded), or remove it.

**Export index** writes a spreadsheet of what you hold: code, edition, jurisdiction, section, date and
account. It contains no code text. **Prune history** drops old versions beyond the number you keep.
Removed pulls go to a trash you empty yourself.

## Assisted and automated access

Choose one in **Settings → Source access**. You can switch at any time.

### Assisted, the default

The app opens nothing by itself.

1. Make the request as usual. It waits in **Pull queue**.
2. Choose **Open source page**. The account window opens, on the section's chapter if the app already
   knows it.
3. Go to the section. Either leave the page that prints it open, or highlight the section from its
   heading to its last line.
4. Choose **Capture selection**. The app reads what you highlighted, or the requested section from the
   open page, runs the same checks as an automatic pull, and saves it.

For model text, highlight the adoption banner on the page and choose **Use selected banner** in the
account window's toolbar first.

### Automated

The queue opens pages in your own signed-in session, at the paced rate, and pulls what you approved.

UpCodes asks automated tools not to access its site: its robots.txt turns away every automated agent
except a few named crawlers. Automated access may be against your subscription terms and could put
your account at risk. So the app will not save **Automated** until you tick the acknowledgment shown
beside it. Turn it on only if UpCodes has told you it is acceptable for your account, or you accept
that risk. [UpCodes: access and terms](docs/compliance/upcodes.md) has a note you can send them.

Switching back to Assisted stops the queue at once. The pull that was running returns to waiting.

If you tick **Show the account window while CodePull is pulling**, you can watch. The window is for
watching: its address bar is inactive while the app is working.

## What Claude sees, and what it costs

Claude is used for three things: turning a plain request into a code, edition and section; reading
project notes and drafting a plan; and, in automated mode, one bounded search for a page when a
section cannot be found. Pulling by section number or page address never uses it.

In assisted mode Claude opens no pages either. It works from what the app already knows and queues
the pull for you to capture.

| Sent to Anthropic | When |
|---|---|
| Your request, or your project notes | Always, when you use Claude |
| Code names, editions, section numbers, counts, warnings | Always |
| Heading titles of a pulled section | At the default setting, **Outlines** |
| Short excerpts of saved text, up to 800 characters at a time | Only at **Outlines and short excerpts** |
| Whole sections | Never |
| Your API key, passwords, cookies, page addresses | Never. A request that contains a credential is refused before it leaves |

Claude cannot open an address, click, type or sign in. It names pages by references the app gives it.

Each piece of work has limits on steps and tokens. At a limit it stops and asks whether to continue.
The top bar shows tokens and an estimated cost for the month. The estimate comes from a price list in
`assets/pricing.json`. Your Anthropic account shows what you are actually charged.

## Settings

### Claude

- **Anthropic API key**: save, replace, remove. **Refresh models** asks Anthropic again which models
  your key can use.
- **Model for requests** and **Model for project plans**: picked from that list.
- **Text sharing**: *Nothing from pages*, *Outlines* (default) or *Outlines and short excerpts*.
- **Limits for one piece of work**:

| Limit | Default | Range |
|---|---|---|
| Steps for one request | 14 | 2 to 40 |
| Input tokens for one request | 150,000 | 20,000 to 2,000,000 |
| Output tokens for one request | 24,000 | 2,000 to 200,000 |
| Steps for one project plan | 24 | 2 to 60 |
| Input tokens for one project plan | 400,000 | 40,000 to 4,000,000 |
| Output tokens for one project plan | 64,000 | 4,000 to 400,000 |
| Largest plan Claude may draft | 30 sections | 1 to 60 |

### Source access

- **Assisted** (the default) or **Automated**. Automated needs the acknowledgment shown beside it.
- The source-access notice and its checkbox.
- **Show the account window while CodePull is pulling**.
- **Capture the adopting-agency table and print it in documents, when a section has one.** Off by
  default: the table is kept with the pull but not printed.

### Pacing

These apply to each account by itself. You can lower them freely. You cannot raise them past the hard
limits.

| Setting | Default | Hard limit |
|---|---|---|
| Shortest wait between page loads | 12 seconds | Never less than 6 |
| Extra random wait | 0 to 8 seconds | Up to 120 |
| Most page loads in an hour | 40 | Never more than 120 |
| Most page loads in a day | 250 | Never more than 600 |
| Pause between sections on one page | 1.5 seconds | Never less than 0.5 |
| Accounts pulling at the same time | 2 | Never more than 4 |

### Library

- **Days until a pull counts as stale.** Zero means never. A stale pull is marked.
- **Pull a section again when the saved copy is stale.** Off by default.
- **Earlier versions kept for each section.** Default 3.

### Advanced

- **Export diagnostics** saves a zip with the app version, your settings, the state of the queue and
  the activity log. It holds no code text, no passwords and no API key.
- **Wipe all data** deletes every pull, document and plan, the activity log, your saved API key and
  the browser sessions of all accounts, then restarts. Files you exported elsewhere are not touched.

## Where your data is

Everything is on your computer, in the app's data folder. On Windows that is `%APPDATA%\CodePull`.

| What | Where |
|---|---|
| Plans, the queue, the library index, the activity log | `app.db` |
| Documents and the saved section trees | `artifacts\` |
| Anthropic API key, encrypted | `anthropic-key.bin` |
| Your site sign-in for each account | `Partitions\acct-…` |

The database and documents are ordinary files, protected by your Windows account and nothing more.
They hold code text you are licensed to read. They hold no passwords.

There is no telemetry, no crash reporting and no update check. The app talks to UpCodes, and to
Anthropic when you use Claude. Nothing else.

### If you used version 0.1

This version opens the same data folder, so your accounts, plans, queue and library are there when it
starts. The first start copies the database to `app.db.bak-3` beside it, then updates it. Three
things are different afterwards:

- **Access is Assisted.** Nothing opens a page by itself until you choose otherwise in Settings.
- **Pulls that were waiting are still waiting**, each on the account it had. A queue you had paused
  stays paused.
- **Requests you made to Claude in 0.1 are closed and no longer listed.** The plans they drafted are
  kept, and their tokens still count in the month's total. A question 0.1 was waiting on cannot be
  answered here. Ask again from **New request**.

## When something goes wrong

- **A pull stopped.** The pull says why and what to do. See
  [When a pull needs attention](#when-a-pull-needs-attention).
- **A section that exists is "not found".** Start a new request with the page address pasted in. The
  app remembers which chapter held it.
- **The text of a pull is wrong.** Do not use it. In **Accounts**, with that account's window on the
  page, choose **Save page outline**. It saves the page's structure with no text in it. Then use
  **Settings → Advanced → Export diagnostics**. Those two files show a developer what the reader saw.
  [Validating against the live site](docs/live-validation.md) lists the usual causes.
- **Sign-in is not noticed.** Open the site's user menu in the account window, leave it open, and
  choose **Done**. The Accounts screen shows the result and the reason.
- **A screen says it could not be shown.** Nothing was changed. Choose **Try again**, or go to another
  screen: the others keep working. If it comes back, use **Settings → Advanced → Export diagnostics**
  and keep the line under "Details".
- **Start over.** **Settings → Advanced → Wipe all data**.

## Build, test and package

```bash
npm run build        # compile the main process and the screens
npm test             # unit tests
npm run test:app     # the app checks, in real Chromium
npm run test:all     # all of the above
npm run format:check # formatting, as CI runs it
```

On Linux without a display, run the app checks as `xvfb-run -a npm run test:app`.

The app checks never touch the network. They run against a synthetic code site built into the tests,
with invented text, and against a recorded Claude.

| Check | What it proves |
|---|---|
| `npm run smoke` | The app starts, the screens mount, the database and key storage work |
| `npm run test:golden` | Documents made from the sample match the reference layout |
| `npm run test:browser` | The page reader: headings, lists, tables, amendments, gaps, selection, session and stop detection, navigation rules, two accounts kept apart |
| `npm run test:automation` | Pulls through the queue: finding pages, pacing, chapter reuse, every stop, assisted capture, crash recovery |
| `npm run test:batch` | Twenty sections on one account, paused, switched to assisted mode and closed twice mid-run |
| `npm run test:workflow` | The whole product with a recorded Claude: request, question, project plan, approval, cross-references, bundle |
| `npm run test:review` | The screens |

Every rule in [What it never does](#what-it-never-does) has a test named for it. Search `test/` for
`rule_R`.

### Make an installer

```bash
npm run package
```

On Windows this writes `release\CodePull-Setup-<version>-x64.exe`. The installer is not code-signed,
so Windows SmartScreen will warn the first time you run it. `npm run package:dir` makes an unpacked
build without an installer. `npm run package:mac` and `npm run package:linux` do the same on those
systems.

## How the code is organized

| Folder | What is in it |
|---|---|
| `src/main` | Start-up, the operations the screens can call, the library, logging |
| `src/ui` | The screens. They have no network access and no file access |
| `src/browser` | Account windows, navigation rules, pacing |
| `src/sites` | The contract a code site must meet, and the UpCodes module |
| `src/extract` | The page reader and the builder that turns lines into a section tree |
| `src/document` | The section tree, PDF and Word rendering, verification |
| `src/pull` | The pull procedure: find the page, read, verify, stage |
| `src/queue` | The scheduler |
| `src/agent` | The Claude tool loop: prompts, tools, limits, safety checks |
| `src/db` | The database and its migrations |
| `assets` | The system prompt, site notes, model preferences, price list |
| `test` | Unit tests, app checks, the synthetic site |
| `docs` | Architecture, decisions, site access, validation, user guide |

Further reading:

- [User guide](docs/user-guide.md): every screen, step by step.
- [Architecture](docs/architecture.md): how a pull works, where Claude fits, the queue, storage.
- [Decisions](docs/adr): why it is built this way.
- [UpCodes: access and terms](docs/compliance/upcodes.md): what the app does on the site, and what is
  yours to decide.
- [Validating against the live site](docs/live-validation.md): the checklist to run before relying on it.
- [Adding a code site](docs/adding-a-site.md).

## What is not built

Each of these is optional or later work in the plan this app was built from.

| Not built | What happens instead |
|---|---|
| Saved site passwords and autofill | You sign in by hand. The session lasts as long as the site keeps it |
| A screenshot-driven fallback for pages the reader cannot handle | The pull stops as "Page not recognised", and you can capture by hand |
| A screenshot of the source beside each pull | Compare with the page yourself. The source address is one click away |
| One combined PDF for a whole bundle | One document per section, plus the index |
| Automatic updates and a signed installer | Build the installer yourself. Windows will warn that it is unsigned |
| Encryption of the library | Files are protected by your operating-system account |
| A second code site | The contract is in place. See [Adding a code site](docs/adding-a-site.md) |
