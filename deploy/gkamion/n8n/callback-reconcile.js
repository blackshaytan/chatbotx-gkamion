/**
 * Five-minute reconcile of the PVZ callback queue with `get.calls_report`.
 * It never starts a call and writes nothing itself: `runReconcile` reads the
 * report through the injected `post` and returns a write plan, and
 * `finishReconcile` decides whether the boundary may move.
 *
 * Inline it after `callback-queue.js`, `callback-intake.js` and
 * `novofon-reports.js`.
 *
 * The workflow applies the plan in this order: event SQL, row updates (guarded
 * by id, version and status as read), row inserts, boundary. A crash or a lost
 * write leaves the boundary, so the next run rereads the interval and applies
 * only what the queue does not reflect yet.
 */

const RECONCILE_STREAM = "calls_report"
const RECONCILE_OVERLAP_MS = 30 * 60 * 1000
const RECONCILE_MIN_INTERVAL_MS = 15 * 60 * 1000
const RECONCILE_MAX_REQUESTS = 200
// A webhook may still be writing the request of a younger event.
const RECONCILE_SETTLE_MS = 5 * 60 * 1000
// How far a stored row time may trail the start of the call it was made for.
const RECONCILE_ROW_LAG_MS = 5 * 60 * 1000
const RECONCILE_RETRY_MS = 5 * 60 * 1000
const RECONCILE_ALERT_AFTER_MS = 30 * 60 * 1000
const RECONCILE_ALERT_INTERVAL_MS = 60 * 60 * 1000
const RECONCILE_MAX_REVIEWS = 200
// Too many rows for one interval: a narrower one can still be read completely.
const RECONCILE_SPLIT_REASONS = new Set([
  "short_page",
  "no_progress",
  "page_limit",
])
// The report shows neither a talk nor an operator dial, for example at night.
// The webhook is sent only past the greeting and the menu, so it proves a miss.
const RECONCILE_CONFIRMABLE_REVIEWS = new Set([
  "no_operator_dial",
  "employees_unknown",
])
const RECONCILE_CHAT_REASON = "client_chat_request"

// Unreadable or missing times are 0.
const reconcileTime = (value) => parseMoscowTime(value)?.getTime() ?? 0

const toIso = (value) => new Date(reconcileTime(value)).toISOString()

// Every page of the interval. `incomplete` never proves that there was no talk.
const loadCallReport = async ({ post, token, from, till }) => {
  const rowsById = new Map()
  const intervals = [[from, till]]
  let requests = 0
  const finish = (reason) => ({
    rows: [...rowsById.values()],
    incomplete: Boolean(reason),
    reason,
  })

  while (intervals.length > 0) {
    const [start, end] = intervals.shift()
    let paging = startReportPaging()
    while (!paging.done) {
      if (requests >= RECONCILE_MAX_REQUESTS) {
        return finish("request_limit")
      }
      requests += 1
      let response
      try {
        response = await post(
          buildReportRequest({
            token,
            from: start,
            till: end,
            offset: paging.offset,
            limit: paging.limit,
          }),
        )
      } catch (error) {
        // The error may quote the request with the token: keep only the fact.
        response = { error: true }
      }
      paging = appendReportPage(paging, response)
    }
    for (const row of paging.rows) {
      rowsById.set(reportRowId(row), row)
    }
    if (!paging.incomplete) {
      continue
    }
    const canSplit =
      RECONCILE_SPLIT_REASONS.has(paging.reason) &&
      end.getTime() - start.getTime() > RECONCILE_MIN_INTERVAL_MS
    if (!canSplit) {
      return finish(paging.reason)
    }
    const middle = new Date((start.getTime() + end.getTime()) / 2)
    intervals.unshift([start, middle], [middle, end])
  }
  return finish("")
}

