/**
 * One-off backfill of missed PVZ calls for a period given at launch. A miss is
 * registered the same way as by the reconcile: `registerMiss` under
 * `novofon:<session_id>`, merged by phone.
 *
 * `preview` (the default) only returns the list `enqueue` / `exclude` /
 * `review`. `write` needs the approved `ref` values from that list, reads the
 * report and the queue again, and plans writes only for the approved misses
 * that are still `enqueue`. An incomplete report writes nothing, and the
 * reconcile boundary is never touched.
 *
 * The list holds no phones: `client` only tells which entries share one.
 * Nothing here writes or starts a call.
 *
 * Inline it after `pvz-schedule.js`, `callback-queue.js`, `callback-intake.js`,
 * `novofon-reports.js`, `callback-metrics.js` and `callback-reconcile.js`.
 */

const BACKFILL_PREVIEW = "preview"
const BACKFILL_WRITE = "write"
// The dispatcher expires a request after the same number of working days.
const BACKFILL_MAX_WORKING_DAYS = 2
// Date and time are both required. Without an offset the time is Moscow.
const BACKFILL_TIME_RE =
  /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})?$/

const readBackfillTime = (value) => {
  const text = String(value ?? "").trim()
  return BACKFILL_TIME_RE.test(text) ? parseMoscowTime(text) : null
}

const findBackfillLaunchProblem = ({ mode, approved, from, till, now }) => {
  if (mode !== BACKFILL_PREVIEW && mode !== BACKFILL_WRITE) {
    return "invalid_mode"
  }
  if (!(from && till && from < till && from < now)) {
    return "invalid_period"
  }
  return mode === BACKFILL_WRITE && approved.length === 0
    ? "approval_missing"
    : ""
}

// A wider margin than the webhook match window needs.
const buildBackfillEventsSql = (from, till) =>
  [
    "SELECT event_key, status, phone, reason, session_id, request_id, occurred_at",
    "FROM novofon_callback_events",
    `WHERE occurred_at >= ${sqlText(from)}::timestamptz - interval '1 hour'`,
    `AND occurred_at <= ${sqlText(till)}::timestamptz + interval '1 hour'`,
  ].join("\n")

// `input` is the launch parameters: from, till, mode, approved.
const readBackfillLaunch = (input, now) => {
  const mode = String(input?.mode || BACKFILL_PREVIEW).trim()
  const approved = String(input?.approved || "")
    .split(/[\s,;]+/)
    .filter(Boolean)
  const from = readBackfillTime(input?.from)
  const till = readBackfillTime(input?.till)
  const failure = findBackfillLaunchProblem({
    mode,
    approved,
    from,
    till,
    now,
  })
  if (failure) {
    return {
      mode,
      approved,
      failure,
      from: "",
      till: "",
      eventsSql: "SELECT 1 WHERE false",
    }
  }
  const start = from.toISOString()
  const end = new Date(Math.min(till.getTime(), now.getTime())).toISOString()
  return {
    mode,
    approved,
    failure,
    from: start,
    till: end,
    eventsSql: buildBackfillEventsSql(start, end),
  }
}

const emptyBackfill = (launch, failure) => ({
  mode: launch.mode || BACKFILL_PREVIEW,
  failure,
  from: launch.from || "",
  till: launch.till || "",
  write: false,
  counts: { enqueue: 0, exclude: 0, review: 0 },
  list: [],
  approvable: "",
  eventSql: [],
  updates: [],
  inserts: [],
})

// A call of this phone that may have served the miss, as its review reason.
const findBackfillDoubt = (calls, phone, at) =>
  calls.find(
    (call) =>
      call.phone === phone &&
      (call.reason === "call_in_progress" ||
        (mayBeTalk(call) &&
          (!call.occurredAt || Date.parse(call.occurredAt) >= at))),
  )?.reason

// No open request for the phone, but another one has already seen this miss.
const findHandlingRequest = (queue, phone, at) => {
  const samePhone = queue.filter((row) => normalizePhone(row.phone) === phone)
  if (samePhone.some(isOpenRow)) {
    return
  }
  return samePhone.find(
    (row) =>
      reconcileTime(lastAppealAt(row)) >= at ||
      reconcileTime(row.updatedAt) >= at - RECONCILE_ROW_LAG_MS,
  )
}

const backfillEnqueueReason = (queue, decision) => {
  if (decision.action === "insert") {
    return "new_request"
  }
  const current = queue.find((row) => row.planKey === decision.update.planKey)
  return current?.status === UNCONFIRMED_STATUS
    ? "confirms_request"
    : "merged_into_request"
}

