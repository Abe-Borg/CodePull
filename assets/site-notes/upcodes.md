# UpCodes (up.codes)

Observations from manual pulls. They are hints. Confirm each one with a tool before relying on it.

## How the site is organized

- Each jurisdiction has an index of the codes it publishes, one index per state or place (the `/codes/<state>` pages). list_site_codes reads it.
- A code has a jurisdiction slug and a code slug that includes the edition year, for example jurisdiction `california` with code `ca-electric-code-2022`. Model codes published by their owner sit under their own jurisdiction slug, for example `nfpa` with `nfpa-70-2026`.
- A code is split into chapters. Each chapter is one long page that holds every section of that chapter, and sections are addressed by anchors within the page. A section's chapter cannot be derived from its number alone: the software learns it from the site's contents.
- You never handle addresses. Tools return refs and the software builds the address.

## Adoption banner

- A chapter page's header shows how the jurisdiction adopts the model code, for example "Adopts With Amendments" beside "NFPA 70, 2020", or "Adopts Without Amendments" beside "International Building Code 2024 (IBC 2024)".
- "Adopts With Amendments" means the jurisdiction's text differs from the model code. It is that jurisdiction's adopted text and nothing else.
- "Adopts Without Amendments" means the page presents the model code unchanged. Only such a page may stand in for model text, and only when the banner says so at pull time. Verify the banner each time: tools report it as printed.

## Where unamended model text has been found before (verify the banner each time)

- Wyoming: International Building Code 2021 and 2024, and the National Electrical Code 2023.
- Colorado Division of Fire Prevention and Control: International Fire Code 2024.

Adoptions change. Treat these as places to look first, never as facts.

## California

- California's codes amend the model codes. Amendments come from state agencies: BSC, BSC-CG, SFM, HCD, DSA, OSHPD and DPH.
- Amended text is printed in italics with a bracketed agency tag inline, such as `[OSHPD 1, 2 & 4]`. A tag may be misspelled on the page. The software keeps it exactly as printed.
- An article may carry an "Adopting Agency" table that lists which agency adopted or amended which sections. It is kept apart from the code text and is not part of a pull unless the user asks for it.

## When a browsing tool answers that the user must act

- The queue may be paused, or the site may have asked for a human check. No tool opens a page then. Resolve what you can from the library and the
  saved catalog, queue the pull with enqueue, and tell the user why it is waiting. Do not look for
  another way to reach the page.

## Other things to know

- A code's contents may list a chapter or annex greyed out, with no page, such as NFPA 70's informative annexes. The site does not host it, so it cannot be pulled. Say so instead of searching for it.
- Section text may carry extract locators such as `[20:9.2.3.4]`. They point into another standard (here NFPA 20). They are listed for the reader and are not pull targets.
- The site shows controls and promotions around the text (diagrams, comparison tools, trial offers). The software strips them. They are never a reason to buy or sign up for anything.
- A page that shows a sign-in form, a paywall or a verification challenge is a stop. Report it. Do not look for another way in.
