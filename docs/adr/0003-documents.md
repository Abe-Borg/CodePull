# 3. One tree, two renderers, and a verifier that reads the output back

**Status:** accepted

## Decision

A pull is stored as a typed section tree. The PDF is the tree rendered to HTML and printed by
Chromium. The Word document is written from the same tree with the `docx` library. After rendering,
the verifier extracts the text of the PDF (pdf.js) and of the Word XML and compares both with the tree.

## Why

- The tree is the single source for both formats, for search, for re-rendering and for comparison
  with a later pull of the same section.
- A check that reads the finished file catches errors that a check on the intermediate HTML cannot:
  dropped glyphs, a font without a character, a broken list label.
- The legacy Python tool's layout is reproduced by the HTML renderer: header line, heading sizes,
  indents by depth, hanging list markers, page numbers.

## What a document contains

Code text, one header line (code, chapter, article), and page numbers. Nothing else. The reason for a
pull, its date, its source address and the account are in the app and in the `.pull.json` file written
beside every export, never inside the document.

## Checks

| Id | What it checks |
|---|---|
| V1 | The captured text matches the lines read from the page |
| V2 | The PDF's text and page numbers match the tree |
| V3 | The Word document's text matches the tree |
| V4 | The section's structure is sound: headings, marker order, depths |
| V5 | The page is the requested code and edition, and the banner supports the text basis asked for |
| V6 | Source address, date, account and versions are recorded |
| V7 | Assumptions the reader made and anything it left out are recorded |
| V8 | No site control text is in the capture |
| V9 | Source pictures for review: how many flagged blocks have a picture of their source region kept in the library. Skipped when nothing was flagged or nothing could be drawn |

A failed check blocks the save. A warning marks the pull "needs review".

V2 and V3 skip pictures in the text comparison and count them instead: the PDF must paint each image
block once and the Word file must place each once. An image block whose picture is missing, or whose
bytes do not match its checksum, fails V7 before anything is rendered, so a picture is never dropped
without trace.

### What a failed check reports

"The documents did not match" was all a blocked pull said, and all the log held, so three chapters
that failed V2 on every run could not be diagnosed from an export of the diagnostics (30 November
2026). A failed V2 or V3 now reports where the first difference is and what kind it is:

- the page of the PDF, and the block of the tree whose text holds that place (`blockId`, `blockType`);
- the character on each side, named without repeating text: a letter or a digit only as "letter" or
  "digit", a space as "space", anything else by its code point (`U+00AD`, `U+002D`). The code point
  is what tells a soft hyphen from a hyphen, or shows a character that prints nothing;
- for a bad footer, the first page whose bottom margin did not hold its number alone; for pictures,
  how many the document draws against how many the section holds.

`explainFailure` makes the sentence shown on the pull from those, and the queue logs them on
`job.blocked` (`failedChecks`). Rule: details hold IDs, numbers and character codes, never a piece
of code text.

A failed document check is CodePull's own step failing on a page that was read. It does not count
toward the three pulls in a row that stop an account, and a retry, which reads the same page, ends
the same way; the message says so.

V5 for model text is checked before any document is made: a page whose banner does not say
"Adopts Without Amendments" is refused when it is read (`NotUnamended` in `buildCapture`). That
refusal is a failed check too, blocked as `verification_failed`, never as a page CodePull could not
read: the page was read, and it is the wrong source for model text. Until 1 December 2026 it was
blocked as `layout_changed`, which counted as trouble with the site, so a whole-code model-text plan
stopped the account after three chapters, and told the user the page did not match what CodePull
expects. The message now says what the page showed (`banner`: a banner that says with amendments,
none the reader could use, or both labels), and the log line carries it as a status. Every chapter
of a code shows the same banner, so the scheduler holds that code's other queued model-text pulls
without loading their pages; each says so, and **Retry** runs it again.

### Characters that print nothing

Three ways to fail V2 alone, with V1 and V3 passing, were reproduced with invented pages:

- A **soft hyphen** (U+00AD) in a table cell or a caption. The reader removed it from running text
  but kept it in cells and captions. In a narrow column Chromium broke the line there and printed a
  hyphen; the PDF read back with a hyphen the tree did not have. The Word check removes soft hyphens
  before comparing, so it passed.
