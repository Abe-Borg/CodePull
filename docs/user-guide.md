# CodePull user guide

This guide walks through each screen. The [README](../README.md) has the short version and the
reference tables.

## Before you start

Two things are yours to settle first.

1. **Whether your subscription allows automated access.** The app opens pages by itself, in your own
   signed-in session, at the pace of a person. UpCodes asks automated tools not to access its site.
   Read [UpCodes: access and terms](compliance/upcodes.md) and decide.
2. **A first check against the live site.** This version was proven against a synthetic site, not the
   real one. Run through [Validating against the live site](live-validation.md) with a section you
   know well before you trust a pull.

### If you used an earlier version

Your accounts, plans, queue and library carry over: this version opens the same data folder, after
copying the database to `app.db.bak-<n>` beside it. There is no source-access notice to accept any
more, and no token limit: settings from earlier versions are read without them. Pulls that were
waiting are still waiting, each on its own account, and run by themselves unless you had paused the
queue. Requests you made to Claude in 0.1 are closed and not listed. The plans they drafted are kept.
If 0.1 was waiting on a question, ask again from **New request**.

This version chooses the settings for you, and moves an install that already exists to them once,
on its first start: both models go to **Automatic** (the newest Claude Opus your key offers, also if
you had picked another); step limits and the plan size that still held the earlier defaults move to
the new ones; **Let Claude look at the page** is turned on; and a monthly spending limit of $200 is
set. Pacing, text sharing and everything else you set stay as they were. All of it can be changed
under **Settings → Show advanced settings**.

## The layout

The left side has six screens.

| Screen | What you do there |
|---|---|
| **New request** | Ask for a section, or describe a project |
| **Project plans** | Review, edit and approve plans. Export bundles |
| **Pull queue** | Watch pulls run. Deal with the ones that stopped |
| **Library** | Find, read, export, combine and manage what you have pulled |
| **Accounts** | Add your site accounts and sign in |
| **Settings** | Claude, access to the site, pacing, the library, diagnostics, updates |

**New request** is the home screen. The CodePull name and icon at the top of the left side, and
**Workspace** at the start of the path above each screen, both bring you back to it.

The top bar shows your Claude usage for the month and the state of your default account. A coloured
banner appears above any screen when something needs you: a sign-in, a paused queue, or a stop that
holds every account.

If a screen cannot be drawn, it says so in its own place, with **Try again**. Nothing in your
workspace is changed by that, and the other screens keep working.

## Set up

### 1. Add an account and sign in

Open **Accounts**.

1. Choose **Add account** and give it a name you will recognize, such as "Work subscription". The name
   is a label. It is recorded with every pull made through that account.
2. Choose **Open sign-in window**. A separate window opens on UpCodes. It belongs to this account
   alone: its sign-in is kept apart from any other account you add.
