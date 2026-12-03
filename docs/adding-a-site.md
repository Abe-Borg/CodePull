# Adding a code site

A site is one module that implements `SiteAdapter` in `src/sites/adapter.ts` and is registered in
`src/sites/registry.ts`. The UpCodes module in `src/sites/upcodes` is the worked example. Everything
above the adapter (queue, pacing, documents, library, Claude's tools) is shared.

## Before writing code

1. **Read the site's terms** and record the result in `docs/compliance/<site>.md`: what is permitted,
   what needs permission, what pace is acceptable. Decide which modes the adapter may offer.
2. **Look at the pages with an authorized account** and note how the site prints the things the
   reader depends on: section headings, subsection markers, lists, tables, amendments, the adoption
   statement, the sign-in page, and what a paywall, a challenge and a rate limit look like.
   The app's diagnostics can save a page outline with structure only and no text.
3. **Keep licensed text out of the repository.** Build a synthetic page that reproduces the structure
   with invented words. `test/fixtures/site.cjs` shows how.

## The module

Split it the way the UpCodes module is split.

| File | Holds |
|---|---|
| `urls.ts` | Pure functions: allowed hosts, forbidden addresses, parsing a viewer address, building a chapter address, the chapter-numbering convention, the adapter version |
| `session.ts` | One function that runs in the page and reports signed in, signed out or unknown, and any block it can see. It reads. It never clicks or types |
| `adapter.ts` | The `SiteAdapter` object |

### What each member must do

| Member | Contract |
|---|---|
| `id`, `displayName`, `version` | Stable id. Bump `version` whenever what the reader returns could change. It is stored with every pull |
| `enabled` | Release switch. `false` removes the site from the app |
| `supportedModes` | Only the modes the terms review allows |
| `allowedHosts`, `loginAllowedHosts` | The site's hosts, and identity providers allowed only while the user signs in by hand |
| `forbiddenUrlPatterns`, `permittedNavigation` | Purchase, trial and sign-up addresses must be refused in every mode, including when encoded |
| `parseViewerURL` | Jurisdiction, code, chapter and anchor from an address. Query strings are never kept |
| `resolveUrl` | Pure. Candidate chapter pages for a target from what the catalog knows, best first. Loads nothing |
| `listJurisdictions`, `listCodes`, `readToc` | The site's index and a code's contents. One page load each. Results are cached for a week. A listed place's `slug` is its address part exactly as the site writes it (UpCodes joins words with `_`: `north_carolina`) |
| `placeSlug` | Pure. A place the site does not list, written as the site's addresses write a place's name. Used only when a name matches no listed place |
| `checkSession`, `detectBlocked` | Read-only. Conservative: "unknown" is a valid answer |
| `openSection` | Navigate through `ctx.driver` (which paces every load), wait for the page to render, and throw `BlockedError` on a stop state. Reuse a chapter that is already loaded |
| `extractPageMeta` | Identity of the loaded page: code, edition, title, adoption statement, heading outline |
| `extractSection` | The section as a tree plus the raw lines. Throw `SectionNotFound` with the page outline when the heading is not printed there |
| `captureSelection` | The same result from a selection: what the user highlighted when capturing by hand, or the two blocks Claude pointed to in the screenshot fallback |
| `permittedSignIn`, `signIn` | Where a sign-in with the saved password may start (the site's own home or sign-in page, no query), and the sign-in itself: focus fields, call `type(field)` to have the main process fill them, submit, and confirm the session. Page programs take field names, never values. Stop on a code, a human check or a third-party provider |
| `findCrossReferences` | Section references in a tree, for the plan's cross-reference caps |

### Rules an adapter must not break

- Use `ctx.driver` for every page load. Never hold a reference to a window or a session.
- Stay with `ctx.accountId`. An adapter has no way to name another account, and must not look for one.
- Return text exactly as printed, including misspellings. Record what cannot be reproduced as a gap.
- Return the adoption statement exactly as printed. "Model text" is decided from it by shared code.
- Throw a typed stop (`BlockedError` with a reason) rather than retrying or navigating around it.
- Log events, counts and timings. Never log page text or HTML.

## The page reader

`src/extract/page.ts` is site-independent: it locates a section by its printed heading and reads by
computed style. Most sites need no changes to it. If a site prints headings in a way it cannot see,
extend the reader with a general rule and a synthetic test page, not with a site-specific selector.

## Tests to add

1. A synthetic site in `test/fixtures` with the structures you observed, a sign-in page and the three
   stop pages.
2. Pure tests for `urls.ts` in the style of `test/browser.test.ts`: forbidden addresses, parsing,
   chapter resolution, the numbering convention.
3. A reader test in the style of `test/browser.electron.cjs`: each structure, gaps, a section that is
   not on the page, a wrong edition.
4. A run through the queue in the style of `test/automation.electron.cjs`: pacing, chapter reuse,
   every stop state, two accounts kept apart.

Then validate against the live site with an authorized account, following
[live validation](live-validation.md).

## A second live site

Site id is already part of every exact key, account and catalog entry. A few places still assume
one site and need threading when a second is added: the default site constant in
`src/main/workspace.ts` and `src/main/agent-services.ts`, the viewer-address check in
`src/shared/validation.ts`, and the account screen's site picker.
