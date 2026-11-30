# 10. Combining pulls from the library into one PDF

**Status:** accepted, 30 November 2026.

## Context

A plan's bundle already holds one combined PDF of its sections. The owner also wants to pick pulls
straight from the library, from any plans or none, and combine them into one PDF, with an automatic
order. A mockup was approved on 30 November 2026.

## Decision

- **Tick, then combine.** Library rows get tick boxes. The header box ticks every row shown;
  Shift-click ticks a range. Ticks survive searching and filtering. Two or more ticked pulls can be
  combined.
- **Sorted by code and section number by default.** Jurisdiction, code title, edition, text basis,
  chapter, then section number compared part by part with numbers as numbers. The chapter is the one
  the section's header line names, so I-code sections (903.2 in Chapter 9) and standards (9.3.2 in
  Chapter 9) both sort into their chapters. A chapter pull goes ahead of its sections; a partial pull
  after the whole one. Codes are ordered alphabetically by title. The other orders are the ticking
  order and the user's own (drag or arrows).
- **Text printed twice is flagged, not refused.** A pull inside another ticked pull (rule 3 makes a
  pull hold its subsections) is pointed out with one click to leave it out. The user may still combine
  both.
- **The bundle's PDF path, unchanged.** A contents page CodePull makes, then each section's verified
  pages copied unchanged, bookmarked, and checked page for page against the sources before saving.
  No page is re-rendered or restamped.
- **Nothing printed beyond rule 4.** The contents page names sections and codes only. The name the user
  types names the file or folder and is not printed. Sources, dates and checksums go in a `.pull.json`
  beside the PDF, or in `INDEX.md` and `manifest.json` in a folder.
- **Two outputs.** One PDF with its `.pull.json`, or a folder laid out like a bundle with each
  section's PDF and Word document.
- **No database record.** A combined export is a file the user saved, like a single export. The log
  records counts only. Nothing new for "Delete all content" to empty.
- **Reproducible.** The combined PDF carries no creation time (pdf-lib's metadata update is off), so
  the same sections in the same order give the same bytes. Bundles gain this too.

## Not done

- **One combined Word file.** The PDF reuses pages already verified; a merged Word document would need
  its own render and its own check of the Word text. The folder holds each section's Word document.
- **Saved selections** that could be exported again after a refresh. A plan already does this for
  sections pulled together.

## Consequences

The contents page now names a subsection by its full number (§ 695.4(B), where its heading prints
only "(B)") and a chapter, article or appendix by its own heading ("Chapter 9"), in bundles as well
(`contentsHeading`).
