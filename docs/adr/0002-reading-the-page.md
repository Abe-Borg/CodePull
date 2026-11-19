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
| Tables | Parsed. A nested or graphical table becomes a gap |
| Images, diagrams, embedded media | Gap |
| List markers drawn by CSS counters | Resolved from the laid-out page |

## Rejected

- **Asking a model to transcribe or "clean" the text.** Forbidden by the first rule of the product.
- **Selectors tied to class names.** Break on the next site release.
- **The site's internal data requests.** Not ours to call, and outside what a user does on the site.
- **Reading a screenshot.** Introduces recognition errors into text that must be exact.

## Consequences

- A page that prints a section heading in an unexpected way is reported as "not printed on the page"
  rather than guessed at. The diagnostics outline (structure only, no text) shows why.
- Bump `ADAPTER_VERSION` on any change to what the reader returns. It is stored with every pull.
