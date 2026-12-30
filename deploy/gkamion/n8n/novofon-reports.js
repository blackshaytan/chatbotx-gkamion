/**
 * Paging of `get.calls_report` and classification of its rows for the PVZ
 * callback queue. Pure functions: nothing here calls Novofon or writes.
 *
 * Inline it after `callback-queue.js`, which provides `normalizePhone` and
 * `parseMoscowTime`.
 *
 * The operator group of an employee is not a confirmed report field, so it is
 * not read: the PVZ scenario id is what ties an inbound call to the PVZ.
 */

const NOVOFON_DATA_API_URL = "https://dataapi-jsonrpc.novofon.ru/v2.0"
const PVZ_SCENARIO_ID = 115380
const CALLBACK_SCENARIO_ID = 118756
const REPORT_PAGE_LIMIT = 1000
// Guards against an endless loop; reaching it marks the report incomplete.
const REPORT_MAX_PAGES = 100
// How far a webhook event may be from the call it was sent by.
const REPORT_MATCH_WINDOW_MS = 5 * 60 * 1000
// A call without `finish_time` for longer than this is not ongoing any more.
const REPORT_STUCK_CALL_MS = 2 * 60 * 60 * 1000
const REPORT_MOSCOW_OFFSET_MS = 3 * 60 * 60 * 1000
const REPORT_FIELDS = [
  "id",
  "start_time",
  "finish_time",
  "finish_reason",
  "is_lost",
  "talk_duration",
  "wait_duration",
  "direction",
  "contact_phone_number",
  "virtual_phone_number",
  "scenario_id",
  "scenario_name",
  "employees",
  "first_answered_employee_id",
  "first_talked_employee_id",
  "last_answered_employee_id",
  "call_api_external_id",
]

// The API takes Moscow wall clock without an offset.
const formatReportTime = (date) =>
  new Date(date.getTime() + REPORT_MOSCOW_OFFSET_MS)
    .toISOString()
    .slice(0, 19)
    .replace("T", " ")

// JSON-RPC body of one page. `from` and `till` are Dates. `offset` is not proven
// for this account, so the first page is requested without it.
const buildReportRequest = ({
  token,
  from,
  till,
  offset = 0,
  limit = REPORT_PAGE_LIMIT,
}) => ({
  jsonrpc: "2.0",
  method: "get.calls_report",
  id: `rep-${offset}`,
  params: {
    access_token: token,
    date_from: formatReportTime(from),
    date_till: formatReportTime(till),
    include_ongoing_calls: true,
    limit,
    ...(offset > 0 && { offset }),
    fields: REPORT_FIELDS,
  },
})

// `incomplete` stays true until the last page proves that nothing is left.
// `limit` must be the one the pages are requested with.
const startReportPaging = ({ limit = REPORT_PAGE_LIMIT } = {}) => ({
  rows: [],
  offset: 0,
  limit,
  pages: 0,
  done: false,
  incomplete: true,
  reason: "not_loaded",
})

const reportRowId = (row) => String(row?.call_session_id || row?.id || "")

/**
 * Adds one API response to the paging state. Request `state.offset` until
 * `done`. An `incomplete` report must never be read as "there were no talks".
 */
const appendReportPage = (state, response) => {
  if (state.done) {
    return state
  }
  const pages = state.pages + 1
  // An empty `reason` means the report was read completely.
  const stop = (reason, rows = state.rows) => ({
    ...state,
    rows,
    pages,
    done: true,
    incomplete: Boolean(reason),
    reason,
  })
  if (response?.error) {
    return stop("api_error")
  }
  const data = response?.result?.data
  const metadata = response?.result?.metadata
  if (!(Array.isArray(data) && metadata)) {
    return stop("bad_response")
  }
  if (!data.every(reportRowId)) {
    return stop("bad_row")
  }
  const knownIds = new Set(state.rows.map(reportRowId))
  const freshRows = data.filter((row) => !knownIds.has(reportRowId(row)))
  const rows = [...state.rows, ...freshRows]
  const hasMore = rows.length < Number(metadata.total_items || 0)
  if (data.length < state.limit) {
    return stop(hasMore ? "short_page" : "", rows)
  }
  // A full page with nothing new means `offset` was ignored.
  if (freshRows.length === 0) {
    return stop("no_progress", rows)
  }
  if (pages >= REPORT_MAX_PAGES) {
    return stop("page_limit", rows)
  }
  return { ...state, rows, pages, offset: state.offset + data.length }
}