// Calls come oldest first, so the latest talk of a phone wins.
const latestTalks = (calls) =>
  new Map(
    calls
      .filter((call) => call.kind === "talk" && call.phone && call.talkAt)
      .map((call) => [
        call.phone,
        { at: call.talkAt, sessionId: call.sessionId, reason: call.reason },
      ]),
  )

// `queue` is the in-memory copy of the table that the plan is built on.
const replaceRow = (queue, next) => {
  const index = queue.findIndex((row) => row.planKey === next.planKey)
  queue[index] = next
}

const addRow = (queue, row, closesId) => {
  queue.push({ ...row, planKey: `new-${queue.length}`, closesId })
}

const applyDecision = (queue, decision) => {
  if (decision.close) {
    replaceRow(queue, decision.close)
  }
  if (decision.update) {
    // A confirmed session settles the review note of an unconfirmed row.
    const note = String(decision.update.last_error || "")
    replaceRow(
      queue,
      note.startsWith("review:")
        ? { ...decision.update, last_error: "" }
        : decision.update,
    )
  }
  if (decision.insert) {
    addRow(queue, decision.insert, decision.close?.id)
  }
}

const isOpenRow = (row) =>
  ACTIVE_STATUSES.has(String(row.status)) || row.status === UNCONFIRMED_STATUS

// Session match, or the call falls into the misses the row already counts. Only
// the latest session is stored, so the span covers the merged ones.
const isReflected = (queue, event) =>
  queue.some((row) => {
    if (String(row.inbound_session_id || "") === event.session_id) {
      return true
    }
    if (
      row.status === UNCONFIRMED_STATUS ||
      normalizePhone(row.phone) !== event.phone
    ) {
      return false
    }
    const firstMiss =
      row.first_miss_at ||
      (row.reason === RECONCILE_CHAT_REASON ? null : row.event_datetime)
    const first = reconcileTime(firstMiss)
    const last = reconcileTime(row.last_miss_at || firstMiss)
    const at = reconcileTime(event.occurred_at)
    return Boolean(first) && at >= first - RECONCILE_ROW_LAG_MS && at <= last
  })

// An open request, or one that changed after the event and so has seen it.
const hasRequestSince = (rows, phone, at) =>
  rows.some(
    (row) =>
      normalizePhone(row.phone) === phone &&
      (isOpenRow(row) ||
        reconcileTime(row.updatedAt) >= at - RECONCILE_ROW_LAG_MS),
  )

// Each stored `unconfirmed` event with its confirmed session, or why it has none.
const matchEvents = (events, reportRows, calls, now) => {
  const callsBySession = new Map(calls.map((call) => [call.sessionId, call]))
  return events
    .filter((event) => event.status === UNCONFIRMED_STATUS)
    .map((event) => {
      const match = matchUnconfirmedEvent(event, reportRows, now)
      if (match.status !== "confirmed") {
        return { event, reason: match.reason }
      }
      const call = callsBySession.get(match.sessionId)
      const isMiss =
        call.kind === "miss" ||
        (call.kind === "review" &&
          RECONCILE_CONFIRMABLE_REVIEWS.has(call.reason))
      return isMiss
        ? { event, sessionId: match.sessionId }
        : { event, reason: `matched_${call.kind}` }
    })
}

// One miss per session, oldest first. A webhook event keeps its own reason, so
// it goes before the report row of the same call.
const collectMisses = ({ calls, events, matches, now }) => {
  const callStarts = new Map(
    calls.map((call) => [call.sessionId, call.occurredAt]),
  )
  const misses = new Map()
  const add = ({ sessionId, phone, reason, occurredAt }) => {
    if (!misses.has(sessionId)) {
      misses.set(
        sessionId,
        buildEvent({
          sessionId,
          phone,
          reason,
          occurredAt: callStarts.get(sessionId) || occurredAt,
          now,
        }),
      )
    }
  }

  for (const { event, sessionId } of matches) {
    if (sessionId) {
      add({ ...event, sessionId, occurredAt: event.occurred_at })
    }
  }
  // Recorded and confirmed earlier: the request write may have been lost.
  for (const event of events) {
    if (
      event.session_id &&
      event.status !== UNCONFIRMED_STATUS &&
      event.reason !== RECONCILE_CHAT_REASON
    ) {
      add({
        ...event,
        sessionId: event.session_id,
        occurredAt: event.occurred_at,
      })
    }
  }
  for (const call of calls) {
    if (call.kind === "miss") {
      add(call)
    }
  }
  return [...misses.values()].sort(
    (left, right) =>
      reconcileTime(left.occurred_at) - reconcileTime(right.occurred_at),
  )
}

