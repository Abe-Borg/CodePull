# 13. Pulling sections again from the library list

**Status:** accepted, 1 December 2026. Asked for by the owner, who approved a working mockup the
same day. It builds on the library's tick boxes and status badges ([decision 10](0010-combining-library-pulls.md)).

## Context

The library shows every pull with its date and status (Needs review, Verified, Text changed and the
rest), so it is where the owner sees what needs pulling again. A pull's own page has **Pull again**,
but it takes the user to the queue, so pulling ten sections again meant opening ten pulls and
coming back to the library ten times. The owner wants to go down the list and queue pulls one at a
time, at a glance.

## Decision

- **A Pull again button on every row.** It does what the button on a pull's own page does
  (`library('refresh')`): a fresh pull of the section, never reused from the library, with the
  account it was pulled with, paced like every other page load. The user stays on the library.
- **The owner chose the words "Pull again"**, the same as on a pull's own page, over "Run again".
- **The row says where its pull is.** While a job for the section is open, its place shows
  **Waiting** (with "queue paused" while the queue or the site is paused), then the job's stage
  (Finding the page, Reading the section, Checking the documents), or, when it stopped, the reason
  as a link to the queue. A row with an open job has no button, so it cannot be queued twice.
- **Undo for the user's own click.** A pull put in the queue from this screen, while it still
  waits, can be taken back out (`job('cancel')`). Cancelling a job ends it for every plan that waits
  on it, so Undo is offered only while no other plan does (`undoable`). A job queued elsewhere, a
  project plan's for example, or one a refresh found already waiting (`alreadyWaiting`), is never
  cancelled from the library; the queue is where that is done.
- **A second click queues nothing more.** `library('refresh')` answers with the job it queued
  (`LibraryOutcome.jobId`). When a fresh pull of the same section with the same account is still
  waiting (`Store.pendingJob`), it names that job, says so (`alreadyWaiting`) and writes no second
  plan.
- **Rows keep their places.** The library lists pulls newest first, so a section pulled again would
  jump to the top when its new pull is saved, moving the rows under the user's mouse. While the
  screen is open, the new pull takes its earlier row's place instead and lights up once
  (`keepPlaces` in `src/ui/format.ts`). A pull new to the screen, such as one put back from the
  trash, goes where newest-first puts it among the other rows. The usual order comes back the next
  time the library opens. A ticked row stays ticked as its new pull.
- **No button where it cannot work.** The sample has nothing to pull. A partial pull is made from a
  whole section: pull the whole section again, then keep only some parts again. A pull whose
  account was removed shows the button greyed, with the reason on hover.
- **No message per click.** The row is the confirmation, so twenty clicks do not stack twenty
  notices over the list.

## Not done

- **Pull ticked again.** The mockup offered a button in the ticked bar to queue every ticked pull
  at once. The owner chose one click per row.
- **Another account.** Pull again uses the account the section was pulled with, as before. A new
  request chooses another.

## Consequences

Each click writes a small plan ("Refresh § …") with one job, as **Pull again** on a pull's page
always has, so the pulls show in **Project plans** and in the queue like any other. Nothing about
pacing, pausing or account stops changes: twenty clicks are twenty pulls that wait their turn. Two
log lines say what happened, with IDs only: `pull.refresh_queued` and `pull.refresh_waiting`.
