# Validating against the live site

This version was built and tested without loading a page from the live site. Everything the app does
with a page is proven in real Chromium against a synthetic site that reproduces two page structures.
Before you rely on the app, confirm the points below on your own machine with your own subscription.
It takes about forty minutes, and about an hour more for the checks added in 0.2 (sections 10 to 15),
most of it waiting for a whole code to pull. The checks added on 30 November 2026 (sections 17 to 19,
and new rows in sections 10, 12 and 14) take about half an hour more.

**This checklist is for a person, running the app on their own machine with their own account.**
UpCodes asks automated agents not to access its site (see
[UpCodes: access and terms](compliance/upcodes.md)), so an automated development session must not
browse it to run these checks. Read that page before you start.

You are checking that the app **reads** sections correctly, and that it **notices** when the site
wants something from you.

## Before you start

1. Install and start the app (see the README).
2. In Settings, leave the pacing at its defaults.
3. Add an account, open its window and sign in by hand.

The app opens the pages itself. Watch the first pulls with **Show the account window while CodePull
is pulling** ticked in Settings, so you see what it opens.

## 1. Signing in

| Check | Expected |
|---|---|
| The sign-in page loads in the account window | Yes. If you are sent to an identity provider that will not open, note its host name. It needs adding to `loginAllowedHosts` in `src/sites/upcodes/urls.ts` |
| After you sign in, the toolbar says you are signed in | Within a few seconds. If it does not, open the site's user menu, leave it open and choose Done. The Accounts screen then shows the result and the reason |
| Once signed in, let a pull run, then open the account window on the code page it left and choose Done, then Check now | The account still shows **Signed in** and **Sign-in confirmed** with the earlier time, not "Sign-in not confirmed" |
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
| Tables appear as tables. Figures and equations appear as pictures, at the size the page shows them; one that could not be captured is a marked gap | Yes |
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
| The same request against a page that adopts **with** amendments | Pulled, and saved as the jurisdiction's adopted text with a note saying the banner says with amendments. The app never labels amended text as model text |
| A **whole code** as model text (Wyoming's IBC 2021 is listed as unamended in the site notes) | Every chapter is pulled. Chapters are marked model text only if the app read "Adopts Without Amendments" on the page; otherwise each note says why. If the page does say so and the note says no such banner was found, save a page outline on that page and export diagnostics |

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

**Let Claude look at the page when CodePull cannot find a section on it** is on unless it was turned
off (**Settings → Show advanced settings**). Request a section the app cannot place by itself: one whose chapter address does not follow the
usual numbering, for example a section in an appendix or a continued chapter.

| Check | Expected |
|---|---|
| The account window appears without taking the focus while Claude looks | Yes, and it hides again afterwards |
| The pull completes, marked **Needs review** with a note that Claude found it on a screenshot | Compare its start and end with the page |
| Nothing but code, chapter and code-list pages was opened | Check the window's address while it works |
| While Claude looks, **Pull queue → Claude cost** names the pull and its cost grows with each step | Note the pull's final cost and tokens |
| That cost is close to what the Anthropic Console shows for the same minutes | Usage there can lag by a few minutes. The app's figure is an estimate from its price list |
| **Left under your limit** on the panel fell by about the pull's cost | Yes. It is the monthly spending limit in Settings less the month's estimate |
| With the monthly spending limit set below the month's estimate, a retry of a pull the app cannot place stops with **Claude is stopped**, and nothing is sent | Yes. Set the limit back afterwards, then **Retry** |

If Claude gives up, the pull says why in one line. Capture it by hand instead.

## 9. A bundle

Approve a small project plan, let it finish, and choose **Export bundle**.

| Check | Expected |
|---|---|
| `COMBINED-with-contents.pdf` opens, with a contents page and bookmarks | Yes |
| Each section in it is the same as its own PDF in `pdf/` | Yes. Page numbers restart for each section |
| The contents page lists sections, codes and pages only | No reasons, dates or addresses |

## 10. Formatting the reader now keeps

Find a section with each of these on the live site, pull it, and compare the PDF and the Word file with
the page.

| Check | Expected |
|---|---|
| A defined term in italics, such as *public way*, and its plural | One italic run over the whole phrase in both documents, even where the term is a link |
| A mixed fraction such as 1¹/₂ | The two small digits raised and lowered as on the page. Text not changed |
| Units such as m², ft³ in text and inside a table | Superscripts kept in both places |
| ® or ™ after a standard's name, including inside italic amendment text | Small and raised, upright where the page shows it upright |
| An amended (italic) subsection title, list number or CSS-counter marker | Italic as on the page |
| A heading or titled paragraph whose period sits inside the italics | The period is italic too |
| A table whose columns the page centres or sets to the right, including its header row | The same alignment in both documents. A column set from the left stays from the left |
| An equation followed by "For SI:" and "where" lines | In the PDF, the equation is never the last thing on a page with its "For SI:" or "where" on the next |

If the site sets superscripts by a means other than `sup` or `vertical-align`, note it: the reader
would then miss them.

## 11. Site chrome inside a section

Look for anything placed inside a section's text that is not code: a box offering diagrams or a trial,
a strip of product cards, a "New" or "Premium" badge, a card of related diagrams.

| Check | Expected |
|---|---|
| None of it is in the pull, the PDF or the Word file | Yes. If any is, save a page outline: the chrome rules are drawn from invented fixtures |
| No code text is missing because of these rules | Compare the outline and the text with the page carefully, especially shaded notes and boxed exceptions |

## 12. Figures, equations and review pictures

Pull a section with a figure and, if you can find one, an equation.

| Check | Expected |
|---|---|
| The account window appears for a moment without taking the focus, then hides | Yes, once per section with pictures |
| Each figure is in both documents, at about the size the page shows it, and is the right picture | Yes. A figure taller or wider than the account window stays a gap |
| Nothing from inside a figure appears as text | Yes |
| On Windows, with another window over the account window, the pictures are still captured | Note what happens. If they come out as gaps, watch the pull with **Show the account window** ticked |
| A pull marked **Needs review** shows a picture of the source beside each flagged block in the viewer | Yes, outlined, captioned *On the source page*. The picture shows the same place on the page |
| A figure near a chat button, a bar fixed to the window, or a term whose tooltip opens on hover | The picture has none of them in it. If one could not be avoided, the figure is a gap that says something was drawn over it. Note which control it was |
| An exported PDF, Word file, `.pull.json` and bundle hold none of those review pictures | Yes |

## 13. Long pages and wide tables

| Check | Expected |
|---|---|
| A long section or chapter: no page of the PDF ends on "Exception:" or "Exceptions:", a lead-in ending with a colon, a list number alone, or a table caption | Yes |
| A table that runs onto the next page repeats its header row there | In the PDF and in Word |
| A wide table: every column is on the page, nothing cut off at the right | Smaller text, or a landscape page when it would be smaller than 70 % |
| The Word file opens without a repair prompt in Word | Yes, including one with a landscape table or a picture |

## 14. A whole code

Pick a short code (a few dozen chapters at most). On **New request**, choose **Whole code**.

| Check | Expected |
|---|---|
| **Read the contents** loads one page: the code's contents | The pacing panel goes up by one |
| The plan lists every chapter and appendix in the contents' order | Compare with the site's contents |
| Chapters marked "[Reserved]" in the contents show as Reserved | Yes, and they are never opened |
| Appendices are named by letter and pulled | Note the appendix address form the site uses |
| The estimate before approval is about right for your pacing | Note how long the whole code took |
| The plan's Claude line before approval, and the queue's **Claude cost** panel while it runs | Note how many chapters Claude was asked about, and the final **Spent so far** |
| Each chapter's PDF holds the whole chapter, start to end, in order | Spot-check two chapters against the site, one of them long: compare its last section with the page's last section |
| A chapter's PDF ends without a gap mark, and the chapter is **Verified** unless something else needs review | Yes, once its page was scrolled to a complete end. "CodePull scrolled through the page but could not confirm…" means it was not: note what the page showed at its end |
| A chapter or annex the site's contents show greyed out, with no link (NFPA 70's informative annexes, for example) | Listed as **Not hosted** in the plan, never loaded, GAP in `INDEX.md` and under "Chapters the site does not host" in `GAPS.md` |
| A chapter whose page prints only "[Reserved]" finishes with no document | Yes, marked reserved in the bundle |
| A chapter the jurisdiction deleted, shown struck through in the site's contents (a Wisconsin IFC chapter, for example) | Listed as **Deleted** in the plan, never loaded, DELETED in `INDEX.md` and under "Chapters deleted by the jurisdiction" in `GAPS.md`. If the root contents do not strike it, its job ends **Deleted by the jurisdiction (no text)** with no document, and the account is not stopped |
| A chapter the jurisdiction amended, with some sections struck through | Leave the site's amendment styling as it is (do not choose **Reset amendment styling**). Compare the PDF with the page: note whether any struck-through text appears in it |
| A very long chapter reads without "The page did not answer" | Note the longest chapter that worked |
| The bundle's `INDEX.md` lists every chapter as TEXT, RESERVED, DELETED or GAP with pages and checksum | Yes, and the checksums match the files |

