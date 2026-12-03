# 2. Read the section from the rendered page, by structure

**Status:** accepted. Needs validation against the live site (see [live validation](../live-validation.md)).

## Context

The text must be verbatim. The site's markup is not ours and will change. Class names, element ids
and private data endpoints are the least stable things on a page.

## Decision

Read the rendered document inside the page's isolated world, and locate a section by what is
**printed**: a heading whose text starts with the section number, set as a heading either by its tag
or by being a short, fully bold block. The section runs to the next heading of the same or a higher
level. Formatting comes from computed style, not from class names.

The reader returns two things: its own lines, and the text Chromium would select over the same range.
The tree is built only when the two agree letter for letter.

## Why

- Printed headings are the one thing a code site cannot change without changing the code.
- Computed style survives a redesign that renames every class.
- The comparison against Chromium's own selection catches the failure that matters most: the reader
  silently skipping or duplicating text.
- Reading the page the user is entitled to see, through their own session, involves no private API.

## What the reader does with things that are not code text

| On the page | Result |
|---|---|
| Navigation, toolbars, banners, sidebars, footers | Never read |
| Buttons and links that are only controls | Dropped |
| A control inside a sentence (a defined term) | Text kept, capture flagged for review |
| Hidden or icon-font text | Set aside, counted in the comparison |
| Tables | Parsed, with each cell's formatting runs, in the order the page draws their rows (see [below](#a-table-is-held-in-one-order-and-drawn-in-another)). A nested or graphical table becomes a gap |
| Figures, diagrams, equations (`svg`, `img`, `canvas`, `picture`, MathML) | Kept as the picture the page drew (see below). A gap when it cannot be captured |
| A picture that has not finished loading | A pending gap, never an icon however small its box: the page is scrolled through and read again (see below) |
| Video, frames, embedded objects | Gap |
| Promotion boxes, product carousels, badges, cards of related pages inside a section | Never read (see below) |
| List markers drawn by CSS counters | Resolved from the laid-out page, with their italics or bold |
| A list the page prints with no numbers or bullets (`list-style: none`, nothing generated before the item or inside it) | Each item is a paragraph, with no gap. Added 1 December 2026: every such item used to be recorded as a missing marker, so a pull with nothing wrong asked for review |
| Characters that print nothing: a soft hyphen, zero-width spaces and joiners, a left-to-right mark, a word joiner, invisible operators, a byte-order mark | Left out of every text that is kept, table cells and captions included ([decision 3](0003-documents.md#characters-that-print-nothing)). Chromium's own reading is compared without them too |

## Formatting

Added 19 November 2026. The reader records formatting as the page prints it, from computed style.

- A run of italic or bold text is one span across element boundaries and across the plain spaces
  between two styled words, which print the same either way. Raised and lowered text is never widened
  that way. Links are a separate run, so a defined term that is partly a link stays one italic phrase.
- Superscript and subscript come from `sup` and `sub` and from computed `vertical-align: super | sub`.
  Text is never changed: `1¹/₂` printed as `1<sup>1</sup>/<sub>2</sub>` is stored as `11/2` with its
  two spans, and a printed `½`, `m²` or `®` stays that character.
- Table cells keep their formatting runs when a walk of the cell reads exactly the characters Chromium
  reports for it; otherwise the cell keeps its text without runs, as before.
- A marker keeps its styling: the italics of an amended heading's marker, of a number printed at the
  start of an item, and of a `::marker` or `::before` counter, read from the pseudo-element's computed
  style. A titled paragraph records whether its period or colon sits inside the italic title.
- Added 30 November 2026: a table cell keeps the alignment of the block that holds its text, from
  computed `text-align`: centred, to the right (`right`, `-webkit-right`, or `end` in left-to-right
  text), or, when absent, from the left. A header cell the browser centres by its own style is
  centred, as it shows. Text in a block inside the cell takes that block's alignment.

## Site chrome inside a section

Added 19 November 2026. Some site controls sit inside a section's content. The reader sets them
aside by structure and computed style, never by class name, and only where nothing printed as code
could be inside:

- roles and attributes that are never code text: `complementary`, `banner`, `contentinfo`,
  `marquee`, `alertdialog`, `feed`, and the `carousel` and `slide` role descriptions;
- a box (painted background, two or more borders, or a shadow) that holds no table and no printed
  heading, and that links to a purchase, trial or sign-up page or has a control labelled like one;
- a strip that scrolls sideways, whose picture cards link away from the code;
- a box of pictures that link to another site or to a page of the site that is not a code (a link that
  only wraps a picture, such as a full-size figure, stays part of the figure);
- a short pill of plain words (inline-block, rounded, painted, at most 24 letters), unless it is a link
  or a control, as a styled defined term would be. Bracketed agency tags never match.

What is set aside still counts in the comparison with Chromium's reading of the range. These rules
are drawn from invented fixtures and have not been checked against the live site.

## Pages that load as they are read

Added 30 November 2026. The owner's notes from pulling by hand say to open a chapter, "scroll to the
end so the whole page loads", and only then copy it: a long chapter page may hold only its first part
when it loads, and fetch the rest as the reader scrolls toward the end. A reader that took the page
as loaded would read the first part of a chapter and stop there. Chromium's own reading of the same
range would agree with it, because the rest is not in the document at all, so the comparison could
not catch it.

Measured in Electron: a window that is hidden runs no `requestAnimationFrame`, no `scroll` event and
no `IntersectionObserver` callback, even with background throttling off, while the same window shown
without focus runs all three. A page that loads as it is read therefore loads nothing more in a
hidden window, whatever is scrolled.

A shown window that other windows cover can stop drawing too. On 1 December 2026 the owner's
diagnostics from a whole IBC 2021 run on Windows showed it: every chapter scrolled while they worked
in other windows (the main window included) logged `page.scrolled` with no frames drawn and nothing
loaded (`complete: false`, `waited: 0`) and ended **Needs review**; every chapter scrolled while the
account window was in view was complete. Chromium on Windows treats a fully covered window as hidden
(native window occlusion). The app therefore starts with `disable-backgrounding-occluded-windows` and
the `CalculateNativeWinOcclusion` feature turned off (`src/main/index.ts`). This has not yet been
confirmed on the owner's machine: a run with the window covered should now log `complete: true`.

**Decision.** Before a whole chapter is read, and before a section is read when the section, its end
(the next heading) or one of its pictures is not on the part of the page loaded so far, the page is
scrolled through once (`loadWholePage`):

- The window is shown without focus, as for a picture, and hidden again afterwards.
- From the top, the text is moved down most of a screen at a time (`scrollStep`): the document, or
  the box around the printed headings when the document itself does not scroll. After each step
  that changed the page, it waits for the page to settle.
- The end counts only when it stays the end: at the bottom, after a wait, twice with no change.
  Pictures passed on the way are given a moment to arrive. Then the page returns to where it was.
- The page is complete only if frames were drawn while it scrolled (a window that draws nothing runs
  none of the page's loader, so an unchanged page proves nothing there) and no control at the end
  offers the rest ("Load more", "Show more", "Continue reading"). Otherwise the pull is read as the
  page stands, marked for review (`page_not_fully_loaded`).
- A page that loses its first printed headings, or a fifth of its text, while it scrolls keeps only a
  window of itself. It is never read in pieces, because pieces can drop or repeat text: the pull
  stops (`layout_changed`) and says why.
- It loads no page. A pause, a site-wide stop or the user taking the window ends it between steps,
  including while it waits for pictures at the end, and it never returns the page to where it was
  after one of them. It has a time limit: six minutes for a chapter and three for a section, or,
  for a page that is many windows high, the time its steps need at a second and a half each, up to
  25 minutes (`scrollBudget` in `src/browser/pacing.ts`). The fixed limit alone could not be met by
  a chapter much over 3,000 lines however well it loaded: on a live account a chapter of about
  2,000 lines took 364 steps and 217 seconds. `page.scrolled` logs the page's height, the window's,
  the steps that waited for more, the time allowed and whether it ran out.
- A window closed, hidden or minimized while the page is scrolled is shown again, without focus, a
  few times at most. A hidden or minimized window loads nothing more, and the page would pass for
  finished. One the user minimized goes back down afterwards (`lowerAfter`, `stopLooking`), as it
  does after a figure is captured or a screenshot taken. On Windows Electron's `isVisible` is false
  for a minimized window, so "open" (`isWindowVisible`, `interactive`, `sweep`) and "drawing" are
  asked separately: a minimized window is open, never closed, and never drawing.
- It runs once per page: per load and address. Another page shown by a route inside the open one,
  as a site's own router may show another chapter, is a page of its own and is scrolled again. A
  page whose pictures are still arriving is still the same page.

A picture that is slow from the start is part of the page's own load: the section that holds it
waits for it (see "Pages still loading" below). A picture that starts loading as it comes into view,
after the load, can still be arriving at the end of a scroll; that is the case the wait for pictures
at the end of a scroll is for.

A whole chapter is the whole of its page. When its page was scrolled through to a complete end, the
end of the page confirms the end of the chapter (`boundary.pageEnd`), and the document ends with no
gap mark. A section is never confirmed that way: a section that runs to the end of the page may have
a next heading the reader did not recognise, so it is still flagged for a person.

**Rejected.** Reading the page window by window as it scrolls and joining the pieces: a join can drop
or repeat text, and nothing independent checks it. Calling the site's own data requests for the rest
of the chapter, for the reasons above. Scrolling every section's page before every read: a page that
holds the section, its end and its pictures is read at once.

These behaviours come from the owner's notes on the live site and from invented fixtures that load
as they are scrolled; they have not been checked against the live site by an agent.

## Pages still loading

Added 30 November 2026. **Context.** Every page program ran through Electron's
`webContents.executeJavaScriptInIsolatedWorld`, which holds a program until the page has stopped
loading (Electron documents the same for `executeJavaScript`). Chromium counts a page as loading until
every ordinary picture in its first HTML has arrived, and anything else it asked for while loading,
such as a tracker that never settles. Measured with an invented page whose one ordinary picture takes
25 seconds: the page's text was there at once, `open` returned after its usual grace, and no program
ran until the picture arrived. A page whose load outlasts the reader's 30-second wait could stop as
"finished loading without any numbered section headings", and the checks after reading took a page
still loading for a page that had changed.

**Decision.**

- A page program runs as soon as the page is read in (its DOM is ready), while its pictures are still
  arriving. The account view has a small preload (`src/browser/page-relay.ts`) that runs the program
  in the same isolated world, through the renderer's `webFrame.executeJavaScriptInIsolatedWorld`,
  which does not wait. Measured: the same world (state a program keeps between calls is shared with
  the usual way) and the same answers, down to `undefined`, `NaN` and `-0`. The preload gives the
  page nothing, loads no other file, and answers only the main process, from the top document only.
  It is used only while the page is still loading; a page that has finished goes the usual way.
- While another page is on its way in (a navigation has started and has not yet replaced the page,
  failed or been cancelled), or the new page is not yet read in, programs wait as before. Nothing
  reads a page about to be replaced: a submitted sign-in form, for instance, is read again only once
  the site's answer is there.
- A page is the same page while its load and its address without the fragment are the same
  (`pageKey`). The checks after reading compare that, instead of asking whether the page is still
  loading. A new load, or another page shown by a route inside it, stops the pull; pictures still
  arriving, or the site moving the address to another fragment, do not.
- A chapter page that is read in, with no other page on its way, is reused by the next pull from it
  even while its pictures are arriving (`pageReady`), and counts as complete after its scroll.
- A section that holds a picture the page is still fetching with its own load waits for that picture,
  and only for its own, at most a minute, then is read again (`stillArriving`, logged as
  `page.pictures`). A lazy picture, which waits to be seen, and a broken one are not waited for here:
  the scroll and the capture step deal with those. A section without such a picture never waits for
  the rest of the page.
- Signing in with a saved password keeps the old wait. The field is focused only once the page has
  finished loading (`evaluate` with `afterLoad`, within the usual 20 seconds), and `typeInto` still
  refuses a page that is loading, so the password is typed only into a page that has finished.
  Reading the form to see what it asks for runs at once, like any other read.

**Rejected.**

- Running programs through `webContents.mainFrame.executeJavaScript`. It does not wait, but it runs
  in the page's own world, where the site's scripts could see the program and change what it calls.
- The DevTools protocol (`Runtime.evaluate` in a world it creates). A second way into the page
  (decision 5), and a new world for each call, which would lose what the reader keeps between calls.
- Stopping the load (`webContents.stop()`). It would cut off pictures the pull needs.
- Waiting for the whole page's load before reading a section with a picture still arriving. A page
  with many pictures, or a tracker that never settles, would hold every such section to the limit.

Proven with an invented page (`test/fixtures/site.cjs`, chapter 13 of the sample mechanical code);
not yet checked against the live site.

## Pictures

Added 19 November 2026. A figure, diagram or equation is kept as the picture the page drew, never
retyped and never read by a model or by character recognition.

- The reader records where each picture-like element is (its position in the document), its tag and
  the size it is drawn at. An equation's size is the extent of its parts plus a small margin, because a
  block equation's own box spans the column. An equation's characters stay in the comparison.
- After reading, the main process scrolls each element into view, checks it is still the same tag at
  the same size and fits in the window, and captures exactly that rectangle with
  `webContents.capturePage`. No page is loaded and no image file is fetched.
- A window that was never shown cannot be captured, so the account window is shown without focus for
  the capture and hidden again, as the screenshot fallback does. An empty or blank capture, or any
  failed check, leaves the block a recorded gap whose detail says why.
- One pull keeps a bounded number of pictures, because each is brought into view and captured in
  turn: 60 for a section, 600 for a whole chapter (`PICTURE_LIMIT`). One beyond the limit was never
  tried, and its gap says exactly that. Until 30 November 2026 the limit was 60 for every pull and
  the rest were labelled as pictures the window did not draw.
- A capture cut short by a pause, a stop or the user taking the window ends the pull, which goes
  back to the queue. The pictures not yet reached are not gaps.
- Added 30 November 2026. A picture still loading is waited for, for up to three seconds, before it
  is measured: until it has arrived, what the window draws there is not the picture. And nothing
  else may be drawn over it. The page is asked what lies on top at 25 points across the rectangle;
  anything fixed or stuck to the window, a tooltip or a dialog, or anything placed elsewhere in the
  page counts as covering it, while something laid out with the picture in its own block, such as a
  label, does not. A covered picture is moved to the top of the window, then the bottom, then tried
  once more after half a second. A picture with something else in it is never kept: it stays a gap.
  The owner's notes for pulling by hand park the pointer away from links "so no tooltip covers
  text"; a window that appears under the pointer can show a tooltip the same way.
- The same step keeps a picture of the source region of each block a check will flag, for review
  (decision 3). For that the reader records the position of heading-like lines, bold run-ins, items
  with a missing marker, tables and gaps only, so a long chapter's capture stays small.

## Whole chapters

Chapter scope reads from a chapter, appendix or annex heading to the next of any of them, or, once
its page was scrolled through to a complete end, to the end of the page (see above). A page that
prints only a chapter heading is readable when a whole chapter is asked for, so a page that prints
"Chapter 6 [Reserved]" is recognised as reserved rather than as an unknown layout. Reading a whole
chapter may take up to 90 seconds instead of 20, and its block and size limits are larger. The
comparison with Chromium's own reading is the same.

### A chapter with no numbered sections

When no later heading bounds a unit, the reader takes the box around the page's numbered headings
for the box around the code and leaves out what follows it. A chapter of referenced standards has
one numbered heading, its own; everything else is listed under the names of those who publish the
standards. The box around "all the numbered headings" was then the heading's own element, every
line after it was left out, and, the page having been scrolled to its end, the chapter was saved as
one line marked verified (seen on a live whole-code pull, 30 November 2026).

The box now counts only when it holds some text that is not a heading. When it holds headings and
nothing else, the unit is what shares a box with its heading and the text that follows, and the
capture carries `end_without_numbered_headings`, so the pull is marked for review with a sentence
that says its end came from the page's layout, not from a heading. A heading that itself prints
"Reserved" is left alone. A last heading with no text of its own, on a page whose box does hold
text, still takes nothing from outside that box.

A whole chapter that reads as its heading and nothing else, without saying it is reserved, may be a
page whose text never arrived. The site module marks it `chapter_heading_only`, leaves its end
unconfirmed, so the document ends with a gap mark, and has the page loaded afresh for the next read.
It is never a clean pull.

Rejected: refusing such a chapter outright. A chapter that really prints only a heading exists, and
a marked pull that a person looks at loses nothing.

## The contents

Added 30 November 2026. A code's contents page may list a chapter or annex with no link, greyed out,
as one the site does not host; the owner's notes give NFPA 70's informative annexes as an example. A
reader that collected only links would leave such an entry out of a whole code without trace.

`contentsEntries` reads the contents in their printed order: each chapter link, and each entry printed
like a chapter ("Chapter 12", "Appendix B", "Informative Annex C") with no link of its own. Such an
entry is a list item, a row or a definition anywhere on the page (its own text, without the items
nested in it), or a label beside the chapter links inside the box that holds them all, but never a
label printed in the same entry as a chapter link. So a lone hosted chapter beside its unlinked
annexes, and annexes listed apart from the chapters, are both kept. Such an entry is kept as
`TocChapter.unlinked`, with its printed designation and label. It has no page, so it never
becomes an address: the catalog keeps it only in its ordered `listing`, and a whole code records it
as a gap that is never loaded.

## A chapter the jurisdiction deleted

Added 2 December 2026. A whole-code pull of a state's adopted fire code stopped the account: four
chapters in a row ended "no numbered section headings", and the queue stops an account after three
pages it cannot read. The owner looked at those pages. The site's contents, in the sidebar beside
the page, showed each of those chapters struck through, and the page itself held no code text, only
the site's notice about how it shows amendments, with a button to show the unamended text. The
jurisdiction had deleted those chapters from the code it adopted. Seven chapters of that code were
like this.

The decision:

- **The strike decides, never the notice's words.** `domKit().struck` says an element's printed
  text is struck through when every piece of it that holds a letter or a digit sits under a `del`,
  `s` or `strike` element, or under an element whose computed style draws a line through it,
  between the text and the contents entry around it. The notice's wording is the site's and may
  change; a line through a contents entry is how amendments are drawn.
- **On the contents page.** `contentsEntries` marks a chapter link `struck` when its entry is struck
  through. A whole-code plan gives such a chapter no item and never loads it: it is listed as
  **Deleted** in the plan and DELETED in the bundle. Contents that strike every chapter are taken
  for a styling change, and nothing is marked.
- **On the chapter's page.** The root contents may not show the strike, so a chapter page with no
  heading at all is checked once more before it is called a changed layout: `chapterStruck` asks
  whether every contents entry on the page that links to this chapter, and is labelled like a
  chapter, is struck through. When there is at least one and all are, the job ends complete with no
  document (`DeletedChapter`), as a reserved chapter does, and does not count toward stopping the
  account. Otherwise the page is still `layout_changed`.
- **Whole chapters only.** A section asked for inside a deleted chapter is not found, and stops as
  before. Struck text inside a chapter that prints other sections is read as ordinary text: the
  reader does not decide, from styling, which printed words are law. Kept as a caveat in the README,
  with the advice to leave the site's amendment styling hiding deleted text.

Rejected:

- **Matching the notice's words.** They are the site's words, not the code's, and the next release
  may reword them. They are also page text, and page text is untrusted.
- **Leaving every deleted chapter as a stop.** Seven stops on one code, each needing **Resume
  account**, for chapters that are correctly empty.
- **Skipping struck sections inside a chapter.** It would change what the document holds on the
  strength of a style, and a mistaken strike would drop law without trace. Not done until a page
  that needs it has been seen.

## A code a state wrote itself

Added 2 December 2026. A whole-code pull of Wisconsin's plumbing code drafted a plan with nothing to
pull: all ten chapters were **Cannot place**. That code is not a model code with amendments but the
state's own rules. The owner's plan screen and pages showed:

- contents labels "Chapter SPS 381 Definitions and Standards" through "Chapter SPS 387 …", with
  appendices listed beside the chapters as "Chapter SPS 382 Appendix" (and 383, 384);
- chapter addresses `SPS_381_/sps-381-definitions-and-standards#SPS_381_` and
  `SPS_382_APPENDIX_/sps-382-appendix#SPS_382_APPENDIX_`;
- section headings printed "SPS 381.01";
- no year anywhere in the code's title. The 2021 in the request was left from the previous pull.

Every layer assumed a model code's numbering: a chapter number with at most one letter in front, a
section key with no space, a code title that prints the edition year. The decision:

- **A word of two to four capitals in front of the number is part of the number.**
  `chapterDesignation` names "Chapter SPS 381 …" `SPS381` and "Chapter SPS 382 Appendix"
  `SPS382-APPENDIX`, from the label or, failing that, from the address. `canonicalSection` keys a
  section "SPS 381.01" as `SPS381.01`, so the library and the plan match it however it was typed.
  The reader's heading patterns (`DOTTED`, `KEYWORD`, the contents label, the outline marker and
  `markerPattern` in `build-tree.ts`) take the word and the space; `unitKey` in `page.ts` repeats
  `canonicalSection`'s joining, because a page program cannot import, and `test/document.test.ts`
  checks they agree. A word in lower case is prose, never a marker, so the outline's markers hold
  capitals and digits only and the diagnostics stay text-free.
- **Names as printed.** `unitName` gives "Chapter SPS 381", "Chapter SPS 382 Appendix" and
  "§ SPS 381.01"; two capitals stay joined, as an I-code appendix prints "AJ102.1". The library sorts
  `SPS382.30` into `SPS382` and an appendix after its chapter (`chapterOf`).
- **A model code's name is not part of a section number.** "IBC 903.2" was refused before, because of
  the space; it is still refused, now with a sentence that says to enter `903.2`. The list of names is
  `MODEL_CODE_NAME` in `validation.ts`. This refuses a typed request, never a pull.
- **A code title with no year is read, and the year is the user's.** The edition check refused a page
  whose title did not print the requested year. A title that prints no year at all is now accepted,
  and the pull's note says the page printed no year and that the year is the one given when it was
  asked for, so the library label is honest. A title that prints a different year is still refused.
  The request screen clears the edition box when a newly chosen code is listed with no year, instead
  of keeping the last code's year, and says why.

Not seen live, and in [the checklist](../live-validation.md): the section anchor, written
`#SPS_381.01` by analogy with the chapter's `#SPS_381_`; the heading the appendix page prints,
assumed to be its contents label; and how the site's search shows such a code.

Rejected:

- **Dropping the word.** `381.01` alone would sort and match as an I-code section of chapter 3, and
  the documents would not print the number as the code does.
- **Refusing a title with no year.** It refused every page of the code. The owner wants the code
  pulled and labelled, as with the model-text banner on 1 December 2026
  ([decision 3](0003-documents.md)). The note keeps the label honest.
- **Any word in front of a number.** A lower-case word, or one longer than four letters, is the
  start of a sentence far more often than a state's chapter prefix.

## A model code a state titles by its own year

Added 3 December 2026. A whole-code pull of North Carolina's fire code (`upcodes@2.7.1`) stopped
chapters 1 to 5 with "The viewer does not display a code title matching this edition", and the
account after the third. The owner's diagnostics show what is known: the code is at
`up.codes/viewer/north_carolina/ifc-2021`, the plan asked for 2021 (the code list fills the year
from the address), every chapter page loaded with status 200, scrolled to its end, and was refused
about a second after reading began. The reader found the chapter's heading, then no name of the code
that printed 2021, and at least one that printed another year. North Carolina's 2024 State Building
Code adopts the 2021 International Fire Code as its 2024 fire code, so the other year is most likely
2024. That is inferred, not seen: the diagnostics hold no titles.

The edition check refused any page whose title printed a year other than the one asked for. Here the
address and the title each name a true edition of the same code, the model code's and the state's.
The decision:

- **The address may name the edition.** The tree builder accepts a title that prints another year
  when the last year in the code's address (`ifc-2021`) is the year asked for. The address was
  already checked to be the code and jurisdiction asked for, so the page is the code asked for. The
  pull's note says which year the title prints, that the address names the year asked for, and that
  this year names the pull in the library. The document's header line prints the title as the page
  does.
- **The title's year is an edition too.** Asked for under the year the title prints, the page
  matches with no note, and the pulls are filed under that year.
- **The reader returns the code's name whatever year it prints.** `pageMeta` takes the search box
  or window-title name that prints a year before one that prints none, and leaves the code unnamed
  only when its sole name with a year reads as a chapter or section. The tree builder decides. A name
  with no year is still taken only when no name of the code prints one, so the "prints no year" note
  is never said of a page that printed one.
- **A year neither prints is still refused,** as before, and the stop now says which year the title
  prints, so the request can be put right. It still counts toward stopping the account: a whole code
  asked for under a wrong year would otherwise load and scroll every chapter only to refuse each.

Not seen live, and in [the checklist](../live-validation.md): the year the North Carolina title prints,
and whether the search box and the window title both print it.

Rejected:

- **Filing the pulls under the title's year by itself.** The user asked for 2021, the year the site's
  own list and address give. Changing the library key behind their back would put the same code under
  two years depending on how it was asked for.
- **Dropping the edition check.** It is what tells the user that the year they typed is not the code
  on the page. The owner wants the code pulled and labelled ([decision 3](0003-documents.md)), and the
  address makes this case certain; a year that nothing on the page or in its address prints is not.

## Text Chromium does not select

Added 3 December 2026. A whole-code pull of North Carolina's mechanical code (`imc-2021`,
`upcodes@2.7.2`) saved chapters 1 to 5 and 7 to 15, and stopped chapter 6 twice with "The page text
and the captured text differ". Both times the page loaded, scrolled to its end, and the reader read
the same 427 lines with no signal; the comparison with Chromium's own account then failed. The
diagnostics said nothing about where, so the cause was looked for in Chromium itself, with invented
pages. Four things make the two accounts differ while the reader drops nothing:

| On the page | The reader's account | Chromium's selection |
|---|---|---|
| Text in a table cell marked `user-select: none` (a note letter, a control) | Counted: the cell's text is its `innerText` | Left out |
| An equation's source in an `annotation` | Counted: the equation's `textContent` | Left out: it is never drawn |
| The body of a closed `details` element, or what `content-visibility: hidden` skips | Read as running text | Left out |
| The default text of a `textarea` | Read as running text | Left out |

Which of these chapter 6 has is not known. The decision:

- **The comparison counts what Chromium would select.** A table's part of the reader's account is now
  its cells' selectable, drawn text, as running text's already was; the cells keep every character
  they print. An equation's part is the text it draws, without its annotation. The tree, the
  documents and their checks are unchanged.
- **Hidden content still stops the pull.** A closed `details` element may hold code text a person
  would open. Leaving it out of both accounts would make the check pass and the document silently
  short, which rule 3 forbids. Reading it would print text the page does not show. Neither is
  chosen; the stop stands until a page that has one is seen.
- **A difference says where, never what** (`TextDiffers`, `src/sites/adapter.ts`). The stop's message,
  the `job.blocked` log line (`differs`) and `SUMMARY.md` name the part of the unit where the two
  first differ, what it was read from (running text, a table, an icon, a picture, an equation, a
  media element), how far in, the two characters by kind (letter, digit, a code point, or the end)
  and both lengths. "The page has end, the reader letter" says the reader counted text that Chromium
  does not select; the other way round says the reader missed text.

Not seen live, and in [the checklist](../live-validation.md): what chapter 6 of the North Carolina
mechanical code holds at the place the next stop names, if it stops again.

Rejected:

- **Dropping or loosening the comparison.** It is what catches the reader skipping or repeating text.
- **Comparing Chromium's account with itself.** Reading a table's text through a selection would make
  the check pass by construction and catch nothing in tables.

## A table is held in one order and drawn in another

Added 3 December 2026. With `upcodes@2.7.3` chapter 6 of North Carolina's mechanical code stopped a
third time, and now the stop said where: part 172 of 676, a table, 16,174 characters in, "the page
has U+003C, the reader letter". Both accounts counted 60,669 characters. The same characters in
another order: the page had a less-than sign where the reader had already gone on to text that
comes later.

The reader took a table's rows from `table.rows`. That list puts every header group (`thead`) first
and every footer group (`tfoot`) last, wherever the page holds them. Chromium's selection reads them
in the order the page holds them. Chromium draws a third order: CSS makes only the first shown header
group the header, drawn on top, and only the first shown footer group the footer, drawn at the
bottom; every other group is drawn where it stands. Checked in Chromium with invented pages:

| The page holds | Chromium's selection | Chromium draws | The reader's account until 2.7.3 |
|---|---|---|---|
| header, body, a second header, body | in that order | in that order | both headers, then both bodies |
| header, footer, body (as older pages write it) | header, footer, body | header, body, footer | header, body, footer |
| body, then the caption | body, caption | caption, body | caption, body |

A table split into groups, each with a heading row of its own ("Exposed …" between two runs of
sizes), is the likely shape in chapter 6; the diagnostics hold no text, so that is inferred. The
decision (`upcodes@2.7.4`):

- **The comparison follows the order the page holds a table in.** A table's part of the reader's
  account is its caption and its rows in tree order (`:scope > caption, :scope > tr, :scope > :is(thead,
  tbody, tfoot) > tr`), as Chromium's selection reads them.
- **The rows kept follow the order the page draws.** The first shown header group is the header,
  which the PDF and the Word file repeat on each page a table reaches. Every other group, a second
  header group included, is kept among the rows where the page draws it, with the bold its cells
  print. The first shown footer group comes last. The caption is printed above the table, as before.
  Until now a second header group was moved to the top of the table and repeated on every page.
- **Rows of a group the page hides** (`display: none` on the group) are left out of both accounts:
  Chromium draws none of them and selects none of them. A group that is only invisible
  (`visibility: hidden`) still draws, and a selection holds, a row in it that sets itself visible;
  that row is read.

Not seen live, and in [the checklist](../live-validation.md): whether chapter 6 of the North Carolina
mechanical code is saved, and how the table at the named place looks.

Rejected:

- **Taking the rows in the order they are drawn by measuring their positions.** Equal or hidden rows
  and spanned cells make positions ambiguous; CSS states the order exactly.
- **Taking every header group as the header.** The documents would print the second group's heading
  at the top of the table and repeat it on every page, away from the rows it heads.

## Rejected

- **Asking a model to transcribe or "clean" the text.** Forbidden by the first rule of the product.
- **Selectors tied to class names.** Break on the next site release.
- **The site's internal data requests.** Not ours to call, and outside what a user does on the site.
- **Reading a screenshot.** Introduces recognition errors into text that must be exact. A picture of a
  figure is kept as a picture; nothing is read from it.
- **Downloading image files.** A picture is captured from what the window already drew. Fetching
  `src` addresses would be another kind of request to the site, or to other hosts.
- **Recovering markers or styling from the clipboard or from screenshots.** The page's structure
  already holds both.

## Consequences

- A page that prints a section heading in an unexpected way is reported as "not printed on the page"
  rather than guessed at. The diagnostics outline (structure only, no text) shows why.
- Bump `ADAPTER_VERSION` on any change to what the reader returns. It is stored with every pull.
