# Mira upgrade: report (2026-12-12)

Local copy only (database on this machine, real model through OpenRouter, Claude Haiku 5.5). Nothing pushed.

## Accuracy

| Set | Before (phase 1 code) | After (final) |
| --- | --- | --- |
| Basic eval, 50 questions | 44 / 50 | 44 / 50 (same six failures) |
| Hallucination traps (new, `--set traps`) | n/a | 6 / 6 |

The six basic failures are the same before and after. Five are fixtures that no longer match the local copy
(class and student counts, transport now on, "next Friday" now has an entry, a date that has passed); `howto-pay`
is model wording that flips between runs. The old 50/50 baseline from 2026-11-23 predates that data. The two
extra failures seen once in the phase 2 run (`reports-posted`, `no-grade13`) passed on one re-run and failed on the
next: wording variance, not a regression.

Traps 5 (an edit is not a yes), 8 (a yes after a restart), 9 (a reply that fails the check is corrected, never an
error) and 10 (a task made in chat, previewed, confirmed, then its first run speaks) need more than one turn, so
they are automated tests: `tests/phase1.test.js`, `tests/phase1b.test.js`, `tests/tasks.test.js`.

## Tokens (billed prompt per turn: cached tokens counted at a tenth)

| Measure | Before | After |
| --- | --- | --- |
| 8 questions in one chat (`scripts/miraCacheProbe.js`), run 1 | 42,419 | 23,842 (-44%) |
| same, run 2 on the final code | 42,419 | 26,159 (-38%) |
| Cache-hit ratio, same conversation | 38.7% | 65-67% |
| Passes per turn, same conversation | 3.13 | 2.13 |
| 50 separate questions (eval, each a fresh chat) | 19,970 | 17,094 (-14%) |

The 40% target is met across a conversation (the middle of two runs is about -41%) and is not met by the eval,
because every eval question starts a new chat, so only the passes inside one turn can share the cache.

## Latency

Median seconds per eval question: 4.3 before, 4.15 after (3.75 in the phase 2 run).

## What changed

- Phase 1 and 1b: edits are not "yes", waiting previews load first, the name check is never skipped, Mira's own
  words and the date block are not evidence, a failing provider hands over cleanly, small counts are checked,
  gpt-4o is priced and cached tokens are recorded, and a crash on every correction was fixed.
- Phase 2: steady context first and the changing part sent with the person's message, so the provider's cache hits;
  tools in name order and a chat keeps its areas for 30 minutes; the planner and the embedding search run only when
  they help; shorter tool results, access text and prompt; fewer history turns; lookups of one round run together;
  `scripts/miraTokenReport.js` and `scripts/miraCacheProbe.js`.
- Phase 3: `services/actions.js` is the one path for changes (chat and tasks); previews can wait up to 24 hours;
  `replyShape.js`; `stepLabels.js`; the chat events are documented in `README-MIRA.md`.
- Phase 4: Mira tasks behind the `mira_tasks` feature (`services/tasks.js`, `tools/taskTools.js`, the Tasks window,
  two internal endpoints on the main app).
- Phase 5: the traps set, this report.

## Left open

- Anthropic's Tool Search (`defer_loading`) was not tried: it needs the direct Anthropic path, and Mira runs on
  OpenRouter. Top-level automatic caching was not used either, for the same reason; explicit cache markers are.
- The direct Anthropic path's cache markers and the OpenRouter ones are covered by wire-shape tests only; hits
  were measured on OpenRouter.
- A task's preview is confirmed by replying "yes" in the task's chat; the Confirm button is drawn only during a live
  turn, not when a chat is reopened.
- A task owned by the school's own sign-in (not a staff row) gets its chat message but no bell note.
- `tests/tasks.test.js` has a database claim test that runs only with `TASKS_DB_TEST=postgres://...` (local copy).
- The Tasks window and the main app's `/internal/api/mira/owner` and `/mira/notify` were syntax-checked, not driven
  in a browser or against the running local app (it needs a restart to load them).

## Follow-up (same day)

- **Traps: 12 of 12**, twice in a row (`npm run eval -- --set traps`). Added to the six: an edit while a preview waits
  (2 turns), a yes after a restart (2 turns, the second clears the preview memory first), and a task made in chat
  (2 turns; the runner is then ticked and must post a code-written "Task update"). Trap 9 (a reply that fails the check
  is corrected, never an error) can't be forced with a real model: it is `tests/phase1b.test.js`, F1.
  Making the traps stable found a real gap: `add_to_my_calendar` and `find_free_time` were in no tool area, so Mira
  could never offer them. They are now in the calendar area.
- **Basic eval: 49 of 50, twice in a row**, after the fixtures were updated to the local copy (81 classes, 5,505
  students, "Fall Semester ends" on December 18, a fixed date for the calendar question, a May 2027 date for the
  activity). The one miss differs between runs (`birthdays-oct`, then `no-grade13`): wording.
- **`howto-pay`**: the answer check read a guide's own sentence ("each bill is paid on its own line") as a claim about
  the school's records. How-to answers from the guides now skip the "all / none / each" claim check
  (`answeredFromHelpGuides`, which now means a procedural question only: "how", "where", "explain", "steps to").
- **Task previews**: opening a chat returns its waiting previews (`previews` in `GET /api/chat/:id`), drawn as normal
  Confirm / Cancel cards under the last message.
- **School account and the bell**: its bell is read as the school's id or 0, which could also be a staff member's id,
  so a note can't be addressed to it safely. It gets the chat message only, and the Tasks window says so.
- **Main app tests** (`node --test tests/*.test.js` against the local copy): 1,903 tests, 135 fail, 58 skipped. The same
  135 fail on the code from before this work (the local copy lacks some migrations); one flaky name differs between the
  two runs and passes alone three times.
- **Browser walk** of the Tasks window on the local copy (Mira on :4311, mock model): create, preview, Confirm, the
  window, a run by the once-a-minute runner, the task's chat with its preview as a card, Confirm, pause, resume, cancel.
  Screenshots: `~/…/scratchpad/shots/` (not committed).
- **OpenRouter ran out of credits** (402) at the end: any further eval needs credits added first.