- An **invisible format character** anywhere: a left-to-right mark, a word joiner, the invisible
  operators of equation markup. They print nothing, so the PDF read back without them while the
  tree still held them.
- A **picture taller than a page** (see Pictures).

`UNPRINTED` (`src/document/tree.ts`) is the one class of such characters. The reader leaves them out
of everything it keeps, the comparisons leave them out, and both renderers leave them out, so a
tree read earlier prints the same way. A document must not print a hyphen the code does not have,
and cannot print what has no glyph. Nothing visible is in the class, and no mark that turns text
from right to left: those change what is printed, and a page that used one would be refused by V2,
with the code point named.

Every other character tried, about 3,400 from Latin-1 through the mathematical alphanumerics, in
plain, bold, italic, superscript and subscript, reads back the same, with two kinds of exception
that code text does not use: letters such as ĩ that the fallback font draws as two glyphs, and a
spacing accent such as ´ set in italics.

## List markers

Added 30 November 2026. A list item prints as two columns, its marker and its text. The marker's
column was a fixed width: 30 CSS pixels for a first-level item, 20 for a deeper one. That fits "1."
and "(a)". It does not fit the marker of a numbered item inside a numbered item, "2.1.", and the
page style breaks an overlong word wherever it must, so the marker printed as "2.1" with its final
period on a line of its own beneath.

That read back correctly until such an item began on the last line of a page. Then "2.1" and the
first line of text stayed on that page and the period went to the top of the next, after the text
the page had already printed. The PDF check read "2.1" followed by a letter where the text has a
period, and refused the document. Three chapters of one code failed this way on every attempt
(Wyoming IFC 2024, Chapters 9, 10 and 31), and the failed check's own report named it: a list
item, "the page has U+002E where the PDF has a letter". A marker that exactly filled its column,
such as "10." in a 20-pixel column, failed differently: no gap was left before the text, so the PDF
read "10.sample" with no space.

The marker's column now takes the width of its marker, never less than before
(`minmax(30px, max-content)`), the marker is never broken (`white-space: nowrap`), and a small gap
always follows it. An item whose marker fitted prints exactly where it did. Word was never
affected: its items are a hanging indent with a tab.

## A table row taller than a page

Added 1 December 2026. Found while testing the list markers. A row that is taller than a whole page
has to be cut, and it is cut with its cells side by side: one page prints the first part of the
first cell and then the first part of the second, and the next page prints the rest of each. Every
character of every cell is printed, in order. But the text has the first cell whole before the
second begins, so the PDF, read page by page, did not read back as the text, and the check refused
a document that was right. A cell that spans several rows and runs over a page reads the same way.

The row is printed as before. Shrinking it to fit a page would make a long cell unreadable, and
printing its cells one under the other would not be the table the page shows. What changed is the
reading (`readSplitRows` in `src/document/verify.ts`), and only as a second reading, after the
plain one has failed, so every document that passed before is judged exactly as it was:

- A table cell may be left unfinished where the next line begins the same table's next cell.
- What is left of it must go on at the top of the next page, before anything else of that page,
  and so on every page after until it is finished. A page that holds none of it while it is
  unfinished is refused, so no later row is ever read before the rest of an earlier one. (Cells are
  set from the top, so the rest of a cut cell is always the first thing of its next page.) It is
  never taken up again on the page it was left on, so a table on one page is read only in its own
  order.
- Every printed line must be the very text expected at one of those places. Nothing may be left
  over at the end, of the pages or of the text.
- The last lines of two cells may stand on one baseline and come back as one line; that is the end
  of the one, a space, and the rest of the other.
- Two cells of a row can hold the same line, and such a line can be read as either's. The reader
  follows each way, the plainest first, until one reads every page to the end. Every way obeys the
  rules above, so this accepts nothing more; it only keeps a correct document from being refused
  for the way a line was first read. The ways tried are counted (`SPLIT_ROW_TURNS`), and a document
  that runs out of them is refused.

