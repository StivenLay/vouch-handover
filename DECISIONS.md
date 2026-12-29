# Decisions

- **Started:** 29 December 2026, 11:06:34 (UTC+7)
- **Stopped:** 29 December 2026, 12:11 (UTC+7), after checking both mornings and the browser view on the deployed URL
- **After that:** two fixes, described below, for faults found by using the live site: missing sample files, and a fault that vanished again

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
2. Rooms, guest names and departure wording must appear in that quote. If the room stands elsewhere in the paragraph, the whole paragraph becomes the evidence.
3. English log text is shown in the writer's own words. Only other languages use the model's English version, and one with a number that is not in the quote is replaced by the original.
4. "Resolved" needs a quote that says so; otherwise the entry stays open. A medical emergency stays open even if it is marked as routine.
5. Every sentence is accounted for. Unused sentences go back to the model alone. After that they become an item, are listed under `skipped`, or are shown as unread with a warning.
6. If no quote matches, the request fails.

Structured events are shown word for word. Actions are fixed sentences in code. Instructions inside a log are data: the note from room 214 is shown for review and nothing in it is applied.

Conflicts are shown with both sources, and the service does not choose. Example: room 309's four-night stay ends on 30 May, but an entry written at 00:45 on 30 May says "tomorrow".

**What this does not catch:** a translation can be wrong without adding a number. The original text is one click away, but a person has to compare them.

## Where AI helped, and one claim I checked

AI (Claude Code) wrote most of the code and tests. I chose the four main rules: explicit closure, what counts as `act`, how contradictions are shown, and what the model may do.

**The claim.** The AI's first draft of this file said that skipped log text is always shown, "so nothing disappears silently". All 46 tests passed, but they used a hand-written model answer.

- **Checked against:** the source log, by running the real model on both sample mornings (`npm run test:live`).
- **Result:** the claim was false. The model filed "That's it from me. Coffee machine in the back is acting up too..." as a greeting, and the broken machine vanished without a warning. In the next run the room 208 safe also dropped from `act` to `pending`, because its priority depended on one optional model field.
- **Corrected in:** `f740e4c`. The second look per sentence, the `skipped` list and the fixed priority for a locked safe come from this. The test fixture now repeats the model's mistake.
- **Checked again:** `npm run test:repeat -- 3` reads the log three times without a cache and compares priority, state, title, action and flag types. On the final code, all items were identical in all three runs. Only the sentence "Pretty quiet night overall." differed: it was listed as skipped in one run of three.

**An unseen log found four more faults.** `npm run test:unseen` uses a log in Indonesian, Malay and Tamil. "Aircon" at the start of a sentence was not recognized, a guest taken to hospital ranked as `fyi`, a split quote lost its room number, and a plain heading became an item. All four are fixed in `1861743` with tests.

**A cause that was never proven.** Commit `489766e` says `tsx watch` exited silently. Three variants started side by side all answered `/health`, so that cause is not supported and the real one is unknown. The commit message was left as it is.

**A live page that broke after it was checked.** The AI checked a deployment made from the command line, then pushed a commit. That push started a second deployment from GitHub without the generated sample files, and the page showed a 404. I found it by opening the site after the recorded stop time. The files are now committed, a test keeps them equal to `data/`, and the fix was checked on the deployment made by the push.

**The same fault vanished a second way.** The production logs showed one 29 May result with 12 items instead of 13. The model had read the coffee machine but marked it as a routine note, so it was treated as finished. My three repeat runs had not hit this. A fault can now only be closed by an explicit statement, whatever status the model gives it, and a test covers it.

**A bug found by review.** A routine note about an open issue could close it. No sample entry triggers this. It is covered by the test "does not close an open issue because of a routine note about it".

## Limits on unseen input

- Topics for structured events come from the event type and English keywords. An unknown type in another language becomes a general note, which links less well.
- Departure dates in structured events are read from English wording only.
- A prose heading needs a day and month. Without one, entries appear under the chosen morning with a warning.
- Stay length is counted from the shift night, so a guest arriving at 00:15 on the 27th has a first night of the 26th.
- The model runs on a free quota of 8,000 tokens a minute, about one new log a minute. There is also a limit of 100 model calls a day, and a new log uses two. The service waits up to 90 seconds in total for quota, then answers 503. A log it has already read needs no quota.
- Odd equipment noises can be ranked too high: in the unseen log a noisy service lift became a safety hazard.
- The log cache lives in memory, per server instance. After a restart the model reads the log again and wording may change.

## Hours 3 to 6

1. A scored set of logs in several languages, run against the real model on every prompt change.
2. A second check of translations against the original.
3. Stored handovers and a "done" button, so the morning team can close items.
4. A shared cache and alerts on failures and on frequent corrections.

## One thing that surprised me

What surprised me most was that the site broke after a push that only changed a document.