3. Sign in the way you normally do. Your password goes to the site and nowhere else.
4. Within a few seconds of signing in, the window's toolbar says so. Choose **Done**.
5. Optional: choose **Save password…**, enter the email or user name and the password you use on
   UpCodes, and choose **Save password**. When UpCodes signs this account out during a pull, the app
   then signs it in again by itself. See [Saved passwords](#saved-passwords).

The account now shows **Signed in**, and under it **Sign-in confirmed** with the time the app saw the
proof. It stays signed in until a page shows UpCodes' sign-in form, a pull meets one, or you clear the
account's browser data. Most code pages hold no proof either way, because UpCodes keeps its sign-out
link in a closed menu, so choosing **Done** or **Check now** while the window shows a code page leaves
the account as it is.

If it shows **Sign-in not confirmed**, the app has not yet found proof on any page. Open the account
window, go to UpCodes' home page and wait a few seconds for the toolbar to say you are signed in, or
open the site's user menu and leave it open for a few seconds; then choose **Done**. An unconfirmed
account can still pull: the first page that asks for a sign-in stops it.

You can add more than one account. Each gets its own window and its own pace. **Make default** picks
the one that new requests start with.

### 2. Add an Anthropic API key (optional)

Open **Settings**, paste the key and choose **Save key**. That is the whole setup. The app picks the
Claude model for you, the newest Claude Opus your key offers, for requests and for project plans,
and the page says which it is. Every other setting has a value already.

Without a key, everything works except plain-language requests, project plans and the screenshot
fallback.

### 3. Look at the spending limit (optional)

The Settings page shows one more thing: **Monthly spending limit for Claude**, in US dollars, $200
to begin with. When this month's estimated cost reaches it, every call to Claude stops: requests,
plans and the queue's own. Nothing calls Claude again until you raise the limit or the next month
begins. Pulls that need no help from Claude carry on. Set it to what you are comfortable with, or
to 0 for no limit, and choose **Save settings**. See [The spending limit](#the-spending-limit).

### Everything else is chosen for you

**Show advanced settings** opens the rest: the models, what Claude may see from a page, the step
limits, pacing, the library, diagnostics and deleting data. CodePull has chosen values that work,
and you do not need to change any of them. Two are worth knowing about:

- **Let Claude look at the page when CodePull cannot find a section on it** is on. When the reader
  cannot place a section, the app sends Claude screenshots of that page, which show code text. Turn
  it off if you do not want that; see [When Claude looks at the page](#when-claude-looks-at-the-page).
- **Model for requests** and **Model for project plans** say **Automatic**, with the model that
  stands for. Pick another from the list if you want one.

## Ask for a section

Open **New request** and choose **Quick pull**.

### By section number

1. Choose **Enter exact section**.
2. Pick the **Jurisdiction** and the **Code** from the lists, or type their names as they appear in
   the page address, for example `california` and `ca-electric-code-2022`. A state of two words is
   joined by an underscore in the site's addresses (`north_carolina`, `new_york`). Picking it, or
   typing its name (`North Carolina`), writes it that way for you.
3. Enter the **Edition (year)** and the **Section**, for example `2022` and `695.3`.
4. Leave **Scope** at *Whole section with its subsections* unless you want less. `695.4(B)` with
   *One subsection* asks for that subsection alone.

   A code a state wrote itself may number its sections with a word in front, as Wisconsin's
   plumbing code prints `SPS 381.01`. Enter it as printed, with or without the space. Do not put a
   model code's name in front of a model code's section number: enter `903.2`, not `IBC 903.2`.
5. Leave **Text basis** at *As adopted by the jurisdiction* unless you want the unamended model code.
6. Pick the **Source account** and the documents you want, then choose **Start**.

The first time you pick a jurisdiction, the app reads the site's list of codes for it. That is one
page load, so it waits its turn in the pacing.

If the app says the site has no list of codes for a place you can see on UpCodes, open that list in
the account window and look at its address. Type the part after `/codes/` as the jurisdiction, for
example `north_carolina` from `up.codes/codes/north_carolina`.

### By page address

Copy the address of the section's page from your browser and paste it into the request box. An address
that ends in `#695.3` names the section. Choose **Start**.

This is the surest way to get exactly the page you are looking at.

### In plain words

Type what you need: "fire pump power sources in the California Electrical Code 2022". Choose **Start**.

Claude works out the code, the edition and the section, and checks the page's title and adoption
banner before anything is pulled. If something that matters is unclear, such as which edition, it asks
one question. Choose an answer and **Send answer**.

### A whole code

Choose **Whole code** on **New request** to pull an entire code, one PDF per chapter and appendix.

1. Pick the **Jurisdiction**, the **Code** and the **Edition (year)** as for a section. There is no
   section to enter.

   Some codes a state wrote itself are listed with no year, and their pages print none either
   (Wisconsin's plumbing code, for one). Picking such a code clears the edition box and says so.
   Enter the year you want the pulls filed under in your library: the pages are read anyway, and
   each pull's note says the page printed no year and the year is the one you gave. When the code's
   title does print a year, the year you enter must match it, or match the year in the code's address
   on the site. A state may title a model code by the year it adopted it: North Carolina's 2024 fire
   code is the 2021 International Fire Code, at an address that ends `ifc-2021`. Picking it fills in
   2021; its chapters are read under 2021, and each pull's note says which year the title prints.
   Enter the title's year instead to file the pulls under it.
2. Leave **Text basis** at *As adopted by the jurisdiction* unless you want the unamended model code.
   Model text is labelled only on pages whose banner says the code is adopted without amendments.
   Every chapter is pulled either way: a chapter whose page does not say so is saved as the
   jurisdiction's adopted text, and its note says why.
3. Pick the **Source account** and the documents you want, then choose **Read the contents**.

The app reads the code's contents (one page load, or the list it saved in the last week) and opens a
draft plan. The **Whole code** panel lists every chapter and appendix in the contents' order:

| Shown as | Meaning |
|---|---|
| To pull | One job, one PDF |
| Reserved | The contents print it as reserved. No job, no page load, no document |
| Deleted | The contents strike it through, as the site marks a chapter the jurisdiction deleted from the code it adopted. No job, no page load, no document. It is listed as DELETED in the bundle and in `GAPS.md` |
| Cannot place | The contents give it no number to pull it by. It is listed as a gap in the bundle |

Chapters a state numbers with a word in front, such as "Chapter SPS 381 Definitions and Standards"
and "Chapter SPS 382 Appendix", are pulled like any other chapter and are named that way in the
plan, the queue and the library.
| Not hosted | The contents list it with no link to a page, as a site does for a chapter or annex it does not host (NFPA 70's informative annexes, for example). No job, no page load. It is listed as a gap in the bundle and in `GAPS.md` |

The bar at the bottom says how many chapters will be read, one page load each, and about how long that
takes at your pacing. A whole code is often a few dozen page loads; at 40 an hour that can be most of
an hour or more, and the bar says when the hourly or daily limit sets the pace. Nothing is pulled
until you choose **Approve & run**.

Each chapter then runs through the queue like any pull, with the same pacing and stops. Before a
chapter is read, the app scrolls through its page once, from the top to the end, because a long page
may load the rest of its text only as it is scrolled (see [The pull queue](#the-pull-queue)). The
chapter's PDF then ends where the page ends. If the page kept loading, offered the rest behind a
button, or the account window did not draw while it scrolled, the chapter is still pulled, marked
**Needs review** with that reason, and ends with a gap mark. A page that takes text away at the top
while more arrives at the bottom never holds the whole chapter at once: that chapter stops with a
reason instead of being read in pieces. A chapter
whose page turns out to print it as reserved finishes with no document and says so. So does a
chapter whose page shows no code text, only the site's notice about how amendments are shown, while
the contents beside it strike it through: it ends as **Deleted by the jurisdiction (no text)**, is
not a stop, and does not count toward stopping the account. A chapter that cannot be pulled stops
with a reason, like any pull. When the jobs are done, **Export bundle**: its
`INDEX.md` has a **Chapters** table listing every chapter as TEXT, RESERVED, DELETED or GAP, with its page count,
what the checks found, its file and the PDF's checksum. The chapter files are numbered in the order the
contents give (`01-…`, `02-…`), so a folder lists them in the code's order.

To pull just one chapter or appendix, use **Enter exact section** with **Scope** set to *Chapter* and
the chapter number (or the appendix letter) as the section. A chapter entered by a section in it,
such as `101` for Chapter 1 or `A101` for Appendix A, is pulled as that chapter once the app has read
the code's contents, and the pull's note says so.

### After you choose Start

The request shows what is happening, one line at a time, and how many steps and tokens it has used.
**Stop** ends it. A pull that needs a new page waits for the pacing, so allow up to half a minute per
page. You can leave: the pull keeps running in the queue. Once the request has ended, **×** puts its
panel away.

A request has a limit on its steps (40; 60 for a project plan), high enough that an ordinary
request never reaches it. A step is one call to Claude: it reads what its tools found so far and
decides what to do next. Tokens are not capped. At the step limit, or after 60 minutes of work, the
request stops and asks whether to continue with another allowance of the same size. The step limits
are under **Settings → Show advanced settings**.

If the request stops and says **Claude is stopped**, this month's spending limit was reached. Raise
it in **Settings**, then choose **Continue**. See [The spending limit](#the-spending-limit).

When it finishes you get a summary: what was pulled, from which code, edition and jurisdiction, when,
and anything that was blocked. **Open pull** shows the section. **Edit and start again** puts the
request back in the box.

If the section was already in the library, you get that copy and its pull date. Tick **Pull again even
if the section is already in the library** under **Options** to fetch it fresh.

### The lists under the form

**Recent requests** and **Recent pulls** sit under the request form. Choose a list's title to fold
it away; the app remembers. **×** on a row takes that entry off the list, and **Clear list** takes
them all off. Nothing is deleted: a pull stays in the library, and a request keeps its plan, its
pulls and its cost. A request still working, or waiting for your answer, stays listed until it ends.

## Read a pull

Opening a pull shows the section as it will print, with its details beside it.

Figures, diagrams and equations appear as the pictures the page drew, at the size the page printed
them. If a picture could not be captured, a gap mark stands in its place and the pull says why. A
picture is never kept with something else drawn over it, such as a bar fixed to the top of the
window, a chat button or a tooltip: the app moves the figure clear of it in the window, and if it
cannot, the figure stays a gap. A picture that loads only when it comes into view is waited for; it
is never taken for a small icon and left out. So is a picture the page is still bringing in when the
section is read, for up to a minute.

Tables keep the alignment the page gives each cell: a column the page centres, or sets to the right,
is centred or set to the right in the PDF and in Word. An equation stays on the same page as its
"For SI:" line and the "where" that explains its terms, as a label such as "Exceptions:" stays with
what follows it.

For a pull marked **Needs review**, each flagged block (a gap, or a block a check points at, such as a
heading with no text under it) has a picture of the source page beside it, outlined, captioned *On the
source page*. Compare the two and you are done in seconds. These pictures are taken when the section
is read and kept only in your library: they are never printed in a document, exported, bundled or sent
to Claude. If the account window did not draw the page at that moment, the block has no picture.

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
| Source pictures for review | How many flagged blocks have a picture of the source beside them. Skipped when nothing was flagged |

A pull marked **Needs review** passed its checks but has something for you to look at: a gap where a
figure could not be captured, a control inside a sentence, a marker that had to be worked out, or a start and end
Claude pointed to on a screenshot. Open the reason, compare
with the page, and choose **Mark as reviewed** when you are satisfied.

**Cross-references** lists other sections of the same code that this one points to, and says for
each whether it is part of this pull, already in your library, or not pulled. **Queue pull** fetches
one. **Source-standard pointers**, such as `[20:9.2.2]`, point into another standard. They are listed
and never followed, and so are federal regulations such as `29 CFR 1910.1000`.

**Model text.** A pull is marked as model text only when the page's banner said the code is adopted
without amendments at the moment it was pulled. The banner is shown as printed. A model-text request
is pulled whatever the banner says: when the page does not say *without amendments*, the pull is
saved as the jurisdiction's adopted text, and its note says whether the banner said *with
amendments* or no such banner was found.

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
text changed, the new pull says so. The same button is on every row of the library, to pull several
sections again without opening each one (see [Pull sections again](#pull-sections-again)). **Make documents again** rebuilds the PDF and Word file from the
saved copy without visiting the site. The same saved copy always makes the same file, so a document
that comes out unchanged is kept as it was; one that changed replaces it, and the earlier file is kept
as an earlier version. It also repairs: a PDF or Word file that was changed or deleted in the library
folder is put back as it was verified, after which exports work again.

**Remove** moves a pull to the trash (see [The trash](#the-trash)). If it was the current pull of its
section and an earlier version is kept, that version is current again and the app tells you. Nothing is
deleted until you empty the trash, so a pull removed by mistake can be put back.

## Plan a project

Open **New request** and choose **Project plan**.

### Write the notes

Say what you know. The more of this you include, the better the draft:

- Where the project is: city, county, state.
- Which codes and editions apply, if you know them.
- What the building is: use, number of storeys, height, area, construction type.
- What is in it that codes care about: sprinklers, standpipes, a fire pump, generators, battery
  storage, hazardous materials, high-piled storage.

Choose **Start**.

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

A whole chapter or appendix is named by its designation (`9`, `11B`, `A`). When the app has read the
code's contents, an item that names one by its first section (`901`, `A101`) becomes that chapter,
and one the contents do not list is sent back to Claude with the list of what they do list.

**Cross-references.** Three numbers control how far the plan grows when pulled sections point to
others:

| Setting | Default | Most |
|---|---|---|
| Levels to follow | 1 | 2 |
| Most added from one section | 5 | 10 |
| Most sections added in all | 15 | 40 |

A section the pull already holds is not added: a whole chapter that points to its own sections adds
nothing for them.

**Open questions.** What Claude could not settle from your notes. Add what you know and choose
**Re-plan** for a new draft, or answer them for yourself and carry on. A new draft keeps the
sections you added by hand and the cross-references you ticked, after Claude's own, and a plan
title you typed. A title you never changed is replaced by Claude's new one. Do not put a
password or a key into a title, a fact or a reason: a plan that holds one is not saved.

### Approve and pull

The bar at the bottom says how many sections are selected, how many are already in your library,
how many page loads the rest will take and about how long that is at your pacing. It also says what
Claude may cost: nothing for a section the app finds by itself, the most it can cost if every pull
needed Claude's help, and, once you have 10 finished pulls, about what it is likely to cost at the
rate of your recent pulls. If Claude drafted the plan, it says what drafting cost. Choose **Approve &
run** to send the ticked sections to the queue. Nothing is pulled before that. **Save draft** keeps
the plan for later.

Sections already in the library are reused, unless you tick **Pull again even if it is already in the
library**. The plan shows its progress, and **Open queue** takes you to its pulls.

### Export the bundle

When the plan's pulls are done, or as far as they will get, choose **Export bundle** and pick a
folder. Read `GAPS.md` first. It lists, in this order:

1. Pulls that stopped and need you, with the reason and what to do.
2. Pulls that failed.
3. Sections that were not pulled.
4. Chapters printed as reserved (for a whole code).
5. Chapters deleted by the jurisdiction: struck through in the contents, with no code text (for a
   whole code).
6. Chapters the site does not host: listed in the contents with no page (for a whole code).
7. Pulls that need review.
8. Gaps inside pulls.
9. Notes, such as a subsection that was pulled as part of its parent.
10. Sections reused from the library, with their dates.
11. Cross-references that were not followed, and why.

`INDEX.md` lists every section with its reason, its page count and its PDF's checksum; for a whole
code it also has the **Chapters** table. `FACTS.md` holds the facts and your notes.

`COMBINED-with-contents.pdf` holds every section document in one file, in the plan's order, after a
contents page CodePull makes. The contents page gives each section's number and heading, the code it
is from, and the page of the combined file it starts on. Each section keeps its own page numbers,
because its pages are the verified ones, unchanged. The file is bookmarked by section, and the app
checks every page against the section's own PDF before saving it.

**Save ZIP** packs the folder into one file. **Show in folder** opens it.

### Reissue documents

After an update that improves how documents are made, choose **Reissue documents** on the plan (or on
its row in **Project plans**). The app makes every document of the plan's last bundle again from the
saved copies, without visiting the site, and writes a new bundle beside the delivered one.

- A document whose content is the same as the copy you delivered is not rebuilt: the new bundle holds
  the delivered file.
- A document that changed is rebuilt and verified. The library keeps the earlier file as an earlier
  version.
- The new bundle's `INDEX.md` says so at the top. `INDEX.csv` and `manifest.json` give, for each
  document, the delivered checksum, the current one and **Reissued** yes or no.
- The delivered bundle folder is not touched.

No document says it was reissued.

## The pull queue

**Pull queue** lists every pull, newest first, with filters for state, account and plan.

Each account works through its own pulls one at a time, and two accounts can work at once by
default.

When a section has a figure, a diagram or an equation, its account window appears for a moment,
without taking the focus, while the app captures the picture, and hides again. A hidden window draws
nothing, so this is the only way to keep the picture. The same happens to keep a picture of the source
beside a flagged block.

You can minimize an account window at any time. It stays on the taskbar while pulls go on. Only when
the page must be drawn (a figure, a whole chapter scrolled to its end, or a screenshot for Claude)
does it come up for that moment, without taking the focus, and then it goes back down by itself.

The window also appears while the app scrolls through a page once, from the top to the end, before
it reads a whole chapter, and before it reads a section when the section, its end or one of its
pictures is not on the part of the page loaded so far. A long page may load the rest of its text only
as it is scrolled, and a hidden window runs nothing that would load it. A window that your other
windows cover keeps drawing, so you can work elsewhere while it scrolls. Scrolling loads no page
itself and is not counted against the page-load limits; the page's own scripts fetch the rest of the
chapter, as they do for a person reading down it. A page is scrolled through once per load, so other
sections of it are read at once. **Pause all**, a site-wide stop, or opening the account window
yourself ends the scrolling at once. A very long chapter can take a minute or two.

A chapter page with many or slow pictures is read as soon as its text is there, without waiting for
the rest of the page. A section waits only for its own pictures that are still arriving, at most a
minute. If the page is loaded again, or the site shows another chapter in it, while a pull is reading
it, the pull stops with "The page changed during capture" and can simply be run again.

**Pacing** shows, for each account, the page loads this hour and today against the limits. When an
account reaches a limit, its pulls wait until the limit allows another page. A section on a chapter
page that is already open is still pulled, because it needs no page load.

**Pause all** stops everything at once. A pull that was running goes back to waiting. Choose
**Resume** to carry on.

### What Claude costs

Most pulls cost nothing in Claude. Claude is asked about a pull only when the app cannot find its
page: first to search the code's contents, then, unless you turned **Let Claude look at the page**
off, to look at the page. Neither has a token limit. The search has 24 steps and the look 40; if
either runs out, the pull stops for you like one CodePull could not find.

While pulls are waiting or running, the **Claude cost** panel shows three figures, which update as
each of Claude's replies comes in:

- **Spent so far**: what Claude has cost on these pulls, and the tokens.
- **Likely for the rest**: the pulls still to run, at what Claude cost per pull over your last 200
  finished pulls. It appears once 10 have finished.
- **Left under your limit**: your monthly spending limit less what Claude has cost this month, for
  all of its work. This is the most Claude can still cost this month.

The panel covers every plan and request with pulls still open. Filter the queue by plan to see one
plan's figures. While Claude works on a pull, a line under the figures names it and shows its cost so
far, and the same line appears on the pull. A pull Claude was asked about keeps its cost, and each
plan's progress line shows its total. **Claude settings** opens Settings, where the spending limit
is.

These are estimates from the price list in the app, not a bill. If the list has no price for your
model, amounts show as unknown, and so does work Claude already did on such a model (or "over" the
part that had a price). Without an API key the queue never calls Claude: a pull it cannot find
stops and waits for you, and the panel says so.

### The spending limit

The monthly spending limit in **Settings** is a kill switch for everything Claude does. Before each
call to Claude the app adds up what Claude has cost since the first of the month. Once that reaches
your limit:

- No call to Claude is made, for a request, a plan, the queue's search for a page or a look at a
  page.
- A request or plan that was working stops before its next step and asks. Raise the limit and choose
  **Continue**, or **Stop**.
- A new request or plan does not start, and says why. An exact section or a page address still
  works: those never use Claude.
- The queue keeps pulling what it can read by itself. A pull it cannot place stops with **Claude is
  stopped** in its reason. After you raise the limit, **Retry** asks Claude as usual.
- The top bar says **Claude stopped at your limit**.

It lifts when you raise the limit and save, or when the next month begins. The call that carries the
month past the limit finishes, so the month can end a little above it. The cost is the app's
estimate from its price list; a model with no listed price counts as nothing. **Delete all content**
keeps the month's usage, so it does not reset the limit.

### Pulls that need attention

A pull that stops shows a reason and the buttons that deal with it.

| Reason | Buttons |
|---|---|
| Sign-in expired | **Sign in** opens the account window. Sign in, choose **Done**, and the pull continues. With a saved password this shows only when the app's own sign-in did not work; the pull says why |
| Subscription needed | Check the subscription. **Retry** once it is sorted |
| Human check | Complete the check yourself in the account window. Then **Resume account**, and **Resume** on the banner |
| Asked to slow down | Wait. Then **Resume account**, and **Resume** on the banner |
| Section not found | Check the number. Or start a new request with the page address. Claude has already searched for the page and, unless you turned **Let Claude look at the page** off, tried to find the section on a screenshot. If the reason says **Claude is stopped**, raise the spending limit in **Settings**, then **Retry** |
| Page not recognised: "The page text and the captured text differ" | The reader and the page disagree about the text, so nothing was saved. The message says where (a part of the section, a table or running text, how far in), never the text. **Retry** reads the same page and ends the same way: it helps only after an update. A table with a heading row in the middle, or notes written before its rows, stopped pulls this way until `upcodes@2.7.4`; **Retry** those after updating. Otherwise export diagnostics and send them, with what the page shows at that place (a collapsed box, a box to type in) |
| Page not recognised | **Capture by hand**. Consider saving a page outline and exporting diagnostics. If you turned **Let Claude look at the page** off, the stop says when it could help; turn it on, then choose **Retry** |
| Check failed | The page was read, but the PDF or Word document made from it did not read back the same, so nothing was saved. The pull names the document, the page, the block and the character that differ, never the text. **Retry** reads the same page and ends the same way: it helps only after an update. Export diagnostics from **Settings → Advanced** and send them with the message |
| Network problem | **Retry** |
| Failed: "The page did not answer CodePull" | The page loaded but was too busy to be read, or never finished loading. **Retry** loads it afresh; if it repeats, look at the page in the account window |

If three pulls in a row on one account cannot be read, the account itself is stopped, so the queue
does not keep loading pages from a site that has changed or is failing. Look at the site in the
account window, then choose **Resume account**. A pull that ends **Check failed** does not count
toward this: its page was read, so the account's other pulls carry on.

A pull marked **Needs review** says why under it. Two reasons are about where a chapter ends:

- "The page prints no numbered sections under this heading": the chapter lists its text under names
  instead of numbers, as a chapter of referenced standards does. Everything after the heading in the
  same part of the page was kept. Check where it ends.
- "Only the heading of this chapter was found": the rest may not have loaded. Open the page in the
  account window, look, and pull it again.

A stopped pull is never retried by itself, and never moves to another account by itself.
**Re-assign to…** lets you move it to another of your accounts. **Cancel** drops it.

- **Asking again for a stopped pull** does not queue it a second time. The new request joins the
  stopped one and tells you so. Choose **Retry** on it here.
- **A page that gives far less than the pull you hold** (fewer than half its lines) is not saved
  over it: the pull stops as **Page not recognised** and says how many lines each has. Open the
  page; if it really is that short now, **Capture by hand** saves it.
- **Retry on a failed pull** says so when the same pull is already in the queue as another job. Use
  that one, or cancel it first.
- Pulls are listed plan by plan, newest plan first, in each plan's own order. A pull two plans wait
  on is one row, and says so. **Pause all** and **Resume** work at any moment, also while something
  else is still running.

A human check or a slow-down response stops every account, not only the one that met it. The banner
at the top stays until you choose **Resume**.

## The library

**Library** lists every pull with its code, section, jurisdiction (shown in capitals, such as WYOMING), pull date and state.

- **Search** looks in code names, section numbers and the text itself.
- **Filters** narrow by jurisdiction and by status.
- **Export index** saves a spreadsheet of what you hold. It has no code text in it.
- **Prune history** deletes earlier versions beyond the number set in Settings. The current version
  of every section stays, and the trash is left as it is.
- **Trash** shows the pulls you removed. The button shows how many there are, as in **Trash (2)**.
- **Pull again**, at the end of each row, queues a fresh pull of that section and keeps you on the
  list. See below.

### Pull sections again

Read down the list, and click **Pull again** on each row you want fresh: a section that needs
review, one pulled a long time ago, one whose code you know has changed. Each click puts one pull in
the queue. You stay on the library, so you can keep going.

It is the same pull as **Pull again** on a pull's page: the section is read again from the site with
the account it was pulled with, never copied from the library, and the queue paces it like any other
page load. Twenty clicks are twenty pulls that each wait their turn.

- While a pull waits, its row says **Waiting**, or **Waiting · queue paused** while the queue is
  paused. **Undo** beside it takes it back out of the queue.
- While it runs, the row says what it is doing: **Finding the page**, **Reading the section**,
  **Checking the documents**.
- When the new pull is saved, the row updates where it is, with the new date and status, and lights
  up for a moment. It does not jump to the top of the list while you are on the screen, so nothing
  moves under your mouse; the newest-first order comes back the next time you open the library. A
  ticked row stays ticked.
- If the pull stops, the row says why (for example **Sign-in expired**). Click it to open the queue
  and deal with it there.

Some rows have no button. The sample has nothing to pull. A partial pull is made from a whole
section, so pull the whole section again and then keep only some parts again. A section already in
the queue shows where it is instead, and **Undo** appears only for pulls you queued from the
library that nothing else has asked for since: taking one out of the queue would take it from every
request waiting on it. If the account a pull came from was removed, the button is greyed; start a new request to
pull it with another account.

### The trash

When you remove a pull, it leaves the library but its PDF and Word files stay on disk. It waits in the
trash. Open **Trash** in the Library to see each removed pull with its section, jurisdiction, pull date
and the time you removed it.

- **Put back** returns a pull to the library with its documents as they were. It is the current pull of
  its section again, unless a newer pull of the same section has been saved since; then it comes back as
  an earlier version, and the app tells you so.
- **Empty trash…** asks first, then deletes the PDF and Word files of every pull in the trash. After
  that they cannot be put back; pull the section again if you need it. Emptying the trash never touches
  the pulls in your library or files you exported to your own folders, and removed pulls stay readable
  in plans and history.

If you have never removed a pull, the trash is empty and there is nothing to delete.

### Combine pulls into one PDF

1. Tick the pulls you want. The box in the header ticks every row shown. Hold **Shift** and click a
   box to tick every row between it and the one you ticked last. Ticks stay while you search or
   filter, so you can gather pulls from several searches.
2. Choose **Combine into one PDF…** in the bar at the bottom. It needs at least two.
3. Check the order. **By code and section number** sorts by jurisdiction, code, chapter and section
   number, reading numbers as numbers (903.3, then 903.3.1.1, then 913.2, then 1001.1). A chapter pull
   comes before its own sections. **In the order you ticked them** keeps your order. To set your own,
   drag a row or use its arrows; **Sort by code and section again** undoes that.
4. Read the notices. A yellow notice means a ticked pull's text is already inside another ticked
   pull (a section inside a chapter, a subsection inside its section) and would print twice; choose
   **Leave it out**. Pulls that need review or are older than your staleness setting are pointed out
   too, and combined as they are.
5. Choose **One PDF** (with a `.pull.json` beside it) or **A folder** (the combined PDF, each section's
   PDF and Word document, `INDEX.md` and `manifest.json`, like a plan's bundle). The name you type
   names the file or folder only; it is never printed.
6. Choose **Combine and save…** and pick where it goes.

The PDF is a contents page, then each section's verified pages, unchanged, with a bookmark for each
section. Every page is checked against the section's own PDF before the file is saved, and nothing is
loaded from the site. The picture on the right of the dialog is the contents page as it will print,
with the page each section starts on. **Show in folder** on the notice afterwards opens where it went.

## Accounts

| Button | What it does |
|---|---|
| **Open sign-in window** | Shows this account's browser window. Anything the app was doing with this account stops until you choose **Done** |
| **Check now** | Reads the open page again to see whether you are signed in. A page that shows neither a sign-in form nor proof of a sign-in leaves the account as it was |
| **Resume** | Clears a stop on this account after you have dealt with it. Nothing else clears a stop: not closing the window, not a sign-in check |
| **Make default** | New requests start with this account |
| **Save password…** / **Change password…** | Keeps the account's UpCodes password, encrypted by your operating system, so the app can sign in again by itself |
| **Forget password** | Deletes the saved password. The account stays signed in until the site signs it out |
| **Rename** | Changes the label. Earlier pulls keep the label they were made with |
| **Save page outline** | Saves the structure of the page in this account's window, with no text, for troubleshooting. It also says where each adoption label ("Adopts With/Without Amendments") sits, carrying only which of the two it is |
| **Clear browser data** | Signs this account out and clears its cookies and cache |
| **Remove** | Deletes the account and its browser data. Its pulls stay in the library. Cancel or finish its waiting pulls first |

## Saved passwords

With a saved password, a sign-out does not stop your pulls. When UpCodes signs the account out in the
middle of a pull, the app opens UpCodes' own sign-in form, types the saved email and password the way a
keyboard would, and lets the pull continue once UpCodes shows you signed in.

- It does this once per sign-out. If UpCodes refuses the password, asks for a verification code, shows
  a human check, or sends the account to Google, Microsoft or Apple to sign in, the account stops and
  the pull says why. So does a second sign-out within half an hour of the app signing in.
- The password is kept in a file your operating system encrypts. It is never shown again, never
  written to the log or the database, and never sent to Claude.
- The app types it only into UpCodes' own page, and only into the password field, after checking both.

**Change password…** replaces it. **Forget password** deletes it.

## Capturing a pull by hand

The app reads pages by itself. Capture by hand is for a pull it could not read, or for a waiting pull
while you have paused the queue. Choose **Capture by hand** on the pull.

1. Choose **Open source page**. The account window opens, on the section's chapter if the app knows
   it. Anything the app was doing with this account waits until you choose **Done**.
2. Find the section. You can simply leave the page that prints it open, or highlight it from the
   first character of its heading to the end of its last line.
3. Back in CodePull, choose **Capture selection**.

The app reads what you highlighted. With nothing highlighted, it finds the requested section on the
open page and reads that. Either way the same checks run. If the section is not on the open page, the
pull says so and nothing is saved.

For a model-text request, first highlight the adoption banner on the page and choose **Use selected
banner** in the account window's toolbar, so the banner on record is one you pointed at.

## When Claude looks at the page

**Let Claude look at the page when CodePull cannot find a section on it** is on unless you turn it
off, under **Settings → Show advanced settings**. Screenshots show code text, and they go to the
Anthropic API: turn it off if you do not want that.

With it on, when a pull's page cannot be read, or its section cannot be placed, the app shows Claude a
screenshot of the page with numbered marks: red on text blocks, blue on links. Claude points at
numbers. It can open a link to another chapter, scroll, and mark where the section starts and where it
ends. The app checks every choice, opens only code and chapter pages at the usual pace, and reads the
section's text from the page between the two marks, with the same checks as a capture by hand.

The account window appears without taking the focus while this happens, and hides again afterwards.

A section found this way is saved with **Needs review** and a note: compare where it starts and ends
with the page before relying on it. If Claude cannot find the section in 40 steps, the pull stops with Claude's one-line reason. It
also stops, with a reason, if Claude answers a step without pointing at anything, or when this
month's spending limit is reached. What the look
cost shows on the pull and in the queue's **Claude cost** panel.

## When something goes wrong: diagnostics

CodePull keeps an activity log while it works. **Settings → Show advanced settings → Export
diagnostics** saves it in a ZIP, with a summary that shows what each run did. Send the ZIP with a
description of what you saw. It holds no code text, nothing you typed into a request or a plan,
nothing Claude wrote, no passwords, no API key and no account names. Page addresses are kept without
anything after a `?`.

Open **SUMMARY.md** first. For each plan, newest first, it lists every pull with:

| Column | What it shows |
|---|---|
| Outcome | Saved (verified or needs review), reused, reserved, deleted by the jurisdiction, stopped with its reason, failed with its kind of fault, cancelled or still waiting |
| Total | How long the pull worked, over every time it ran |
| Pacing | Time waiting for its turn to load a page. This is CodePull keeping to your pacing settings, not a fault |
| Loading | Time the site took to send the page |
| Scrolling | Time scrolling through a chapter so all of it loaded |
| Pictures | Time waiting for figures the page was still fetching, saving them, and saving pictures of flagged blocks for review |
| Checking | Time making the PDF and Word documents and reading them back |
| Claude | Time Claude spent searching for the page or looking at it, and what that cost |
| Other | Reading the page, saving pictures, and the rest |
| Notes | Why it ended as it did: the review codes, the check that failed and where (for example `V2 p7 b0412`: page 7 of the PDF, block b0412), the pages opened that did not hold the section, when it went back to the queue (paused, your window opened, the page-load limit), and whether it was still working when you exported or was cut off when the app stopped |

Under each plan, a line says why its pulls need review, counted by code, and which were slowest.
Below the plans are Claude's recent runs (what each was for, why it ended, steps, time, tokens,
cost, the tools it used and any that failed) and every kind of problem logged, with how often and
when.

The other files hold the same as data, for a developer: `runs.json` (each plan and pull),
`queue.json`, `pulls.json` (what each saved pull's checks came to), `claude.json`, `problems.json`,
`environment.json` (versions, settings, account states, pacing) and `logs.jsonl`, the activity
log itself. `README.txt` in the ZIP says what each file is.

**Save page outline**, in **Accounts** with that account's window on the page, saves the structure of
the page you are looking at, with no text. Send it too when a page was read wrong.

## Starting over

**Settings → Show advanced settings → Data and diagnostics** has two ways to start over.

- **Delete all content** deletes every pull and document, every plan, the pull queue, every request
  and the activity log. Your settings, API key, accounts, saved passwords and sign-ins stay, and so
  do the code lists the app has read and this month's Claude usage. Pulls in progress stop first.
  Type DELETE to confirm. The app keeps running. The copies of the database made before an update
  (`app.db.bak-<n>`) go too: they hold your pulls as they were. If a document is open in another
  program, everything else is deleted, you are told, and that document goes the next time the app
  starts.
- **Wipe all data** removes everything, including the key, saved passwords and every account's
  sign-in, then restarts the app. Type WIPE to confirm. It restarts also when a document is open
  elsewhere; that document goes at the next start.

Neither touches files you exported to other folders.

## Updating CodePull

Open **Settings → About** and choose **Check for updates**. CodePull asks GitHub for the latest
release, once, and only when you choose the button. The answer appears under the button:

| You see | What it means |
|---|---|
| **You have the latest version** | Nothing to do |
| **CodePull x.y.z is available** | A newer version is out. The panel shows when it was published, the installer to download and, under **What is new**, its release notes |
| **This copy is newer than the latest release** | You are running a build from source that is ahead of the last release |
| **Could not check for updates** | The reason follows: no connection, a firewall or proxy that blocks `api.github.com`, or GitHub limiting checks from your network for a while (it says how long) |

To update:

1. Choose **Open download page**. The release's page on GitHub opens in your browser.
2. Download the installer the panel names, `CodePull-Setup-<version>-x64.exe` on Windows.
3. Quit CodePull, then run the installer. Windows SmartScreen warns because the installer is not
   signed; choose **More info → Run anyway**.

The new version installs over the old one. Your library, accounts, saved passwords, plans and
settings stay in the same data folder, and the new version opens them. Pulls waiting in the queue
are still waiting, each on its own account.

CodePull never checks, downloads or installs an update by itself. The check sends GitHub this
version's number and, like any web request, your network address. It sends nothing about your work.

## Good habits

- **Check the first pull from any code against the page.** Each code may print its sections a little
  differently. Once one pull from a code looks right, the rest are read the same way.
- **Leave the pacing alone.** It is set to what one careful person does. Lower it if you like. There
  is rarely a reason to raise it.
- **Leave the advanced settings alone unless you have a reason.** They are chosen to work. The one
  setting worth a look is the monthly spending limit.
- **Use the page address when in doubt.** It removes any question about which page is meant.
- **Read `GAPS.md` before handing a bundle to anyone.**
- **Treat the plan as a starting list.** It tells you what to read, not what the code requires.