// `is_lost` comes as a boolean or a Russian label; null means unknown.
const parseLostFlag = (value) => {
  if (value === true || value === "true" || value === "Потерянный") {
    return true
  }
  if (value === false || value === "false" || value === "Принятый") {
    return false
  }
  return null
}

// A talk needs an employee who talked: an answer or a bot is not enough.
const hasEmployeeTalk = (row) =>
  Boolean(row.first_talked_employee_id) ||
  (Array.isArray(row.employees) &&
    row.employees.some((employee) => employee?.is_talked === true))

// Result for a row that shows a talk or the duration of one.
const hasTalkTrace = (row) =>
  hasEmployeeTalk(row) || Number(row.talk_duration || 0) > 0

// Verdict for a scenario that may close a request with `talkReason`.
const judgeTalk = (row, talkReason) => {
  if (!hasEmployeeTalk(row)) {
    return { kind: "review", reason: "talk_without_employee" }
  }
  if (parseLostFlag(row.is_lost) === true) {
    return { kind: "review", reason: "conflicting_flags" }
  }
  return { kind: "talk", reason: talkReason }
}

const judgePvzInbound = (row) => {
  if (hasTalkTrace(row)) {
    return judgeTalk(row, "inbound_talk")
  }
  if (!Array.isArray(row.employees)) {
    return { kind: "review", reason: "employees_unknown" }
  }
  // Not proof of a greeting or menu hangup: busy or unavailable operators may
  // leave the list empty too, and such a miss must not be dropped.
  if (row.employees.length === 0) {
    return { kind: "review", reason: "no_operator_dial" }
  }
  if (parseLostFlag(row.is_lost) === false) {
    return { kind: "review", reason: "accepted_without_talk" }
  }
  return { kind: "miss", reason: "operators_no_answer" }
}

// Only `call_in_progress` may hold the reconcile boundary.
const unfinishedReason = (startMs, now) =>
  now.getTime() - startMs > REPORT_STUCK_CALL_MS
    ? "stuck_call_in_progress"
    : "call_in_progress"

const judgeRow = (row, { phone, sessionId, scenarioId, occurredAt }, now) => {
  const isPvz = scenarioId === PVZ_SCENARIO_ID
  const isCallback = scenarioId === CALLBACK_SCENARIO_ID
  // A missing scenario id does not prove that the call belongs to another one.
  if (scenarioId && !(isPvz || isCallback) && row.direction === "in") {
    return { kind: "ignore", reason: "other_scenario" }
  }
  if (!sessionId) {
    return { kind: "review", reason: "no_session_id" }
  }
  if (!phone) {
    return { kind: "review", reason: "no_phone" }
  }
  if (!occurredAt) {
    return { kind: "review", reason: "no_time" }
  }
  if (!row.finish_time) {
    return {
      kind: "review",
      reason: unfinishedReason(Date.parse(occurredAt), now),
    }
  }
  if (isCallback) {
    return hasTalkTrace(row)
      ? judgeTalk(row, "callback_talk")
      : { kind: "ignore", reason: "callback_no_talk" }
  }
  if (isPvz) {
    return row.direction === "in"
      ? judgePvzInbound(row)
      : { kind: "review", reason: "unexpected_direction" }
  }
  if (row.direction === "in") {
    return { kind: "review", reason: "unknown_scenario" }
  }
  if (row.direction !== "out") {
    return { kind: "review", reason: "unknown_direction" }
  }
  // No PVZ employee is confirmed by example yet: a manual talk never closes.
  return hasTalkTrace(row)
    ? { kind: "review", reason: "manual_unconfirmed" }
    : { kind: "ignore", reason: "outbound_no_talk" }
}

