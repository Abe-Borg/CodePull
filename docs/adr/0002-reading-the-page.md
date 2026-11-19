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
| Tables | Parsed, with each cell's formatting runs. A nested or graphical table becomes a gap |
| Figures, diagrams, equations (`svg`, `img`, `canvas`, `picture`, MathML) | Kept as the picture the page drew (see below). A gap when it cannot be captured |
| Video, frames, embedded objects | Gap |
| Promotion boxes, product carousels, badges, cards of related pages inside a section | Never read (see below) |
| List markers drawn by CSS counters | Resolved from the laid-out page, with their italics or bold |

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
- The same step keeps a picture of the source region of each block a check will flag, for review
  (decision 3). For that the reader records the position of heading-like lines, bold run-ins, items
  with a missing marker, tables and gaps only, so a long chapter's capture stays small.

## Whole chapters

Chapter scope reads from a chapter, appendix or annex heading to the next of any of them. A page that
prints only a chapter heading is readable when a whole chapter is asked for, so a page that prints
"Chapter 6 [Reserved]" is recognised as reserved rather than as an unknown layout. Reading a whole
chapter may take up to 90 seconds instead of 20, and its block and size limits are larger. The
comparison with Chromium's own reading is the same.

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
