# Validating against the live site

This version was built and tested without loading a page from the live site. Everything the app does
with a page is proven in real Chromium against a synthetic site that reproduces two page structures.
Before you rely on the app, confirm the points below on your own machine with your own subscription.
It takes about forty minutes.

**This checklist is for a person, running the app on their own machine with their own account.**
UpCodes asks automated agents not to access its site (see
[UpCodes: access and terms](compliance/upcodes.md)), so an automated development session must not
browse it to run these checks. Read that page before you start.

You are checking that the app **reads** sections correctly, and that it **notices** when the site
wants something from you.

## Before you start

1. Install and start the app (see the README).
2. In Settings, read and accept the source-access notice. Leave the pacing at its defaults.
3. Add an account, open its window and sign in by hand.

The app opens the pages itself. Watch the first pulls with **Show the account window while CodePull
is pulling** ticked in Settings, so you see what it opens.

## 1. Signing in

| Check | Expected |
|---|---|
| The sign-in page loads in the account window | Yes. If you are sent to an identity provider that will not open, note its host name. It needs adding to `loginAllowedHosts` in `src/sites/upcodes/urls.ts` |
| After you sign in, the toolbar says you are signed in | Within a few seconds. If it does not, open the site's user menu, leave it open and choose Done. The Accounts screen then shows the result and the reason |
| A link to pricing or sign-up does nothing | Yes. The toolbar says the address is outside the supported pages |

## 2. One section you know well

Pull a section whose text you can compare by eye. Paste its viewer address into a new request and
choose **Start**.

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

## 4. A second section from the same chapter

1. Request another section that is printed on the same chapter page, by number.
2. Expected: no new page load. The pacing panel's count does not change, and the pull completes.

Then request a section by number only, for a code the app has not opened yet. Expected: the app reads
the code's contents once, opens the chapter and pulls the section.

## 5. Model text

Request a section as model text from a jurisdiction whose page says "Adopts Without Amendments".

| Check | Expected |
|---|---|
| The pull is marked as model text | Yes, and the banner is recorded exactly as printed |
| The same request against a page that adopts **with** amendments | Refused. The app never labels amended text as model text |

## 6. Sign-in

Without a saved password:

| Check | Expected |
|---|---|
| Sign out in the account window, choose Done, then queue a pull | The pull stops with "sign-in expired". The account is paused. No other account is used |
| Sign in again and choose Done | The pull continues and is saved |

With a saved password (**Accounts → Save password…**):

| Check | Expected |
|---|---|
| Sign out in the account window, choose Done, then queue a pull | The app finds UpCodes' sign-in form, signs in, and the pull completes. The account shows "Last did so" with the time |
| Note how UpCodes' sign-in works for your account | If it uses Google, Microsoft or Apple, or asks for a code, the app stops and says so. That is expected: those are yours to answer |
| Save a wrong password, sign out, queue a pull | The pull stops with "did not accept the saved password". The app does not try again |
| The sign-in page's address | If the app could not find the sign-in link, save a page outline of UpCodes' home page while signed out (see below) |

## 7. A plain-language request (needs an Anthropic API key)

Ask for something by topic, for example "fire pump power sources in the California Electrical Code
2022". Expected: Claude works out the code and section, asks if something is unclear, and the pull
runs. The section text is never in the status log.

## 8. The screenshot fallback (needs an Anthropic API key)

Turn on **Settings → Claude → Let Claude look at the page when CodePull cannot find a section on it**.
Then request a section the app cannot place by itself: one whose chapter address does not follow the
usual numbering, for example a section in an appendix or a continued chapter.

| Check | Expected |
|---|---|
| The account window appears without taking the focus while Claude looks | Yes, and it hides again afterwards |
| The pull completes, marked **Needs review** with a note that Claude found it on a screenshot | Compare its start and end with the page |
| Nothing but code, chapter and code-list pages was opened | Check the window's address while it works |

If Claude gives up, the pull says why in one line. Capture it by hand instead.

## 9. A bundle

Approve a small project plan, let it finish, and choose **Export bundle**.

| Check | Expected |
|---|---|
| `COMBINED-with-contents.pdf` opens, with a contents page and bookmarks | Yes |
| Each section in it is the same as its own PDF in `pdf/` | Yes. Page numbers restart for each section |
| The contents page lists sections, codes and pages only | No reasons, dates or addresses |

If you ever see the site ask for human verification or tell you to slow down, the app should already
have stopped that account and paused the site. If it did not, choose **Pause all** and export
diagnostics.

## When something is wrong

**Settings → Advanced → Export diagnostics** saves a zip with the app's version, settings, queue
states and activity log. It holds no code text, no page content, no passwords and no API key.

**Accounts → Save page outline** (with that account's window on the problem page) saves the page's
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
