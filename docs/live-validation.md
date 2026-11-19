# Validating against the live site

This version was built and tested without access to the live site. Everything the app does with a
page is proven in real Chromium against a synthetic site that reproduces two page structures. Before
you rely on the app, confirm the points below on your own machine with your own subscription. It
takes about half an hour.

You are checking two things: that the app **finds and reads** sections correctly, and that it
**stops** when it should.

## Before you start

1. Decide the terms question in [docs/compliance/upcodes.md](compliance/upcodes.md). If in doubt, do
   this whole checklist in **Assisted** mode: you navigate, the app only reads.
2. Install and start the app (see the README).
3. In Settings, read and accept the site-access notice.
4. Add an account, open its window and sign in by hand.

Go slowly. The defaults already pace page loads. Leave them alone for this.

## 1. Signing in

| Check | Expected |
|---|---|
| The sign-in page loads in the account window | Yes. If you are sent to an identity provider that will not open, note its host name. It needs adding to `loginAllowedHosts` in `src/sites/upcodes/urls.ts` |
| After you sign in, the toolbar says you are signed in | Within a few seconds. If it stays on "waiting", open the user menu and choose Done; the account screen then shows the result and the reason |
| A link to pricing or sign-up does nothing | Yes. The toolbar says the address is outside the supported pages |

## 2. One section you know well

Pull a section whose text you can compare by eye. Paste its viewer address into a new request, so no
searching is involved.

| Check | Expected |
|---|---|
| The pull completes | "Verified", or "Needs review" with the reason listed |
| The first heading is the section you asked for | Yes |
| Every subsection is there, in order, to the end of the section | Compare the outline with the page |
| Nothing from the next section, the sidebar or the toolbar is in the text | Yes |
| Italic amendments and bracketed agency tags are kept exactly, including any misspelling | Yes |
| List markers match the page: (1), (a), 1. | Yes |
| Tables appear as tables. Figures appear as a marked gap | Yes |
| The header line of the PDF names the code, chapter and article | Yes |
| The PDF holds only code text, the header line and page numbers | Yes |

If the text is wrong in any way, stop and export diagnostics (below). Do not use the pull.

## 3. The other page structure

Repeat step 2 with a section from a code that prints headings differently. A California title and an
unamended I-code are a good pair: one uses separate heading lines, the other bold run-in headings.

## 4. Finding a page without an address

1. Request a section by number only, for a code the app has not opened yet.
2. Expected: the app reads the code's contents once, opens the chapter and pulls the section.
3. Request a second section from the same chapter. Expected: no new page load.

## 5. Model text

Request a section as model text from a jurisdiction whose page says "Adopts Without Amendments".

| Check | Expected |
|---|---|
| The pull is marked as model text | Yes, and the banner is recorded exactly as printed |
| The same request against a page that adopts **with** amendments | Refused. The app never labels amended text as model text |

## 6. Stops

You cannot easily cause a paywall or a challenge on purpose, and should not try. Check the one you can:

| Check | Expected |
|---|---|
| Sign out in the account window, then queue a pull | The job stops with "sign-in needed". The account is paused. No other account is used |
| Sign in again and resume | The job runs |

If you ever see the site ask for human verification or tell you to slow down, the app should already
have stopped that account and paused the site. If it did not, export diagnostics and switch to
Assisted mode.

## 7. A plain-language request (needs an Anthropic API key)

Ask for something by topic, for example "fire pump power sources in the California Electrical Code
2022". Expected: status lines as Claude looks in the library, lists the jurisdiction's codes, opens
the page and pulls; then a summary with the pull date. The section text itself is never in the status
log.

## When something is wrong

**Settings → Export diagnostics** saves a zip with the app's version, settings, queue states and
event log. It contains no code text, no page content and no credentials. You are shown the contents
before saving.

**Settings → Save page outline** (with the account window on the problem page) saves the page's
structure: element tags, nesting, which blocks look like headings, marker patterns. It contains no
text. This is what a developer needs to see why a heading was not recognized.

The usual causes, and where the fix goes:

| Symptom | Likely cause | Where |
|---|---|---|
| "Not printed on the page" for a section that is there | Headings printed in a way the reader does not treat as headings | `headingOf` in `src/extract/page.ts` |
| Text from site controls in a pull | A control the reader did not recognize | The chrome rules at the top of `src/extract/page.ts` |
| "The page text and the captured text differ" | The reader and Chromium disagree about what is visible | Compare the two in a debugger; usually hidden or generated text |
| Signed in, but the app says "unknown" | The site's signed-in page changed | `src/sites/upcodes/session.ts` |
| Wrong chapter opened first | The numbering convention does not hold for this code | Nothing to fix: the app reads the contents and remembers. Or paste the address once |

After any change to the reader, bump `ADAPTER_VERSION` in `src/sites/upcodes/urls.ts`, add the
structure to the synthetic site in `test/fixtures/site.cjs` with invented text, and run
`npm run test:all`.