const judgeBackfillMiss = ({
  miss,
  queue,
  calls,
  talks,
  schedule,
  failure,
  now,
}) => {
  const exclude = (reason) => ({ action: "exclude", reason })
  const review = (reason) => ({ action: "review", reason })
  if (!miss.phone) {
    return review("no_phone")
  }
  if (isReflected(queue, miss)) {
    return exclude("already_registered")
  }
  const at = reconcileTime(miss.occurred_at)
  const talk = talks.get(miss.phone)
  if (talk && reconcileTime(talk.at) >= at) {
    return exclude("served")
  }
  const decision = registerMiss({ event: miss, rows: queue, talk })
  if (decision.action === "served") {
    return exclude("served")
  }
  if (decision.action === "duplicate") {
    return exclude("already_registered")
  }
  // Only a confirmed insert or merge may be queued. Anything else is held.
  if (decision.action !== "insert" && decision.action !== "update") {
    return review(decision.action || "unhandled_decision")
  }
  // A talk may be unread.
  if (failure) {
    return review(failure)
  }
  const doubt = findBackfillDoubt(calls, miss.phone, at)
  if (doubt) {
    return review(doubt)
  }
  if (
    workingDaysBetween(schedule, new Date(at), now) > BACKFILL_MAX_WORKING_DAYS
  ) {
    return review("expired")
  }
  const handled = findHandlingRequest(queue, miss.phone, at)
  if (handled) {
    return review(`request_${handled.status}`)
  }
  return {
    action: "enqueue",
    reason: backfillEnqueueReason(queue, decision),
    decision,
  }
}

// A call that is not a proven miss is never queued.
const judgeBackfillCall = ({ call, queue, talks }) => {
  if (
    call.sessionId &&
    queue.some((row) => String(row.inbound_session_id) === call.sessionId)
  ) {
    return { action: "exclude", reason: "already_registered" }
  }
  const talk = talks.get(call.phone)
  if (
    talk &&
    call.occurredAt &&
    reconcileTime(talk.at) >= reconcileTime(call.occurredAt)
  ) {
    return { action: "exclude", reason: "served" }
  }
  return { action: "review", reason: call.reason }
}

// Confirms the webhook events of this call, or records the call itself.
const buildBackfillEventSql = (miss, events, matches) => {
  const confirmations = matches
    .filter((match) => match.sessionId === miss.session_id)
    .map((match) =>
      buildConfirmEventSql(match.event.event_key, match.sessionId),
    )
  if (confirmations.length > 0) {
    return confirmations
  }
  return events.some((event) => event.session_id === miss.session_id)
    ? []
    : [buildSessionEventSql(miss)]
}

// Oldest first. Phones are replaced by a number within this list.
const toBackfillList = (entries) => {
  const clients = new Map()
  return [...entries]
    .sort((left, right) => reconcileTime(left.at) - reconcileTime(right.at))
    .map(({ ref, phone, action, reason, at }) => {
      if (phone && !clients.has(phone)) {
        clients.set(phone, clients.size + 1)
      }
      return {
        ref,
        client: clients.get(phone) ?? null,
        action,
        reason,
        at: at || "",
      }
    })
}