/**
 * Classifies one report row as `miss`, `talk`, `ignore` or `review`. Only a
 * `talk` carries `talkAt`; its `reason` is a queue close reason.
 */
const classifyReportRow = (row, now = new Date()) => {
  const source = row || {}
  const call = {
    phone: normalizePhone(source.contact_phone_number),
    sessionId: reportRowId(source),
    scenarioId: Number(source.scenario_id) || null,
    occurredAt: parseMoscowTime(source.start_time)?.toISOString() ?? null,
  }
  const verdict = judgeRow(source, call, now)
  return {
    ...verdict,
    ...call,
    talkTrace: hasTalkTrace(source),
    ...(verdict.kind === "talk" && { talkAt: call.occurredAt }),
  }
}

// Reviews that may hide a conversation even without a talk trace.
const REPORT_DOUBTFUL_REASONS = new Set([
  "accepted_without_talk",
  "conflicting_flags",
  "stuck_call_in_progress",
])

// True for a classified call that staff must check before a redial. A greeting
// or night hangup (`no_operator_dial`, `employees_unknown`) is not one.
const mayBeTalk = (call) =>
  call.kind === "review" &&
  call.reason !== "call_in_progress" &&
  // Our own dial without an employee talk did not serve the client.
  !(
    call.scenarioId === CALLBACK_SCENARIO_ID &&
    call.reason === "talk_without_employee"
  ) &&
  (call.talkTrace || REPORT_DOUBTFUL_REASONS.has(call.reason))

// Oldest first; rows without a readable time come first.
const classifyReport = (rows, now = new Date()) =>
  rows
    .map((row) => classifyReportRow(row, now))
    .sort(
      (left, right) =>
        (Date.parse(left.occurredAt) || 0) -
        (Date.parse(right.occurredAt) || 0),
    )

/**
 * Finds the report call behind an `unconfirmed` webhook event (`phone` and
 * `occurred_at`). Without a phone nothing is matched: time alone is not proof.
 * Returns `confirmed` with the session id only for a single finished candidate.
 */
const matchUnconfirmedEvent = (event, reportRows, now = new Date()) => {
  const review = (reason) => ({ status: "review", reason, sessionId: "" })
  const phone = normalizePhone(event?.phone)
  if (!phone) {
    return review("no_phone")
  }
  const occurredAt = parseMoscowTime(event.occurred_at)?.getTime()
  if (!occurredAt) {
    return review("no_time")
  }
  const candidates = reportRows.filter((row) => {
    const start = parseMoscowTime(row.start_time)?.getTime()
    const finish = parseMoscowTime(row.finish_time)?.getTime()
    return (
      Number(row.scenario_id) === PVZ_SCENARIO_ID &&
      row.direction === "in" &&
      normalizePhone(row.contact_phone_number) === phone &&
      Boolean(start) &&
      occurredAt >= start - REPORT_MATCH_WINDOW_MS &&
      // A stuck call must not claim every later event of this phone.
      occurredAt <=
        (finish || start + REPORT_STUCK_CALL_MS) + REPORT_MATCH_WINDOW_MS
    )
  })
  if (candidates.length !== 1) {
    return review(
      candidates.length === 0 ? "no_candidate" : "multiple_candidates",
    )
  }
  const sessionId = reportRowId(candidates[0])
  if (!sessionId) {
    return review("no_session_id")
  }
  if (!candidates[0].finish_time) {
    const start = parseMoscowTime(candidates[0].start_time).getTime()
    return review(unfinishedReason(start, now))
  }
  return { status: "confirmed", reason: "session_matched", sessionId }
}

module.exports = {
  CALLBACK_SCENARIO_ID,
  NOVOFON_DATA_API_URL,
  appendReportPage,
  buildReportRequest,
  classifyReport,
  classifyReportRow,
  matchUnconfirmedEvent,
  mayBeTalk,
  reportRowId,
  startReportPaging,
}

// Stripped together with the exports when inlined, where both are in scope.
var { normalizePhone, parseMoscowTime } = require("./callback-queue")
