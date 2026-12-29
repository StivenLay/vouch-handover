# Decisions

- **Started:** 29 December 2026, 11:06:34 (UTC+7)
- **Stopped:** _to be filled in when work stops_

## What I built

- `POST /handover` (Hono, TypeScript): validates the feed, reads the free-text log, links entries across nights and returns an action-first list with sources.
- A plain HTML/JS view on the same endpoint: morning picker, original source per item, loading, failure and retry. It can also take a pasted feed.
- JSON logs, one line per step and per item: request ID, hotel, morning, priority, reason, refs, flags and every correction made to the model's output. No guest names or log text.

## What I skipped, and why

- **Storage and login.** The brief sends the full history in each request, so a database adds nothing yet.
- **A fallback when the model fails.** The request fails with a 5xx instead. A partial list that looks complete is worse than a clear error with a retry.
- **Translating structured events.** They are shown exactly as logged.
- **Polished design and browser tests.** The view was checked by hand.

## Reconciliation across nights

Entries become one thread when the topic matches and the rooms overlap. Guest matters, such as a deposit, also need a compatible guest name. Broad topics, such as a general complaint, also need shared words. All missed passport scans form one thread because they are one task.

State compares the thread at the start and end of the selected shift (07:00 to 07:00 hotel time):

| Before the shift     | After the shift | State              |
| -------------------- | --------------- | ------------------ |
| open                 | open            | `still_open`       |
| open                 | closed          | `newly_resolved`   |
| no thread, or closed | logged tonight  | `new_tonight`      |
| closed               | nothing new     | `resolved_earlier` |

- Only an explicit statement closes an issue. "I assume it sorted itself out" keeps it open with a flag.
- Open and closed are tracked per room, so submitting one passport does not close the other three.
- A dispute after "settled" (room 312) is `new_tonight`, with the full history in its refs and a contradiction flag.

`act` means guest safety, an active building hazard, a legal duty, disputed or unapproved money, a room that may be billed wrongly, or a guest who is leaving. Other open items are `pending`.

## Grounding

The model has one job: split the free text into entries. It never sets state, priority or action. Code checks its answer:

1. Each quote must exist in the log. `sources` holds the text cut from the log, not the model's copy.
2. Rooms, guest names and departure wording must appear in that quote.
3. A summary with a number that is not in the quote is replaced by the original text.
4. "Resolved" needs a quote that says so; otherwise the entry stays open.
5. A paragraph the model skipped is added as an unread item with a warning, so nothing disappears silently.
6. If no quote matches, the request fails.

Structured events are shown word for word. Actions are fixed sentences in code. Instructions inside a log are data: the note from room 214 is shown for review and nothing in it is applied.

Conflicts are shown with both sources, and the service does not choose. Example: room 309's four-night stay ends on 30 May, but an entry written at 00:45 on 30 May says "tomorrow".

**What this does not catch:** a translation can be wrong without adding a number. The original text is one click away, but a person has to compare them.

## Where AI helped, and one claim I checked

AI (Claude Code) wrote most of the code and tests. I chose the four main rules: explicit closure, what counts as `act`, how contradictions are shown, and what the model may do.

**A wrong AI claim.** The local server did not answer when started with `tsx watch --env-file-if-exists`. The AI concluded that `tsx watch` had exited silently, changed the command and wrote that cause in commit `489766e`. We then started three variants side by side (watch with the flag, watch without it, the flag without watch) and called `/health` on each. All three answered `{"ok":true}`, so the stated cause was not supported. The new command works and stays, but the real cause is unknown. The commit message was left as it is.

**A bug found by review.** A routine note about an open issue could close it. No sample entry triggers this. It is covered by the test "does not close an open issue because of a routine note about it".

## Limits on unseen input

- Topics for structured events come from the event type and English keywords. An unknown type in another language becomes a general note, which links less well.
- Departure dates in structured events are read from English wording only.
- A prose heading needs a day and month. Without one, entries appear under the chosen morning with a warning.
- Stay length is counted from the shift night, so a guest arriving at 00:15 on the 27th has a first night of the 26th.
- The log cache lives in memory, per server instance. After a restart the model reads the log again and wording may change.

## Hours 3 to 6

1. A scored set of logs in several languages, run against the real model on every prompt change.
2. A second check of translations against the original.
3. Stored handovers and a "done" button, so the morning team can close items.
4. A shared cache and alerts on failures and on frequent corrections.

## One thing that surprised me

_To be written by me._
