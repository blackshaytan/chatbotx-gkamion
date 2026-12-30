# Novofon manager callback drafts

Inactive copies of the live callback workflows. Do not import over the active
workflows until rollout is approved.

- `pvz-schedule.js` is the single schedule calculator used by both drafts.
- `callback-queue.js` holds accept, claim, retry and verify transitions.
- `novofon-reports.js` pages `get.calls_report` and classifies its rows as
  `miss`, `talk`, `ignore` or `review`. It also matches an `unconfirmed` webhook
  event to a report call. An `incomplete` report does not prove that there was
  no talk. Inline it after `callback-queue.js`.
- `callback-reconcile.js` plans the reconcile branch of the dispatcher draft
  (see below). Inline it after the queue, intake and report modules.
- `callback-guard.js` checks the talks again before a call, an expiry or a task
  (see below). Inline it after the reconcile module.
- `callback-metrics.js` keeps anonymous counters in workflow static data and
  the oldest-age alert (see below). Inline it after the intake and report
  modules, before the reconcile module.
- `callback-backfill.js` plans the one-off backfill draft (see below). Inline it
  after the schedule, queue, intake, report, metrics and reconcile modules.
- A failed callback request (max attempts, missing report, expired, or a call
  stuck without a session) first gets status `task_pending`. The next dispatcher
  run creates the staff task through `tasks.createCallback` and only then marks
  the row `failed`. If the API errors, the row stays `task_pending`, every run
  retries it, and the alert carries no phone.
- A missed call window is different: the request stays open and dialing goes on,
  as the staff task does not replace the call. One run may both create the task
  and dial, in either order. Saving the task keeps the status read again right
  before the POST, clears `call_until` and sets `last_error = window_missed`. On
  an API error nothing is saved: the next run sends the task again, and dialing
  does not wait for it.
- `CHATBOTX_CALLBACK_TASK_URL` points at `POST /v1/tasks/callback`; the token
  needs the `tasks` and `contacts` scopes. `externalRequestId` is
  `novofon-callback:<row.id>`, so one request keeps one task.
- `pvz-schedule.seed.json` is the weekly Konkovo calendar plus New Year dates.
- Tokens stay in n8n env: `NOVOFON_DATA_API_TOKEN`, `MANAGER_CALLBACK_SECRET`,
  `NOVOFON_CALLBACK_SCENARIO_ID`, `NOVOFON_VIRTUAL_PHONE`,
  `NOVOFON_OPERATOR_GROUP_ID`, `CHATBOTX_CALLBACK_TASK_URL`,
  `CHATBOTX_CALLBACK_TASK_TOKEN`, `CHATBOTX_CALLBACK_TASK_USER_ID`,
  `CALLBACK_ALERT_URL`. Drafts never embed a token.
- The draft webhook path is `novofon/callback-draft` so it cannot replace the
  live `novofon/callback` listener before rollout.
- `schema.sql` lists additive columns. Apply them only during rollout.
- `callback-intake.js` is the draft webhook intake. Confirmed fields only:
  `phone`, `reason` (`after_hours` or `operators_no_answer`), `datetime`,
  `callback_not_before`, the chat fields (`request_id`, `briefing`,
  `importance`, `conversation_id`, `contact_id`, `new_request_allowed`) and the
  Bearer secret for chat. Unknown fields such as a session id are not read.
  The daytime Novofon request sends `numa` (phone) and `start_time` (call
  start, epoch seconds) in the body. They are used only for misses, and only
  when `phone` or `datetime` is missing.
- A Novofon miss is registered through `registerMiss` with an `unconfirmed`
  event and never dialed until a report confirms its session.
- Each event is recorded first with `INSERT ... ON CONFLICT (event_key) DO
  NOTHING` into `novofon_callback_events` (Postgres node without a credential
  id; the credential is set at rollout). A conflict means the request was
  already registered: it never inserts, closes or reopens a request. The only
  write allowed then is a chat `update` of the `pending` row that stores the
  same `request_id` (briefing, importance, conversation and contact). A row
  matched by phone only is not changed, and the chat answer says
  `alreadyQueued`. A `request_id` found only on rows that are no longer active
  writes nothing at all. Request writes are guarded by the `version` that was
  read.