const applyMisses = (queue, misses, talks) => {
  for (const event of misses) {
    if (!isReflected(queue, event)) {
      applyDecision(
        queue,
        registerMiss({ event, rows: queue, talk: talks.get(event.phone) }),
      )
    }
  }
}

// An event without a confirmed session keeps a request that is never dialed. A
// lost one is restored under the same event key, and the reason stays on it.
const applyUnmatched = (queue, matches, talks, now) => {
  for (const { event, sessionId, reason } of matches) {
    if (sessionId) {
      continue
    }
    const phone = normalizePhone(event.phone)
    const at = reconcileTime(event.occurred_at)
    const isLost =
      !(reason.startsWith("matched_") || hasRequestSince(queue, phone, at)) &&
      now.getTime() - at >= RECONCILE_SETTLE_MS
    if (isLost) {
      applyDecision(
        queue,
        registerMiss({
          event: {
            ...event,
            phone,
            session_id: "",
            occurred_at: toIso(event.occurred_at),
          },
          rows: queue,
          talk: talks.get(phone),
        }),
      )
    }
    const row = queue.find(
      (candidate) =>
        candidate.status === UNCONFIRMED_STATUS &&
        normalizePhone(candidate.phone) === phone,
    )
    if (row) {
      replaceRow(queue, changeRequest(row, { last_error: `review:${reason}` }))
    }
  }
}

// The event keeps no briefing, so a restored chat request is called without one.
const recoverChats = (queue, events, talks, now) => {
  for (const event of events) {
    const phone = normalizePhone(event.phone)
    const at = reconcileTime(event.occurred_at)
    if (
      event.reason !== RECONCILE_CHAT_REASON ||
      !(event.request_id && phone) ||
      now.getTime() - at < RECONCILE_SETTLE_MS
    ) {
      continue
    }
    const talk = talks.get(phone)
    const isHandled =
      (talk && reconcileTime(talk.at) >= at) ||
      queue.some((row) => row.request_id === event.request_id) ||
      hasRequestSince(
        queue.filter((row) => row.status !== UNCONFIRMED_STATUS),
        phone,
        at,
      )
    if (!isHandled) {
      addRow(queue, {
        phone,
        reason: event.reason,
        request_id: event.request_id,
        status: "pending",
        attempts: 0,
        version: 1,
        miss_count: 0,
        event_datetime: toIso(event.occurred_at),
        briefing_at: toIso(event.occurred_at),
      })
    }
  }
}

// Returns how many requests the talks closed.
const closeServed = (queue, talks) => {
  let closedCount = 0
  for (const row of [...queue]) {
    const talk = talks.get(normalizePhone(row.phone))
    if (!talk) {
      continue
    }
    const closed = closeRequest({
      row,
      expectedVersion: Number(row.version || 0),
      closedAt: talk.at,
      sessionId: talk.sessionId,
      reason: talk.reason,
    })
    if (closed) {
      replaceRow(queue, closed)
      closedCount += 1
    }
  }
  return closedCount
}