## 15. Reissue

After you have delivered a bundle, choose **Reissue documents** on its plan.

| Check | Expected |
|---|---|
| No page is loaded | The pacing panel does not change |
| A new bundle folder appears beside the delivered one; the delivered one is unchanged | Yes |
| With nothing improved since, every document is marked Reissued: no, and is byte for byte the delivered file | Yes |
| `INDEX.csv` and `manifest.json` give the delivered and current checksum for each document | Yes. No document mentions a reissue |

If you ever see the site ask for human verification or tell you to slow down, the app should already
have stopped that account and paused the site. If it did not, choose **Pause all** and export
diagnostics.

## 16. Check for updates

This needs no UpCodes account. The update check was tested against a recorded GitHub, not the real
one, so run it once on the network you work from.

| Check | Expected |
|---|---|
| Before you choose the button | **Settings → About** says CodePull checks only when you ask |
| **Check for updates** on the newest release | "You have the latest version" with your version number and the time |
| The same on your office network or VPN | The same answer. "Could not reach GitHub" means a firewall or proxy blocks `api.github.com`; ask for it to be allowed, or look at the releases page by hand |
| On an older release, once a newer one is out | The panel names the newer version, its date and its installer; **What is new** shows its notes as plain text |
| **Open download page** | Your browser opens that version's release page on GitHub, and the installer named in the panel is on it |