## Reconcile (dispatcher draft)

Every 5 minutes, before the dialing branch, the draft reads the calls report
from the stored boundary minus 30 minutes up to now. It never starts a call.
The calls and tasks chain is connected after `Finish Reconcile`, so it starts
only when the reconcile of the same run is over and reads the queue after it.

- The boundary is `novofon_reconcile_state.processed_until`, stream
  `calls_report`. The first run seeds it at the start of the current Moscow
  calendar day, so same-day misses are recovered (the 30-minute overlap still
  applies). Older history is a separate backfill run that needs the owner's
  approval.
- It moves only after a complete report and successful writes, and never past
  the start of a call that is still in progress. A call without `finish_time`
  for more than 2 hours is `review` / `stuck_call_in_progress` and does not
  hold it.
- With an incomplete report only found talks close requests. No misses are
  registered and nothing is confirmed. Too many rows for one interval make it
  read narrower intervals.
- A report miss goes through `buildEvent` and `registerMiss` under
  `novofon:<session_id>`. A talk closes a request through `closeRequest` only if
  it is not older than the latest appeal.
- An `unconfirmed` event is confirmed by `matchUnconfirmedEvent` when the call
  shows no talk. Its key stays; the session id is stored on it.
- A recorded event without a request gets the request back. A restored chat
  request has no briefing.
- `review` calls create and close nothing. Their reason and session id (no
  phone) are kept in workflow static data, `reconcile.reviews`; an unconfirmed
  row also gets `last_error = review:<reason>`.
- A failure that lasts 30 minutes sends one alert per hour.
- Needs `helpers.httpRequest` in Code nodes, `$env` access and a Postgres
  credential on the reconcile nodes. The external task runner exposes `helpers`,
  and `this` is not the Code node context there.

## Check before calls and tasks (dispatcher draft)

`callback-guard.js` runs in `Check Service` on the work picked by `Select Due
Work`: verification, expiry, tasks (also `window_missed` and `task_pending`)
and calls. It reads one paged report that covers the oldest latest appeal among
those requests, at most 30 days back.

- A confirmed talk after the latest appeal closes the request: no call, no task.
- A possible talk after it (a manual outgoing call, conflicting flags, a stuck
  call) sets status `review` with `last_error = review:<reason>`. Such a request
  is never dialed and gets no task, does not block a new request from the same
  phone, and is closed by the reconcile if a confirmed talk is found. The alert
  lists row ids only. Staff resolves it by hand. A request without a usable
  phone or time, or older than 30 days, goes to `review` as well.
- A call in progress, an API error or an incomplete report defer the decision
  without using an attempt: `next_attempt_at` gets the next check time. A
  failure that lasts 30 minutes sends one alert per hour.
- `verifying` ends when its 30-minute deadline passes: without a report row the
  task reason is `report_missing`, without `finish_time` it is
  `report_unfinished` (the task still waits for the talk check).
- If the client appealed again after the callback talk, the request stays
  `pending` with a new set of attempts.
- Rows are read again right before the task POST and the call. A new appeal
  rejects both. A call also needs the decision version, or one step more when
  saving the `window_missed` task made it. A started call is never cut, and a
  created task is never closed automatically.
- Every dispatcher write is filtered by the `version` read (missing is 0) and
  increases it. Apply the `version = 0` backfill from `schema.sql` first:
  without it rows with a NULL version are neither dialed nor updated.

## Metrics and oldest-age alert (dispatcher draft)

Counters live in workflow static data, not in a table: `reconcile.metrics`
(written by `Finish Reconcile`) and `guard.metrics` (written by `Check
Service`). Aggregates and the age alert hold counts, ages, statuses and
failure codes only. No phone, token or task text is stored or sent. The
48-hour dedup window may keep queue row ids and stable event keys
(`novofon:<session_id>`, `chat:<request_id>`). A provisional event key carries
the phone, so only its time part is kept as an identity.