// No phones here: the list is kept in workflow static data.
const collectReviews = (calls, matches, queue) => {
  const openPhones = new Set(
    queue.filter(isOpenRow).map((row) => normalizePhone(row.phone)),
  )
  const fromCalls = calls
    .filter(
      (call) =>
        call.kind === "review" &&
        call.reason !== "call_in_progress" &&
        // Also every call of other departments: keep those we wait for.
        (call.reason !== "manual_unconfirmed" || openPhones.has(call.phone)),
    )
    .map((call) => ({
      sessionId: call.sessionId,
      reason: call.reason,
      at: call.occurredAt,
    }))
  const fromEvents = matches
    .filter((match) => !match.sessionId)
    .map((match) => ({
      sessionId: "",
      reason: match.reason,
      at: toIso(match.event.occurred_at),
    }))
  return [...fromCalls, ...fromEvents]
}

const buildSessionEventSql = (event) => {
  const values = [
    event.event_key,
    event.status,
    event.phone,
    event.reason,
    event.session_id,
    event.request_id,
  ].map(sqlText)
  return [
    "INSERT INTO novofon_callback_events (event_key, status, phone, reason, session_id, request_id, occurred_at)",
    `SELECT ${values.join(", ")}, ${sqlText(event.occurred_at)}::timestamptz`,
    // A confirmed webhook event of this call already holds its own key.
    `WHERE NOT EXISTS (SELECT 1 FROM novofon_callback_events WHERE session_id = ${sqlText(event.session_id)})`,
    "ON CONFLICT (event_key) DO NOTHING",
  ].join("\n")
}

const buildConfirmEventSql = (eventKey, sessionId) =>
  [
    "UPDATE novofon_callback_events",
    `SET status = 'confirmed', session_id = ${sqlText(sessionId)}`,
    `WHERE event_key = ${sqlText(eventKey)} AND status = 'unconfirmed'`,
  ].join("\n")

const RECONCILE_TEXT_COLUMNS = [
  "status",
  "phone",
  "reason",
  "event_datetime",
  "callback_not_before",
  "request_id",
  "first_miss_at",
  "last_miss_at",
  "inbound_session_id",
  "closed_at",
  "closed_session_id",
  "closed_reason",
  "last_error",
  "briefing_at",
]

const toRowColumns = (row) => ({
  ...Object.fromEntries(
    RECONCILE_TEXT_COLUMNS.map((name) => [name, row[name] || ""]),
  ),
  version: Number(row.version || 0),
  miss_count: Number(row.miss_count || 0),
  attempts: Number(row.attempts || 0),
})

const emptyPlan = (failure) => ({
  failure,
  eventSql: [],
  updates: [],
  inserts: [],
  reviews: [],
  processedUntil: "",
})

// The rows as read, each with the key the plan tracks it by.
const readPlanRows = (rows) =>
  new Map(
    rows.map((row) => [String(row.id), { ...row, planKey: String(row.id) }]),
  )

// Guarded writes for the rows of `queue` that differ from the `original` ones.
const buildRowWrites = (queue, original) => ({
  updates: queue
    .filter((row) => row.id && original.get(row.planKey) !== row)
    .map((row) => {
      const read = original.get(row.planKey)
      return {
        guard: {
          id: row.id,
          version: Number(read.version || 0),
          status: read.status,
        },
        row: toRowColumns(row),
      }
    }),
  inserts: queue
    .filter((row) => !row.id)
    .map((row) => ({ row: toRowColumns(row), closesId: row.closesId ?? null })),
})