const planBackfill = ({
  launch,
  report,
  rows,
  events,
  schedule,
  now,
}) => {
  const from = Date.parse(launch.from)
  const till = Date.parse(launch.till)
  const isInPeriod = (value) => {
    const at = reconcileTime(value)
    return at >= from && at <= till
  }
  const isWrite = launch.mode === BACKFILL_WRITE
  const approved = new Set(launch.approved)
  const failure = report.incomplete ? `report_${report.reason}` : ""

  const calls = classifyReport(report.rows, now)
  const talks = latestTalks(calls)
  const matches = matchEvents(events, report.rows, calls, now)
  const misses = collectMisses({ calls, events, matches, now }).filter((miss) =>
    isInPeriod(miss.occurred_at),
  )
  const original = readPlanRows(rows)
  const queue = [...original.values()]
  const entries = []
  const accepted = []

  for (const miss of misses) {
    const verdict = judgeBackfillMiss({
      miss,
      queue,
      calls,
      talks,
      schedule,
      failure,
      now,
    })
    const entry = {
      ref: miss.session_id,
      phone: miss.phone,
      at: miss.occurred_at,
      action: verdict.action,
      reason: verdict.reason,
    }
    if (verdict.action !== "enqueue") {
      entries.push(entry)
      continue
    }
    // Became due for the queue after the list was approved.
    if (isWrite && !approved.has(miss.session_id)) {
      entries.push({ ...entry, action: "review", reason: "not_approved" })
      continue
    }
    entries.push(entry)
    // Also in preview, so that a second miss of a phone is shown as merged.
    applyDecision(queue, verdict.decision)
    accepted.push(miss)
  }

  const missSessions = new Set(misses.map((miss) => miss.session_id))
  for (const call of calls) {
    const isSkipped =
      call.kind !== "review" ||
      call.reason === "manual_unconfirmed" ||
      call.scenarioId === CALLBACK_SCENARIO_ID ||
      missSessions.has(call.sessionId) ||
      (call.occurredAt && !isInPeriod(call.occurredAt))
    if (!isSkipped) {
      entries.push({
        ref: call.sessionId,
        phone: call.phone,
        at: call.occurredAt,
        ...judgeBackfillCall({ call, queue, talks }),
      })
    }
  }

  // Webhook events without a session: listed only. `matched_review` is already
  // listed as its call.
  for (const { event, sessionId, reason } of matches) {
    if (
      sessionId ||
      reason === "matched_review" ||
      !isInPeriod(event.occurred_at)
    ) {
      continue
    }
    const phone = normalizePhone(event.phone)
    const talk = talks.get(phone)
    const isServed =
      reason === "matched_talk" ||
      Boolean(
        talk && reconcileTime(talk.at) >= reconcileTime(event.occurred_at),
      )
    entries.push({
      // Never the event key itself: a provisional one holds the phone.
      ref: eventIdentity(event.event_key),
      phone,
      at: toIso(event.occurred_at),
      action: isServed ? "exclude" : "review",
      reason: isServed ? "served" : reason,
    })
  }

  const list = toBackfillList(entries)
  const counts = { enqueue: 0, exclude: 0, review: 0 }
  for (const item of list) {
    counts[item.action] += 1
  }
  const isWritable = isWrite && !failure && accepted.length > 0
  const writes = isWritable
    ? {
        eventSql: accepted.flatMap((miss) =>
          buildBackfillEventSql(miss, events, matches),
        ),
        ...buildRowWrites(queue, original),
      }
    : { eventSql: [], updates: [], inserts: [] }

  return {
    ...emptyBackfill(launch, failure),
    write: isWritable,
    counts,
    list,
    approvable: list
      .filter((item) => item.action === "enqueue")
      .map((item) => item.ref)
      .join(","),
    ...writes,
  }
}

// The `*Items` are the `json` of the items of the three read nodes.
const runBackfill = async ({
  launch,
  scheduleItems,
  eventItems,
  queueItems,
  post,
  token,
  now,
}) => {
  if (launch.failure || !launch.from) {
    return emptyBackfill(launch, launch.failure || "plan_failed")
  }
  const readFailed = [scheduleItems, eventItems, queueItems].some((items) =>
    items.some((item) => item.error),
  )
  if (readFailed) {
    return emptyBackfill(launch, "read_failed")
  }
  let schedule
  try {
    schedule = indexSchedule(scheduleItems)
  } catch {
    return emptyBackfill(launch, "schedule_missing")
  }
  if (!token) {
    return emptyBackfill(launch, "token_missing")
  }
  // Up to now: a talk after the period serves a miss inside it.
  const report = await loadCallReport({
    post,
    token,
    from: new Date(Date.parse(launch.from) - RECONCILE_OVERLAP_MS),
    till: now,
  })
  return planBackfill({
    launch,
    report,
    rows: uniqueRowsById(queueItems),
    events: eventItems.filter((event) => event.event_key),
    schedule,
    now,
  })
}

// The result of a `write` run. No phones: the write plan is left out.
const finishBackfill = ({ plan, eventResults, updatedIds, insertResults }) => ({
  mode: plan.mode,
  failure: hasFailedWrite({ plan, eventResults, updatedIds, insertResults })
    ? "write_failed"
    : "",
  from: plan.from,
  till: plan.till,
  updatedRows: updatedIds.length,
  insertedRows: succeededIds(insertResults).length,
  counts: plan.counts,
  list: plan.list,
})

module.exports = {
  finishBackfill,
  planBackfill,
  readBackfillLaunch,
  runBackfill,
}

// Stripped together with the exports when inlined, where all are in scope.
var { indexSchedule, workingDaysBetween } = require("./pvz-schedule")
var {
  UNCONFIRMED_STATUS,
  lastAppealAt,
  normalizePhone,
  parseMoscowTime,
  registerMiss,
} = require("./callback-queue")
var { sqlText, uniqueRowsById } = require("./callback-intake")
var {
  CALLBACK_SCENARIO_ID,
  classifyReport,
  mayBeTalk,
} = require("./novofon-reports")
var { eventIdentity } = require("./callback-metrics")
var {
  RECONCILE_OVERLAP_MS,
  RECONCILE_ROW_LAG_MS,
  applyDecision,
  buildConfirmEventSql,
  buildRowWrites,
  buildSessionEventSql,
  collectMisses,
  hasFailedWrite,
  isOpenRow,
  isReflected,
  latestTalks,
  loadCallReport,
  matchEvents,
  readPlanRows,
  reconcileTime,
  succeededIds,
  toIso,
} = require("./callback-reconcile")