## 17. Pages that load as they are read

Added 30 November 2026. The owner's notes from pulling by hand say a chapter page must be scrolled to
its end before all of it is there. These checks confirm what the app does about it.

Tick **Show the account window while CodePull is pulling** for the first two.

| Check | Expected |
|---|---|
| Pull a whole long chapter (NFPA 13 or NFPA 70 has several) | The window scrolls from the top of the page to its end once, a screen at a time, then returns. Note how long it took |
| Does the page grow as it scrolls? | **Settings → Show advanced settings → Export diagnostics**: the activity log's `page.scrolled` line says `grew: true` if the page loaded more as it scrolled, and `complete: true` if the end stayed the end. Note both |
| Pull a section near the end of a long chapter, by number, after the app restarts | It is found. If the page loads as it is read, the log shows one `page.scrolled` for it, with `scope: section` |
| Pull another section from the same chapter page | No second scroll: the log shows no new `page.scrolled` |
| Choose **Pause all** while a chapter page is scrolling | The scrolling stops at once and the pull goes back to waiting |
| Open the account's window yourself while it is scrolling | The scrolling stops at once; nothing else is done to the page |
| On Windows, tick **Show the account window**, minimize it, and queue a few sections and a chapter | It stays down between pulls. It comes up without taking the focus only while the chapter scrolls or a figure is kept, then goes back down. Note any time it comes up and stays up |
| On Windows, untick **Show the account window**, and let a long chapter pull while another window covers the account window | Note whether the pull is **Verified**, or marked "could not confirm that all of it had loaded". The second means Windows stopped drawing the covered window, and the chapter should be pulled again with the window in view |

If a pull stops with "took text away from this page while CodePull scrolled down it", the site keeps only
a window of each chapter at a time. Export diagnostics and note the chapter: CodePull will not read
such a page in pieces.

## 18. Pages still loading

Added 30 November 2026. A chapter page is now read while its pictures are still arriving, and a
section waits only for its own pictures. Proven on an invented page whose one picture takes 25
seconds; these checks confirm it on the site.