const planReconcile = ({ report, from, till, rows, events, now }) => {
  const calls = classifyReport(report.rows, now)
  const talks = latestTalks(calls)
  const original = readPlanRows(rows)
  const queue = [...original.values()]
  const eventSql = []
  let matches = []
  // Session events this plan writes for misses the event table did not hold.
  let writtenEvents = []

  // Misses and confirmations need the whole interval: a talk may be unread.
  if (!report.incomplete) {
    // Older events have talks outside the report that was read.
    const recent = events.filter(
      (event) => reconcileTime(event.occurred_at) >= from.getTime(),
    )
    matches = matchEvents(recent, report.rows, calls, now)
    const misses = collectMisses({ calls, events: recent, matches, now })
    const knownSessions = new Set(
      [...events, ...matches.map((match) => ({ session_id: match.sessionId }))]
        .map((event) => event.session_id)
        .filter(Boolean),
    )
    const newMisses = misses.filter(
      (miss) => !knownSessions.has(miss.session_id),
    )
    writtenEvents = newMisses.map((miss) => ({
      id: eventIdentity(miss.event_key),
      at: metricTime(miss.occurred_at),
    }))
    eventSql.push(
      ...matches
        .filter((match) => match.sessionId)
        .map((match) =>
          buildConfirmEventSql(match.event.event_key, match.sessionId),
        ),
      ...newMisses.map(buildSessionEventSql),
    )
    applyMisses(queue, misses, talks)
    applyUnmatched(queue, matches, talks, now)
    recoverChats(queue, recent, talks, now)
  }
  const reviews = collectReviews(calls, matches, queue)
  const closedByTalk = closeServed(queue, talks)

  const { updates, inserts } = buildRowWrites(queue, original)
  // Never past the start of an ongoing call. A stuck one is left to review.
  const unfinished = calls
    .filter((call) => call.reason === "call_in_progress" && call.occurredAt)
    .map((call) => Date.parse(call.occurredAt))

  return {
    failure: report.incomplete ? `report_${report.reason}` : "",
    eventSql,
    updates,
    inserts,
    reviews,
    processedUntil: report.incomplete
      ? ""
      : new Date(Math.min(till.getTime(), ...unfinished)).toISOString(),
    // Anonymous: counts, times and statuses only. See callback-metrics.js.
    observation: {
      events: events
        .filter((event) => event.reason !== RECONCILE_CHAT_REASON)
        .map((event) => ({
          id: eventIdentity(event.event_key),
          at: metricTime(event.occurred_at),
        })),
      writtenEvents,
      requests: rows.map((row) => ({
        id: String(row.id),
        at: metricTime(row.first_miss_at || row.event_datetime),
      })),
      restoredEvents: writtenEvents.length,
      closedByTalk,
      gauge: buildOpenGauge(queue, now),
    },
  }
}

// The arguments are the `json` of the items of the three read nodes.
const runReconcile = async ({
  stateItems,
  eventItems,
  queueItems,
  post,
  token,
  now,
}) => {
  const readFailed = [stateItems, eventItems, queueItems].some((items) =>
    items.some((item) => item.error),
  )
  const boundary = parseMoscowTime(stateItems[0]?.processed_until)
  if (readFailed || !boundary) {
    return emptyPlan("read_failed")
  }
  if (!token) {
    return emptyPlan("token_missing")
  }
  const from = new Date(boundary.getTime() - RECONCILE_OVERLAP_MS)
  const report = await loadCallReport({ post, token, from, till: now })
  return planReconcile({
    report,
    from,
    till: now,
    rows: uniqueRowsById(queueItems),
    events: eventItems.filter((event) => event.event_key),
    now,
  })
}

const succeededIds = (results) =>
  results
    .filter((result) => result.id && !result.error)
    .map((result) => String(result.id))

// An insert that replaces a request waits for that request to be closed.
const prepareRowInserts = (plan, updateResults) => {
  const updatedIds = succeededIds(updateResults)
  const inserts = (plan.inserts || []).filter(
    (insert) =>
      !insert.closesId || updatedIds.includes(String(insert.closesId)),
  )
  return (inserts.length > 0 ? inserts : [{ skip: true }]).map((insert) => ({
    ...insert,
    updatedIds,
  }))
}

const rememberReviews = (memory, reviews) => {
  const byKey = new Map(
    [...(memory.reviews || []), ...reviews].map((review) => [
      `${review.sessionId || review.at}:${review.reason}`,
      review,
    ]),
  )
  memory.reviews = [...byKey.values()].slice(-RECONCILE_MAX_REVIEWS)
}