The report then carries `cellsAcrossPages`, a count. The check refuses the same PDF for a text
with a word changed, with text added to a cell, or with the cells the other way round, and
`test/fidelity.electron.cjs` holds it to that.

Rejected: comparing the words of a row without regard to order. That would pass a row whose
cells were printed in the wrong columns.

## Pagination

Added 19 November 2026. Some lines must not end a page alone.

- A lead-in, that is an exception or other note, a list item or a paragraph whose text ends with a
  colon ("Exceptions:", "Where any of the following apply:"), has `break-after: avoid` on its block
  wrapper, and Word's keep-with-next.
- Header rows are a real `<thead>` with `break-after: avoid`, and the first body row has
  `break-before: avoid`, so a caption and header row move with the first data row.
- Chromium repeats a `<thead>` on every page a table spans; Word repeats rows marked as header rows.
  The PDF check sets aside a repeated header row only at the top of a continuation page, and only
  where the expected text does not itself continue with it. Anywhere else, every glyph still counts.
- List markers already stay with their text in the grid layout.
- A table no taller than half a page, measured in the print page after any fitting, is kept whole
  (`break-inside: avoid` on its block); in Word each of its rows keeps with the next. A longer table
  may split and repeats its header rows.
- Superscripts and subscripts take no line height of their own, so a line holding a fraction or an
  exponent sits the same distance from its neighbours as any other line.
- Added 30 November 2026: an equation stays on the page of what explains it. A block keeps with the
  next when the next begins "For SI" or a lower-case "where", and a bare "where" keeps with the first
  term. This holds for an equation kept as a picture, one printed as text, and the "For SI:" line
  itself. Only the lower-case "where" counts, as codes print it before the terms of an equation; a
  sentence that begins "Where" is ordinary text and keeps nothing with it.

Chromium honours all of these (checked page by page with pdf.js in `test/fidelity.electron.cjs`), so
no extra wrapper was needed. The page number's font is loaded before printing: it is used only in the
page margin, which is laid out at print time, and the first document of a session could otherwise
print without page numbers.

## Wide tables

A table wider than its column used to be clipped at the page edge. Now, in CodePull's own print page,
each table is measured as laid out; if its columns need more width than the column has, its text is set
smaller until it fits; cell padding is in em, so it shrinks with the text. Below 70 % it is not
shrunk further but moved to a landscape page (a named
`@page`, which Chromium lays out at the full landscape width) and fitted there. Word follows: the same
scale for the cells and a landscape section for that table. Each fitted table's scale and orientation
are recorded in the verification report.

## Cell alignment