| Check | Expected |
|---|---|
| Pull a section with no figure from a chapter with many figures (an NFPA 13 chapter with many diagrams), after the app restarts | The pull finishes without waiting for the page's pictures. Note how long it took |
| Pull a section with a figure from the same kind of page, right after it opens | The figure is kept as a picture, not a gap. If the page was still bringing it in, the activity log (**Export diagnostics**) has a `page.pictures` line with `arrived: true` |
| Pull a second section of the same chapter at once | No new page load: the open page is reused while its pictures arrive |
| A slow connection, or a chapter whose pictures take long: pull a section with a figure | Either the figure, or a gap that says the picture had not finished loading. Never a stop saying the page finished loading without any numbered section headings |
| Let a pull meet a sign-out with a saved password while the network is slow | The app types the password only once the sign-in page has finished loading, as before. A page that takes much longer than 20 seconds stops the account; note it if that happens |

If a pull stops with "The page changed during capture", note whether the site loaded the page again or
showed another chapter by itself while the pull was reading it.

## 19. Chapters that failed their check, and a chapter of standards

Added on 30 November 2026, after a whole-code pull on a live account left three chapters blocked
with "Document verification failed (V2)" and saved a chapter of referenced standards as one line.
Three causes of that failure were reproduced with invented pages and fixed. None of them was the
one the live chapters met. The next export of the diagnostics, with the failed check's own report in
it, named the cause the same day: a list item whose marker ("2.1.") was too wide for its column and
was broken, with its period left on the next page
([decision 3](adr/0003-documents.md#list-markers)). That is fixed too.

| Check | Expected |
|---|---|
| Pull again a chapter that ended **Check failed** | It is saved. If it is blocked again, the message names the document, the page of the PDF, the block and the two characters ("the page has … where the PDF has …"). Export diagnostics: the `job.blocked` line for that pull has the same under `checks` |
| Pull the chapter of referenced standards (the last chapter of most model codes) | All of it is read, not its heading alone. It is marked **Needs review** with "The page prints no numbered sections under this heading". Check where it ends |
| Look at a table with long words in narrow columns in a saved PDF | No word is broken with a hyphen the page does not print |
| Start the app from a terminal and pull a chapter, then export diagnostics | If the terminal printed `handshake failed … net_error -202`, `logs.jsonl` has a `page.requests_failed` line naming the hosts. Note whether any has kind `image` |
| In Settings, untick **Capture the adopting-agency table and print it in documents**, then pull a chapter that still fails | If it now passes, the table is what the PDF check trips on: say so with the diagnostics |

## 20. Diagnostics of a whole run

Added on 1 December 2026, with the export that shows what each run did
([decision 12](adr/0012-diagnostics.md)). Run it after the whole code in step 14, with the app's
window covering the account window for part of the run.

| Check | Expected |
|---|---|
| Export diagnostics and open `SUMMARY.md` | The whole code is listed under its code and edition, every chapter in order with an outcome, a total time and its parts. The parts of each row add up to its total |
| Read the **Pacing** column | Close to 12 to 20 seconds for each page load, at the default pacing. Far more is the hourly or daily limit; note which |
| Read the **Scrolling** column for chapters scrolled while the window was covered | Comparable to the chapters scrolled in view. If they are far shorter and the chapter ended **Needs review**, the `page.scrolled` lines in `logs.jsonl` for those pulls say `complete: false`: note it ([decision 2](adr/0002-reading-the-page.md)) |
| Read the **Pictures** column for a chapter with many figures | The time it took to keep them. A chapter whose figures arrived as gaps says so in its notes (`figure_not_captured`) |
| A chapter that needed review | Its notes name the codes (for example `boundary_unconfirmed`), and **Why pulls need review** counts them |
| Search every file of the export for a sentence from a chapter you pulled, for your account's name and for the words of a request you typed | None is found |
| Open the account window and pause while a chapter is being read, then resume | The pull's notes say `requeued: taken_by_user` or `halted`, and the pull ends normally |
| **Problems** in `SUMMARY.md` | Note every `error` line. `app/error` and `screens/error` lines give where in the app's files they were thrown |

## 21. A code a state wrote itself

Added on 2 December 2026, after Wisconsin's plumbing code drafted a whole-code plan with nothing to
pull ([decision 2](adr/0002-reading-the-page.md#a-code-a-state-wrote-itself)). Use the Wisconsin
plumbing code, or another state's own code numbered with a word in front.

| Check | Expected |
|---|---|
| **Whole code**, pick the code | The edition box is cleared, with a hint that the site lists the code with no year. Enter a year |
| **Read the contents** | Every chapter is **To pull**, named "Chapter SPS 381" and so on; each appendix the site lists beside a chapter is **To pull** as "Chapter SPS 382 Appendix". None is **Cannot place** |
| Approve and let three chapters and one appendix run | Each is saved, its header line names the chapter as printed, and its note says the page printed no edition year and the year is yours |
| Open an appendix pull | It starts at the appendix's own heading. If it was refused or started elsewhere, note the heading the appendix page prints |
| **Quick pull**, **Enter exact section**, section `SPS 382.20` | The section alone is pulled, with its subsections. If the page opened at the wrong place, copy the address of the section from the browser (its part after `#`) into the report |
| The library | The pulls are named "Chapter SPS 381" and "§ SPS 382.20" and, ticked and combined, go in chapter order with each appendix after its chapter |
| Type the request `IBC 903.2` as a section | Refused with "Enter the section number without the code's name" |

## 22. A state of two words

Added on 3 December 2026, after North Carolina's fire code could not be found: the app asked for
`/codes/north-carolina`, and the site's list is at `/codes/north_carolina`. Use North Carolina, or
any state whose name is two words.

| Check | Expected |
|---|---|
| **Enter exact section**, type `North Carolina` as the jurisdiction | It becomes `north_carolina` |
| **Read the list from UpCodes** | The list of North Carolina's codes arrives. Each code's page address, copied from the account window, starts `up.codes/viewer/north_carolina/`. If it starts any other way, note the part after `/viewer/` |
| **Whole code**, the North Carolina fire code, **Read the contents** | The plan lists every chapter and appendix |
| Approve and let one chapter run | It is saved, and the library shows the jurisdiction as NORTH CAROLINA |
| A plain-language request: "the whole North Carolina fire code, latest edition" | The planner lists North Carolina's codes and drafts the plan without asking where the code is |

## 23. A model code a state titles by its own year

Added on 3 December 2026, after every chapter of North Carolina's fire code stopped with "The viewer
does not display a code title matching this edition" (`upcodes@2.7.1`). The site keeps the code at
`up.codes/viewer/north_carolina/ifc-2021`; its pages are thought to print North Carolina's own year,
2024. Use North Carolina's fire code, or another model code a state titles by the year it adopted it.

| Check | Expected |
|---|---|
| **Whole code**, the North Carolina fire code | The edition box is filled with 2021, the year in the address |
| In the account window, on a chapter page | Note the year the code's name prints in the search box and in the window's title |
| **Read the contents**, approve, and let three chapters run | Each is saved under 2021. Its note says the title prints the year you noted and that the address names 2021. Its PDF's header line starts with the code's name as the page prints it |
| **Quick pull**, **Enter exact section**, a section of chapter 9, edition 2018 | Refused: the stop says the title prints the year you noted, not 2018 |
| The same section, edition the year you noted | Saved under that year, with no note about the year |

## 24. Text Chromium does not select

Added on 3 December 2026, after chapter 6 of North Carolina's mechanical code (`imc-2021`) stopped
twice with "The page text and the captured text differ" (`upcodes@2.7.2`) while chapters 1 to 5 and
7 to 15 were saved. From `upcodes@2.7.3` text a table cell prints but marks as not selectable, and an
equation's hidden source, no longer stop a pull, and the stop says where the difference is.

| Check | Expected |
|---|---|
| **Retry** chapter 6 of the North Carolina mechanical code | Saved. Its tables keep every character the page prints, note letters included |
| If it stops again | The message names a part of the chapter, its kind (running text, a table, …), how far in, and the two characters by kind. Export diagnostics: `SUMMARY.md` shows the same beside the pull, and `logs.jsonl` has it under `differs` |
| In the account window, at that place on the page | Note whether it is a collapsed box (an arrow or "Show more" that opens text), a box to type in, or something else. Send that with the diagnostics, without the code text |

## 25. A table split into groups

Added on 3 December 2026, after chapter 6 of North Carolina's mechanical code (`imc-2021`) stopped a
third time (`upcodes@2.7.3`), in a table: "the page has U+003C, the reader letter", both accounts the
same length. The reader took every header group of a table first and every footer group last;
the page holds and draws them in place. From `upcodes@2.7.4` a table is compared in the order the
page holds it and kept in the order the page draws it.

| Check | Expected |
|---|---|
| **Retry** chapter 6 of the North Carolina mechanical code | Saved |
| In its PDF, a table with a heading row in the middle (a group of sizes, then a row such as "Exposed …", then more sizes) | The heading row is where the page shows it, not at the top of the table, and is not repeated at the top of a following page |
| A table with notes under it, in the page and in the PDF | The notes are the last rows of the table in both |
| If it stops again | Send the diagnostics. Note what the page shows at the named place, without the code text |

## When something is wrong

**Settings → Show advanced settings → Export diagnostics** saves a zip that shows what each run did:
open `SUMMARY.md` in it first. It holds no code text, no page content, nothing typed into a request,
no passwords and no API key. `README.txt` in the zip says what each file holds.

**Accounts → Save page outline** (with that account's window on the problem page) saves the page's
structure: element tags, nesting, which blocks look like headings, marker patterns. It contains no
text. This is what a developer needs to see why a heading was not recognized.

The usual causes, and where the fix goes:

| Symptom | Likely cause | Where |
|---|---|---|
| "Not printed on the page" for a section that is there | Headings printed in a way the reader does not treat as headings | `headingOf` in `src/extract/page.ts` |
| Text from site controls in a pull | A control the reader did not recognize | The chrome rules at the top of `src/extract/page.ts` |
| "The page text and the captured text differ" | The reader and Chromium disagree about what is visible | The message and `differs` in the log name the part, its kind and the two characters. "The page has end, the reader letter" is text the reader counted that Chromium does not select: a collapsed box, a text box, or hidden text. See [decision 2](adr/0002-reading-the-page.md#text-chromium-does-not-select) |
| Signed in, but the app says "unknown" | The site's signed-in page changed | `src/sites/upcodes/session.ts` |
| Wrong chapter opened first | The numbering convention does not hold for this code | Nothing to fix: the app reads the contents and remembers. Or paste the address once |
| Site clutter in a pull, or code text missing near a shaded box | The in-section chrome rules matched too little or too much | `chromeBox` in `src/extract/page.ts` |
| A figure is a gap although the window showed it | It moved or changed size between reading and capture, does not fit the window, or something else was drawn over it | `captureElements` in `src/browser/driver.ts`, `elementBox` in `src/extract/page.ts` |
| A whole chapter ends early, or a section near the end of a chapter is "not found" | The page loads as it is read and the scroll did not bring in the rest | `loadWholePage` in `src/browser/driver.ts`, `scrollStep` in `src/extract/page.ts` |
| "Check failed" on a section | The PDF or the Word document does not read back as the text read from the page. The message and the `job.blocked` log line name the block and the characters | `verifyPdf` and `verifyDocx` in `src/document/verify.ts`; reproduce with a tree that holds that kind of block and character in `test/fidelity.electron.cjs` |
| A chapter is saved as its heading alone, or with text of the site after its end | The box around the numbered headings did not hold the chapter's text | `readLocated` in `src/extract/page.ts` |
| A whole code leaves out an annex the contents show | Its entry is printed in a way `contentsEntries` does not take for a chapter | `contentsEntries` in `src/extract/page.ts` |
| A whole code lists no chapters, or chapters without numbers | The contents page or its labels differ from the fixtures | `readToc` in `src/sites/upcodes/adapter.ts`, `chapterDesignation` in `src/shared/harvest.ts` |
| A state's own code: chapters **Cannot place**, or a section "not printed on the page" | Its chapters or sections are numbered in a way the reader does not take for a number | `chapterDesignation` in `src/shared/harvest.ts`, `canonicalSection` in `src/shared/section.ts`, `DOTTED`, `KEYWORD` and `unitKey` in `src/extract/page.ts`, `markerPattern` in `src/extract/build-tree.ts` |

After any change to the reader, bump `ADAPTER_VERSION` in `src/sites/upcodes/urls.ts`, add the
structure to the synthetic site in `test/fixtures/site.cjs` with invented text, and run
`npm run test:all`.