// A code only: no phones and no API error texts.
const describeReconcileFailure = (failure) =>
  `Очередь обратных звонков: сверка с отчётом Novofon не проходит больше 30 минут, причина ${failure}. Граница сверки не сдвигается.`

// Sets `memory.nextCheckAt` and returns the alert of a failure that lasts.
const takeReconcileAlert = (
  memory,
  failure,
  now,
  describe = describeReconcileFailure,
) => {
  if (!failure) {
    memory.failingSince = 0
    memory.nextCheckAt = ""
    return ""
  }
  memory.failingSince = memory.failingSince || now.getTime()
  memory.nextCheckAt = new Date(
    now.getTime() + RECONCILE_RETRY_MS,
  ).toISOString()
  if (
    now.getTime() - memory.failingSince < RECONCILE_ALERT_AFTER_MS ||
    now.getTime() - Number(memory.alertedAt || 0) < RECONCILE_ALERT_INTERVAL_MS
  ) {
    return ""
  }
  memory.alertedAt = now.getTime()
  return describe(failure)
}

// True when any planned write did not report success.
const hasFailedWrite = ({ plan, eventResults, updatedIds, insertResults }) =>
  eventResults.some((result) => result.error) ||
  plan.updates.some(
    (update) => !updatedIds.includes(String(update.guard.id)),
  ) ||
  succeededIds(insertResults).length < plan.inserts.length

// `memory` is the reconcile part of the workflow static data and is changed.
const finishReconcile = ({
  plan,
  eventResults,
  updatedIds,
  insertResults,
  memory,
  now,
}) => {
  let failure = "plan_failed"
  if (Array.isArray(plan.updates)) {
    const writeFailed = hasFailedWrite({
      plan,
      eventResults,
      updatedIds,
      insertResults,
    })
    // A failed read or report explains more than the write that followed it.
    failure = plan.failure || (writeFailed ? "write_failed" : "")
    rememberReviews(memory, plan.reviews)
  }
  observeReconcile(memory, plan, failure, now)
  const failureAlert = takeReconcileAlert(memory, failure, now)
  return {
    failure,
    alertText: [failureAlert, takeOldestAgeAlert(memory, plan, now)]
      .filter(Boolean)
      .join("\n"),
    boundarySql: failure
      ? ""
      : [
          "UPDATE novofon_reconcile_state",
          `SET processed_until = ${sqlText(plan.processedUntil)}::timestamptz, updated_at = now()`,
          `WHERE stream = ${sqlText(RECONCILE_STREAM)}`,
        ].join("\n"),
  }
}

module.exports = {
  RECONCILE_OVERLAP_MS,
  RECONCILE_ROW_LAG_MS,
  applyDecision,
  buildConfirmEventSql,
  buildRowWrites,
  buildSessionEventSql,
  collectMisses,
  finishReconcile,
  hasFailedWrite,
  isOpenRow,
  isReflected,
  latestTalks,
  loadCallReport,
  matchEvents,
  planReconcile,
  prepareRowInserts,
  readPlanRows,
  reconcileTime,
  runReconcile,
  succeededIds,
  takeReconcileAlert,
  toIso,
}

// Stripped together with the exports when inlined, where all are in scope.
var {
  ACTIVE_STATUSES,
  UNCONFIRMED_STATUS,
  buildEvent,
  changeRequest,
  closeRequest,
  normalizePhone,
  parseMoscowTime,
  registerMiss,
} = require("./callback-queue")
var { sqlText, uniqueRowsById } = require("./callback-intake")
var {
  appendReportPage,
  buildReportRequest,
  classifyReport,
  matchUnconfirmedEvent,
  reportRowId,
  startReportPaging,
} = require("./novofon-reports")
var {
  buildOpenGauge,
  eventIdentity,
  metricTime,
  observeReconcile,
  takeOldestAgeAlert,
} = require("./callback-metrics")
