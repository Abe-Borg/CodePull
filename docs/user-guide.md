# CodePull user guide

This guide walks through each screen. The [README](../README.md) has the short version and the
reference tables.

## Before you start

Two things are yours to settle first.

1. **How the app may access the site.** UpCodes asks automated tools not to access its site, so the
   app starts in **Assisted** mode: you open each page and the app reads it. Automated mode exists,
   and you can turn it on, but read [UpCodes: access and terms](compliance/upcodes.md) first. This
   guide describes assisted mode wherever the two differ, and says what changes in automated mode.
2. **A first check against the live site.** This version was proven against a synthetic site, not the
   real one. Run through [Validating against the live site](live-validation.md) with a section you
   know well before you trust a pull.

### If you used version 0.1

Your accounts, plans, queue and library carry over: this version opens the same data folder, after
copying the database to `app.db.bak-3` beside it. Pulls that were waiting are still waiting, each on
its own account, and a paused queue stays paused. Requests you made to Claude in 0.1 are closed and
not listed. The plans they drafted are kept. If 0.1 was waiting on a question, ask again from
**New request**.

## The layout

The left side has six screens.

| Screen | What you do there |
|---|---|
| **New request** | Ask for a section, or describe a project |
| **Project plans** | Review, edit and approve plans. Export bundles |
| **Pull queue** | Watch pulls run. Deal with the ones that stopped |
| **Library** | Find, read, export and manage what you have pulled |
| **Accounts** | Add your site accounts and sign in |
| **Settings** | Claude, access to the site, pacing, the library, diagnostics |

The top bar shows your Claude usage for the month and the state of your default account. A coloured
banner appears above any screen when something needs you: a sign-in, a paused queue, or a stop that
holds every account.

If a screen cannot be drawn, it says so in its own place, with **Try again**. Nothing in your
workspace is changed by that, and the other screens keep working.

## Set up

### 1. Accept the source-access notice

Open **Settings → Source access**.

