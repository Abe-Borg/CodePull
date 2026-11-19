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
| V9 | Source screenshot. Not recorded in this version; always reported as skipped |

A failed check blocks the save. A warning marks the pull "needs review".

## Open point

Body text under a depth-2 heading is indented 36 px, following the plan's formula (18 px per level).
One of the two documents the owner approved uses 18 px there. The two approved documents disagree with
each other, so this is the owner's call. The rule is the `indent` expression in the block renderer in
`src/document/html.ts`.