Added 30 November 2026. A cell the page centres, or sets to the right, is centred or set to the right
in the print page (`text-align` on the cell) and in Word (the cell paragraph's justification). A cell
with no alignment recorded is set from the left, as before. Alignment changes no character, so the
text checks are the same.

## Pictures

An image block prints at the size the page showed it, in CSS pixels (96 to the inch), narrowed only to
fit between the margins, in both documents. Its bytes live beside the tree as
`images/<sha256>.png`; `.pull.json` lists each image block with its checksum.

A picture taller than a page is also made smaller, in proportion, so that all of it is on one page:
at most 860 CSS pixels of the 883 between a Letter page's top and bottom margins (`pictureScale`).
At its full height Chromium cut it across two pages, the PDF painted it twice, and V2's count of
pictures failed. A picture can only be that tall when the account window is: the capture keeps an
element only if all of it fits in the window, so this arises with a maximised window on a tall
screen. A picture no taller than a page prints exactly as before, to the byte.

## Reproducible documents and reissue

Added 19 November 2026. The same tree renders to the same bytes, so a checksum says whether a document
changed. The two things that carried the time a file was made are removed: Chromium's CreationDate and
ModDate are blanked in the PDF (same length, so every byte offset holds), and the Word file loses its
own creation and modification times and gives every ZIP entry one fixed date. A document holds no dates
in any case.

A reissue renders a pull again from its saved tree, source lines and pictures, with no page load, and
verifies both documents. Its content is compared with the library's copy and with the copy that was
delivered in a bundle, using the bundle's recorded inventory; content, not bytes, decides, so a copy
made before renders were reproducible is judged fairly. Only a document that changed replaces the
library's copy; the earlier file stays on disk as an earlier version and both checksums are recorded
(`reissues` table). A reissue pass writes a new bundle beside the delivered one; its `INDEX.md`,
`INDEX.csv` and `manifest.json` record the delivered and current checksums and "Reissued yes/no" for
each document. No document says it.

## Review pictures

For a pull marked "needs review", each block a check flags has a picture of its source region, taken
at capture time (decision 2), kept in the pull's library folder as `review/<block id>.png`, and shown
beside the block in the viewer. These pictures never go into a document, a bundle, an export,
`.pull.json` or anything sent to Claude. Only their count enters the verification report (V9).

## The combined bundle PDF

A bundle also holds `COMBINED-with-contents.pdf`, added on 19 November 2026. It is not a new
rendering: it is a contents page CodePull makes, followed by every section's verified PDF, page for
page and unchanged, in plan order, bookmarked by section (`src/document/combine.ts`, using pdf-lib).

- The contents page lists only what the documents already print: each section's number and heading,
  the code's header line, and the page of the combined file the section starts on. It holds no reason,
  date or source, so the rule for documents above still holds for every page of the file.
- Each section keeps the page numbers it was verified with. Restamping them would change verified
  pages.
- After merging, the text of every page is compared with the same page of its section's PDF, and the
  page count with the sum. A difference fails the export. The file is listed in the manifest and the
  bundle inventory, with where each section starts.
- The name says what it is: a combined file with a contents page that CodePull made, not a single
  pulled document.

## What was taken from the hand-run tool

Added 19 November 2026. A hand-run tool (clipboard copy, screenshots, a hand-written tag file and a
WeasyPrint renderer) was reviewed as reference only. Its capture, stitching, OCR and alignment were
not taken, nor any Python, WeasyPrint or OCR: CodePull reads text, markers and styling from the page.

Taken, as ideas, with tests: superscripts and subscripts with no line height of their own; short
tables kept whole on a page (by measured height, where the tool used a fixed row count); padding that
shrinks with a fitted table's text; chapter files named in contents order; each chapter's record with
its check result, gap count and adoption banner.

Not taken: superscripts guessed from the text ("m2" after a number set as m²), an "Exception:" label
or an extract's standard number bolded by rule, and a title's period forced upright. Styling comes
from the page or not at all. Its keep-with-next and wide-table styles were opt-in switches set by
hand; CodePull applies the same rules automatically and fits tables by measuring them. Its delivery
log overwrote a document's row when it was rebuilt; a reissue here keeps the delivered bundle and
records both checksums. A mixed fraction broken across a line, which its verifier had to tolerate,
does not occur in Chromium (checked at 40 positions), so nothing was needed for it.

Added 30 November 2026. The owner's current notes for the hand-run tool (a skill for agents that pull
by clipboard and screenshots) were compared with CodePull again. Taken, with tests: scrolling a
chapter page to its end before it is read, and confirming a whole chapter's end there (decision 2);
contents entries with no page recorded as gaps; table column alignment as the page shows it; an
equation kept on the page of its "For SI:" form and its "where"; a picture that loads only in view
waited for, never dropped as an icon; and no picture kept with something drawn over it.

Not taken: a scan for flat exponents after the fact, because CodePull reads superscripts from the
page and its fidelity checks prove them; exceptions indented one step by rule, because indentation
tells the reader what an exception applies to, and it should be measured from the page, which needs
the live site (see the open point below); a figure larger than the window stitched from several
captures, which stays a gap for now.

## Open point

Body text under a depth-2 heading is indented 36 px, following the plan's formula (18 px per level).
One of the two documents the owner approved uses 18 px there. The two approved documents disagree with
each other, so this is the owner's call. The rule is the `indent` expression in the block renderer in
`src/document/html.ts`. The changes above leave it as it was.

The owner's notes for pulling by hand also set an exception one indent step in from the text it
follows, and an exception under a list item one step deeper. CodePull indents an exception by its
depth like any other block. Following the notes by rule would guess which item an exception belongs
to; the page's own left offset says so, and reading it needs the live site's layout.