- **Assisted** is selected. Leave it unless you have decided to use automated access (see
  [Automated mode](#automated-mode) below).
- Read the notice, then tick **I have read this notice, and I may access and export the material I
  pull**.
- Choose **Save settings**.

Until this is ticked, the app does not open the site.

### 2. Add an account and sign in

Open **Accounts**.

1. Choose **Add account** and give it a name you will recognize, such as "Work subscription". The name
   is a label. It is recorded with every pull made through that account.
2. Choose **Open sign-in window**. A separate window opens on UpCodes. It belongs to this account
   alone: its sign-in is kept apart from any other account you add.
3. Sign in the way you normally do. Your password goes to the site and nowhere else.
4. Within a few seconds of signing in, the window's toolbar says so. Choose **Done**.

The account now shows **Signed in**. If it shows **Sign-in not confirmed**, the app could not find
proof on the page. Open the site's user menu, leave it open, and choose **Done** again, or use
**Check now**. An unconfirmed account can still pull: the first page that asks for a sign-in stops it.

You can add more than one account. Each gets its own window and its own pace. **Make default** picks
the one that new requests start with.

### 3. Add an Anthropic API key (optional)

Open **Settings → Claude**, paste the key and choose **Save key**. The app asks Anthropic which models
the key can use and lists them. Pick a **Model for requests** and a **Model for project plans**, or
keep the ones chosen for you.

Without a key, everything works except plain-language requests and project plans.

## Ask for a section

Open **New request** and choose **Quick pull**.

### By section number

1. Choose **Enter exact section**.
2. Pick the **Jurisdiction** and the **Code** from the lists, or type their names as they appear in
   the page address, for example `california` and `ca-electric-code-2022`.
3. Enter the **Edition (year)** and the **Section**, for example `2022` and `695.3`.
4. Leave **Scope** at *Whole section with its subsections* unless you want less. `695.4(B)` with
   *One subsection* asks for that subsection alone.
5. Leave **Text basis** at *As adopted by the jurisdiction* unless you want the unamended model code.
6. Pick the **Source account** and the documents you want, then choose **Start**.

The first time you pick a jurisdiction, the app reads the site's list of codes for it. That is one
page load, so it waits its turn in the pacing.

### By page address

Copy the address of the section's page from your browser and paste it into the request box. An address
that ends in `#695.3` names the section. Choose **Start**.

This is the surest way to get exactly the page you are looking at.

### In plain words

Type what you need: "fire pump power sources in the California Electrical Code 2022". Choose **Start**.

Claude works out the code, the edition and the section, and checks the page's title and adoption
banner before anything is pulled. If something that matters is unclear, such as which edition, it asks
one question. Choose an answer and **Send answer**.

### After you choose Start

In assisted mode the pull is queued and waits for you. Go to **Pull queue** and capture it: see
[Capturing a pull](#capturing-a-pull-assisted-mode). A plain-language request first shows Claude
working out the code and section, then queues the pull the same way.

In automated mode the request shows what is happening, one line at a time, and how many steps and
tokens it has used. **Stop** ends it. A pull that needs a new page waits for the pacing, so allow up
to half a minute per page.

When it finishes you get a summary: what was pulled, from which code, edition and jurisdiction, when,
and anything that was blocked. **Open pull** shows the section. **Edit and start again** puts the
request back in the box.

If the section was already in the library, you get that copy and its pull date. Tick **Pull again even
if the section is already in the library** under **Options** to fetch it fresh.

## Read a pull

Opening a pull shows the section as it will print, with its details beside it.

**Source details** lists the code, edition and jurisdiction, the page address, when it was pulled and
with which account, the adoption banner exactly as the page printed it, and the versions of the app
and of the page reader.

**Checks** lists what the app verified:

| Check | What it means |
|---|---|
| Captured text matches the source | Every line read from the page is in the saved section, in order |
| PDF text and page numbers | The PDF, read back, says what the section says |
| Word document text | The Word file, read back, says what the section says |
| Section structure | Headings, markers and nesting are consistent |
| Requested code and edition | The page is the code and edition you asked for, and its banner supports the text basis |
| Source and capture details | Address, date, account and versions are recorded |
| Capture assumptions and omissions | Anything the reader assumed or left out is listed |
| Site controls excluded | No button or menu text got into the section |
| Source screenshot | Not recorded in this version |

A pull marked **Needs review** passed its checks but has something for you to look at: a gap where a
figure was, a control inside a sentence, a marker that had to be worked out. Open the reason, compare
with the page, and choose **Mark as reviewed** when you are satisfied.

**Cross-references** lists other sections of the same code that this one points to, and says for
each whether it is part of this pull, already in your library, or not pulled. **Queue pull** fetches
one. **Source-standard pointers**, such as `[20:9.2.2]`, point into another standard. They are listed
and never followed.

**Model text.** A pull is marked as model text only when the page's banner said the code is adopted
without amendments at the moment it was pulled. The banner is shown as printed.

### Export

**Export PDF** and **Export Word document** save a copy where you choose, named for the code, section,
jurisdiction and pull date. A `.pull.json` file is written beside it with the source address, the date,
the account label, the checks and a checksum.

The document itself holds only the code text, one header line and page numbers.

### Keep only some parts

If you need a section without some of its subsections, open the pull, choose **Keep only some
parts…**, untick what to leave out, and give your reason. The partial pull is saved as its own entry, marked as
selected parts, with your reason recorded. The complete pull stays in the library.

### Refresh

**Pull again** fetches the section from the site and keeps the old copy as an earlier version. If the
text changed, the new pull says so. **Make documents again** rebuilds the PDF and Word file from the
saved copy without visiting the site.

## Plan a project

Open **New request** and choose **Project plan**.

### Write the notes

Say what you know. The more of this you include, the better the draft:

- Where the project is: city, county, state.
- Which codes and editions apply, if you know them.
- What the building is: use, number of storeys, height, area, construction type.
- What is in it that codes care about: sprinklers, standpipes, a fire pump, generators, battery
  storage, hazardous materials, high-piled storage.

Tick **I understand that my notes leave this computer** and choose **Start**.

### Review the draft

Open the plan from **Project plans**.

**Project facts.** Each fact carries a label:

- *Stated*: your notes say this. Your words are quoted.
- *Inferred*: Claude worked it out. Check it.
- *Unknown*: your notes do not say.

**Sections.** Each line names a section and gives one reason, tied to a fact. It also shows whether
the library already holds that section and from what date. Untick a line to leave it out. Choose
**Add section** to add one yourself.

Claude proposes sections from general knowledge of the codes. The app checks each one against what the
site actually publishes and drops the ones it cannot place. A section being in the plan means "worth
pulling", not "this is what the code says". Read the pulls.

**Cross-references.** Three numbers control how far the plan grows when pulled sections point to
others:

| Setting | Default | Most |
|---|---|---|
| Levels to follow | 1 | 2 |
| Most added from one section | 5 | 10 |
| Most sections added in all | 15 | 40 |

**Open questions.** What Claude could not settle from your notes. Add what you know and choose
**Re-plan** for a new draft, or answer them for yourself and carry on.

### Approve and pull

The bar at the bottom says how many sections are selected, how many are already in your library,
how many page loads the rest will take and about how long that is at your pacing. Choose **Approve &
run** to send the ticked sections to the queue. Nothing is pulled before that. **Save draft** keeps
the plan for later.

In assisted mode you then capture each section from the queue. Sections printed on the same chapter
page can be captured one after another without leaving the page.

Sections already in the library are reused, unless you tick **Pull again even if it is already in the
library**. The plan shows its progress, and **Open queue** takes you to its pulls.

### Export the bundle

When the plan's pulls are done, or as far as they will get, choose **Export bundle** and pick a
folder. Read `GAPS.md` first. It lists, in this order:

1. Pulls that stopped and need you, with the reason and what to do.
2. Pulls that failed.
3. Sections that were not pulled.
4. Pulls that need review.
5. Gaps inside pulls.
6. Notes, such as a subsection that was pulled as part of its parent.
7. Sections reused from the library, with their dates.
8. Cross-references that were not followed, and why.

`INDEX.md` lists every section with its reason. `FACTS.md` holds the facts and your notes.
**Save ZIP** packs the folder into one file. **Show in folder** opens it.

## The pull queue

**Pull queue** lists every pull, newest first, with filters for state, account and plan.

In assisted mode every pull waits here for you to capture it. In automated mode each account works
through its own pulls one at a time, and two accounts can work at once by default. The pacing panel
and the stops below belong to automated mode.

**Pacing** shows, for each account, the page loads this hour and today against the limits. When an
account reaches a limit, its pulls wait until the limit allows another page. A section on a chapter
page that is already open is still pulled, because it needs no page load.

**Pause all** stops everything at once. A pull that was running goes back to waiting. Choose
**Resume** to carry on.

### Pulls that need attention

A pull that stops shows a reason and the buttons that deal with it.

| Reason | Buttons |
|---|---|
| Sign-in expired | **Sign in** opens the account window. Sign in, choose **Done**, and the pull continues |
| Subscription needed | Check the subscription. **Retry** once it is sorted |
| Human check | Complete the check yourself in the account window. Then **Resume account**, and **Resume** on the banner |
| Asked to slow down | Wait. Then **Resume account**, and **Resume** on the banner |
| Section not found | Check the number. Or start a new request with the page address |
| Page not recognised | **Capture by hand**. Consider saving a page outline and exporting diagnostics |
| Check failed | **Retry** |
| Network problem | **Retry** |

If three pulls in a row on one account cannot be read, the account itself is stopped, so the queue
does not keep loading pages from a site that has changed or is failing. Look at the site in the
account window, then choose **Resume account**.

A stopped pull is never retried by itself, and never moves to another account by itself.
**Re-assign to…** lets you move it to another of your accounts. **Cancel** drops it.

A human check or a slow-down response stops every account, not only the one that met it. The banner
at the top stays until you choose **Resume**.

## The library

**Library** lists every pull with its code, section, jurisdiction, pull date and state.

- **Search** looks in code names, section numbers and the text itself.
- **Filters** narrow by jurisdiction and by status.
- **Export index** saves a spreadsheet of what you hold. It has no code text in it.
- **Prune history** removes earlier versions beyond the number set in Settings.
- **Empty trash** deletes the files of pulls you removed.

## Accounts

| Button | What it does |
|---|---|
| **Open sign-in window** | Shows this account's browser window. Anything the app was doing with this account stops until you choose **Done** |
| **Check now** | Reads the open page again to see whether you are signed in |
| **Resume** | Clears a stop on this account after you have dealt with it. Nothing else clears a stop: not closing the window, not a sign-in check |
| **Make default** | New requests start with this account |
| **Rename** | Changes the label. Earlier pulls keep the label they were made with |
| **Save page outline** | Saves the structure of the page in this account's window, with no text, for troubleshooting |
| **Clear browser data** | Signs this account out and clears its cookies and cache |
| **Remove** | Deletes the account and its browser data. Its pulls stay in the library. Cancel or finish its waiting pulls first |

## Capturing a pull (assisted mode)

In assisted mode, where the app starts, the queue opens nothing. You do the navigating.

1. Make the request as usual. Its pull appears in **Pull queue** as *Waiting*, with three numbered
   steps under it.
2. Choose **Open source page**. The account window opens, on the section's chapter if the app knows
   it.
3. Find the section. You can simply leave the page that prints it open, or highlight it from the
   first character of its heading to the end of its last line.
4. Back in CodePull, choose **Capture selection**.

The app reads what you highlighted. With nothing highlighted, it finds the requested section on the
open page and reads that. Either way the same checks run. If the section is not on the open page, the
pull says so and nothing is saved.

For a model-text request, first highlight the adoption banner on the page and choose **Use selected
banner** in the account window's toolbar, so the banner on record is one you pointed at.

## Automated mode

In automated mode the app opens the pages itself: it finds the chapter, waits its turn in the pacing,
reads the section, checks it and saves it, with no capture step.

UpCodes asks automated tools not to access its site. Its robots.txt turns away every automated agent
except a few named crawlers. Using automated mode may be against your subscription terms and could
put your account at risk. Turn it on only if UpCodes has told you it is acceptable for your account,
or you have decided to accept that risk. [UpCodes: access and terms](compliance/upcodes.md) has a
note you can send them.

To turn it on, open **Settings → Source access**, choose **Automated**, read the note that appears,
tick **I have read this. I have UpCodes’ permission for automated access, or I accept the risk**, and
choose **Save settings**. The app will not save Automated without that tick.

To turn it off, choose **Assisted** and save. The queue stops at once, and the pull that was running
goes back to waiting.

In automated mode you can still capture any waiting pull by hand: choose **Capture by hand** on it.

## Good habits

- **Check the first pull from any code against the page.** Each code may print its sections a little
  differently. Once one pull from a code looks right, the rest are read the same way.
- **Leave the pacing alone.** It is set to what one careful person does. Lower it if you like. There
  is rarely a reason to raise it.
- **Use the page address when in doubt.** It removes any question about which page is meant.
- **Read `GAPS.md` before handing a bundle to anyone.**
- **Treat the plan as a starting list.** It tells you what to read, not what the code requires.