- `reconcile.metrics.totals`: `cycles`, `failedCycles`, `newEvents` (webhook
  events first seen in the read window, chat events excluded), `newRequests`
  (queue rows first seen, from any path), `restoredEvents` (session events the
  reconcile wrote for misses the event table did not hold), `closedByTalk`
  (requests closed by a talk in the reconcile), `restoredShare`
  (`restoredEvents / (newEvents + restoredEvents)`).
- `reconcile.metrics.failures`: count per failure code (`read_failed`,
  `token_missing`, `report_<reason>`, `write_failed`, `plan_failed`).
- `reconcile.metrics.gauge`: last observed `openCount`, `byStatus` (open
  statuses: `pending`, `calling`, `verifying`, `unconfirmed`, `task_pending`,
  `review`), `oldestStatus`, `oldestAgeMs` and `observedAt`. The age uses
  `first_miss_at`, or `event_datetime` when that is missing.
- `guard.metrics.totals`: `cycles`, `closedByTalk` and `reviewed` and
  `deferred` (one per row and verdict per cycle), `retryCalls` (calls of a
  request with attempts already), `taskPosts` (tasks sent to the API in the
  cycle, including repeats after an API error), `rowErrors`.
- `guard.metrics.failures`: count per failure code (`row_error`,
  `report_<reason>`).

Limits of the counts: the first cycle after deployment only records what
exists and counts nothing. A write that fails is counted again when a later
cycle replans it. An event that is written late, with an occurred time older
than the read window, is never counted as new. Repeats are measured by
`retryCalls` and `taskPosts`; webhook redeliveries are not visible from here.

The oldest-age alert is the only alert in this module.
`METRICS_OLDEST_ALERT_MS` in `callback-metrics.js` (72 hours) sets the
threshold, and it fires at most once an hour. Its text names the status and the count, never a phone or an id. A
review or a stuck request that stays open keeps it firing hourly until staff
resolve it.

## One-off backfill (separate draft, manual)

`novofon-callback-backfill.draft.json` registers missed calls of a past period.
It has a manual trigger only and stays inactive. It is generated in GitHub
Actions together with the other drafts. Run it only after the schema, the
dispatcher protection and the new intake are rolled out, and with the owner's
permission.

Parameters are set in `Launch Parameters` for each run:

- `from`, `till`: `YYYY-MM-DD HH:MM:SS` (Moscow) or ISO with an offset. Both are
  empty in the draft. `till` is cut at the launch time.
- `mode`: `preview` (default) or `write`.
- `approved`: for `write`, the approved `ref` values, separated by commas.

Steps:

1. Run `preview`. It writes nothing. Open the output of `Plan Backfill`: `list`
   has `ref`, `client`, `action`, `reason` and `at` for every entry. There are
   no phones; `client` only tells which entries share a number.
2. The owner approves the list. `approvable` holds the `ref` values of all
   `enqueue` entries.
3. Run again with the same period, `mode = write` and `approved`. The report and
   the queue are read again, so a miss served in the meantime drops out. Only
   approved entries that are still `enqueue` are written. A new candidate is
   listed as `review` / `not_approved`.

Actions:

- `enqueue`: `new_request`, `merged_into_request` (same phone, no second
  request) or `confirms_request` (an `unconfirmed` row gets its session).
- `exclude`: `served`, `already_registered`.
- `review` (never written, never dialed): `expired` (more than 2 working days
  old), a possible talk or a call in progress, `request_<status>` (another
  request has already seen the miss), an inbound call that is not a proven miss
  (for example `no_operator_dial`), a webhook event without a session, and
  `report_<reason>`.

A miss goes through `registerMiss` under `novofon:<session_id>`, so a second run
of the same period adds nothing. An incomplete report writes nothing. The
backfill never reads or moves the reconcile boundary, does not close requests
served by talks (the reconcile and the pre-call check do that), except an open
request that a newer approved miss replaces, and does not restore chat requests.

If `Backfill Result` shows `write_failed`, run `preview` again: written misses
show up as `already_registered`.

Checks without real calls:

```bash
node deploy/gkamion/n8n/test-pvz-schedule.js
node deploy/gkamion/n8n/test-callback-queue.js
python3 deploy/gkamion/n8n/build-draft-workflows.py
node deploy/gkamion/n8n/test-dispatcher-payload.js
```
