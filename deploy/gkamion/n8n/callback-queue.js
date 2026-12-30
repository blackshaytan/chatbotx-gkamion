/**
 * Queue state machine for the inactive Novofon callback copies.
 * Novofon is not called here: tests inject report rows and call results.
 */

const ACTIVE_STATUSES = new Set(["pending", "calling", "verifying"])
// A miss without a stable session id: stored and merged, never dialed until a
// report confirms the session.
const UNCONFIRMED_STATUS = "unconfirmed"
// A possible conversation that staff must check: never dialed, no task.
const REVIEW_STATUS = "review"
// `task_pending` and `review` are outside on purpose: they must not block a new
// request.
const OPEN_STATUSES = new Set([...ACTIVE_STATUSES, UNCONFIRMED_STATUS])
const CLOSABLE_STATUSES = new Set([
  ...OPEN_STATUSES,
  "task_pending",
  REVIEW_STATUS,
])
const TALK_CLOSE_REASONS = new Set([
  "inbound_talk",
  "callback_talk",
  "manual_talk",
])
const CHAT_REASON = "client_chat_request"
// Novofon report times carry no offset and are Moscow time.
const REPORT_TIME_RE = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2}(?:\.\d+)?)$/
const MAX_ATTEMPTS = 3
const CALLING_STALE_MS = 15 * 60 * 1000
const MANAGER_RETRY_MS = 10 * 60 * 1000
const CLIENT_RETRY_MS = 60 * 60 * 1000
const CONTRACT_RETRY_MS = 30 * 60 * 1000
const CONTRACT_ALERT_INTERVAL_MS = 60 * 60 * 1000
const VERIFY_DEADLINE_MS = 30 * 60 * 1000
const TWO_WORKING_DAYS = 2
const EPOCH_RE = /^\d{9,13}$/
const EPOCH_MS_FLOOR = 1e11
// Novofon mnemonics meaning our request or account is wrong, so another attempt
// cannot succeed until someone fixes it. Errors caused by one client's data
// (blacklist, own number, TTS text) are deliberately absent.
const CONTRACT_ERROR_CODES = new Set([
  "data_type_error",
  "invalid_parameter_value",
  "invalid_parameters_combination",
  "required_parameter_missed",
  "unexpected_parameters",
  "invalid_request",
  "parse_error",
  "method_not_found",
  "media_file_not_found",
  "scenario_not_found",
  "employee_not_found",
  "no_active_phone_number",
  "virtual_phone_number_not_found",
  "access_token_expired",
  "access_token_blocked",
  "access_token_invalid",
  "auth_error",
  "ip_not_whitelisted",
  "forbidden",
  "component_disabled",
  "account_inactive",
])

const parseTime = (value) => {
  if (value === null || value === undefined || value === "") {
    return null
  }
  let input = value
  if (EPOCH_RE.test(String(value))) {
    const epoch = Number(value)
    input = epoch < EPOCH_MS_FLOOR ? epoch * 1000 : epoch
  }
  const date = input instanceof Date ? input : new Date(input)
  return Number.isNaN(date.getTime()) ? null : date
}

// `parseTime` that reads a string without an offset as Moscow, not server time.
const parseMoscowTime = (value) =>
  parseTime(
    typeof value === "string"
      ? value.replace(REPORT_TIME_RE, "$1T$2+03:00")
      : value,
  )

const toUtcIso = (value) => parseMoscowTime(value)?.toISOString() ?? null

// Unreadable or missing times sort first.
const timeValue = (value) => parseMoscowTime(value)?.getTime() ?? 0

// `pick` is Math.min or Math.max; unreadable values are ignored.
const pickTime = (pick, values) => {
  const times = values
    .map(parseMoscowTime)
    .filter(Boolean)
    .map((date) => date.getTime())
  return times.length > 0 ? new Date(pick(...times)).toISOString() : null
}

const normalizePhone = (value) => {
  const digits = String(value ?? "").replace(/\D/g, "")
  return digits.length === 11 && digits.startsWith("8")
    ? `7${digits.slice(1)}`
    : digits
}

const rowVersion = (row) => Number(row?.version || 0)

// Every change of a request goes through here so that it bumps the version.
const changeRequest = (row, patch) => {
  const next = { ...row, ...patch }
  const changed = Object.keys(patch).some((key) => row[key] !== next[key])
  return changed ? { ...next, version: rowVersion(row) + 1 } : next
}

// Guard for closing a request or creating its task from an earlier read.
const isCurrentVersion = (row, expectedVersion) =>
  Boolean(row) &&
  expectedVersion !== undefined &&
  expectedVersion !== null &&
  expectedVersion !== "" &&
  rowVersion(row) === Number(expectedVersion)

// Latest moment the client asked for us: a talk before it does not serve them.
const lastAppealAt = (row) =>
  pickTime(Math.max, [row.event_datetime, row.last_miss_at, row.briefing_at])

// Returns the closed row, or null when the talk may not close this version.
const closeRequest = ({
  row,
  expectedVersion,
  closedAt,
  sessionId,
  reason,
}) => {
  const talkAt = parseMoscowTime(closedAt)
  if (
    !(
      talkAt &&
      TALK_CLOSE_REASONS.has(reason) &&
      isCurrentVersion(row, expectedVersion) &&
      CLOSABLE_STATUSES.has(String(row.status))
    )
  ) {
    return null
  }
  if (talkAt.getTime() < timeValue(lastAppealAt(row))) {
    return null
  }
  return changeRequest(row, {
    status: "done",
    closed_at: talkAt.toISOString(),
    closed_session_id: String(sessionId ?? ""),
    closed_reason: reason,
  })
}

// Identity of an incoming appeal, separate from the dial attempt's
// call_session_id. A provisional key holds the phone: never log it.
const buildEvent = ({
  sessionId,
  requestId,
  phone,
  reason,
  occurredAt,
  now,
}) => {
  const session = String(sessionId ?? "").trim()
  const request = String(requestId ?? "").trim()
  const eventPhone = normalizePhone(phone)
  const at = toUtcIso(occurredAt) || now.toISOString()
  const stableKey =
    reason === CHAT_REASON
      ? request && `chat:${request}`
      : session && `novofon:${session}`
  return {
    event_key: stableKey || `provisional:${eventPhone}:${Date.parse(at)}`,
    status: stableKey ? "confirmed" : UNCONFIRMED_STATUS,
    session_id: session,
    request_id: request,
    phone: eventPhone,
    reason,
    occurred_at: at,
  }
}

// A chat request has no miss until one is merged into it. Rows written before
// the miss columns existed count as one miss at event_datetime.
const missStats = (row) => {
  if (row.reason === CHAT_REASON && !row.first_miss_at) {
    return { first: null, last: null, count: 0 }
  }
  return {
    first: row.first_miss_at || row.event_datetime,
    last: row.last_miss_at || row.event_datetime,
    count: Number(row.miss_count || 1),
  }
}

const mergeMiss = (row, event) => {
  const stats = missStats(row)
  // Confirming a provisional row does not add a miss: it is the same call.
  const confirms = row.status === UNCONFIRMED_STATUS
  const lastMissAt = pickTime(Math.max, [stats.last, event.occurred_at])
  return changeRequest(row, {
    status: confirms ? "pending" : row.status,
    first_miss_at: pickTime(Math.min, [stats.first, event.occurred_at]),
    last_miss_at: lastMissAt,
    miss_count: confirms ? stats.count : stats.count + 1,
    inbound_session_id:
      lastMissAt === event.occurred_at
        ? event.session_id
        : row.inbound_session_id || event.session_id,
  })
}

const buildMissRow = (event, callbackNotBefore) => ({
  phone: event.phone,
  reason: event.reason,
  event_datetime: event.occurred_at,
  callback_not_before: callbackNotBefore,
  status:
    event.status === UNCONFIRMED_STATUS ? UNCONFIRMED_STATUS : "pending",
  attempts: 0,
  version: 1,
  first_miss_at: event.occurred_at,
  last_miss_at: event.occurred_at,
  miss_count: 1,
  inbound_session_id: event.session_id,
})

/**
 * Decides what one missed call (from `buildEvent`) does to the queue. `talk` is
 * the latest confirmed conversation with this phone: `{ at, sessionId, reason }`.
 * The caller stores the event unless `duplicate` or `rejected`, then applies
 * `close` before `insert`/`update`. `update` is guarded by the version it read.
 */
const registerMiss = ({
  event,
  knownEventKeys = [],
  rows = [],
  talk = null,
  callbackNotBefore = "",
}) => {
  const isRepeat =
    new Set(knownEventKeys).has(event.event_key) ||
    (event.session_id !== "" &&
      rows.some(
        (row) => String(row.inbound_session_id || "") === event.session_id,
      ))
  if (isRepeat) {
    return { action: "duplicate" }
  }
  if (!event.phone) {
    return { action: "rejected" }
  }
  const samePhone = rows.filter(
    (row) => normalizePhone(row.phone) === event.phone,
  )
  const open =
    samePhone.find((row) => ACTIVE_STATUSES.has(String(row.status))) ||
    samePhone.find((row) => row.status === UNCONFIRMED_STATUS)
  const close =
    open && talk
      ? closeRequest({
          row: open,
          expectedVersion: rowVersion(open),
          closedAt: talk.at,
          sessionId: talk.sessionId,
          reason: talk.reason,
        })
      : null
  const servedUntil = pickTime(Math.max, [
    talk?.at,
    ...samePhone
      .filter((row) => TALK_CLOSE_REASONS.has(row.closed_reason))
      .map((row) => row.closed_at),
  ])
  // A late report about a miss that a conversation already served.
  if (servedUntil && timeValue(event.occurred_at) <= timeValue(servedUntil)) {
    return { action: "served", close }
  }
  if (!open || close) {
    return {
      action: "insert",
      close,
      insert: buildMissRow(event, callbackNotBefore),
    }
  }
  // An unconfirmed event may repeat a counted session: leave the counters.
  if (event.status === UNCONFIRMED_STATUS) {
    return { action: "deferred" }
  }
  return { action: "update", update: mergeMiss(open, event) }
}

const importanceRank = (value) => {
  if (value === "urgent") {
    return 0
  }
  if (value === "high") {
    return 1
  }
  return 2
}

const sortQueue = (rows) =>
  [...rows].sort((left, right) => {
    const rank =
      importanceRank(left.importance) - importanceRank(right.importance)
    if (rank !== 0) {
      return rank
    }
    return timeValue(left.event_datetime) - timeValue(right.event_datetime)
  })

const findActiveByRequestId = (rows, requestId) =>
  rows.find(
    (row) =>
      row.request_id === requestId && ACTIVE_STATUSES.has(String(row.status)),
  )

const findActiveByPhone = (rows, phone) =>
  rows.find(
    (row) => row.phone === phone && ACTIVE_STATUSES.has(String(row.status)),
  )

const acceptChatRequest = ({
  secretOk,
  requestId,
  phone,
  briefing,
  importance,
  conversationId,
  contactId,
  existingRows,
  window,
  now,
  newRequestAllowed = true,
}) => {
  if (!secretOk) {
    return { httpStatus: 401, body: { ok: false, error: "unauthorized" } }
  }
  if (!window) {
    return { httpStatus: 503, body: { ok: false, error: "unavailable" } }
  }
  const byRequest = findActiveByRequestId(existingRows, requestId)
  const byPhone = findActiveByPhone(existingRows, phone)
  const current = byRequest || byPhone
  if (current) {
    const patch =
      current.status === "pending"
        ? {
            briefing,
            importance,
            conversation_id: conversationId,
            contact_id: contactId,
            ...(briefing !== current.briefing && {
              briefing_at: now.toISOString(),
            }),
          }
        : {}
    return {
      httpStatus: 200,
      body: {
        status: "alreadyQueued",
        openNow: window.openNow,
        callFrom:
          current.callback_not_before || current.call_from || window.callFrom,
        callUntil: current.call_until || window.callUntil,
      },
      update: changeRequest(current, patch),
    }
  }
  if (!newRequestAllowed) {
    return { httpStatus: 429, body: { ok: false, error: "unavailable" } }
  }
  return {
    httpStatus: 200,
    body: {
      status: "queued",
      openNow: window.openNow,
      callFrom: window.callFrom,
      callUntil: window.callUntil,
    },
    insert: {
      request_id: requestId,
      phone,
      reason: "client_chat_request",
      briefing,
      importance,
      conversation_id: conversationId,
      contact_id: contactId,
      status: "pending",
      attempts: 0,
      callback_not_before: window.callFrom,
      call_until: window.callUntil,
      event_datetime: now.toISOString(),
      briefing_at: now.toISOString(),
      version: 1,
    },
  }
}

const claimPending = (row) => {
  if (row.status !== "pending") {
    return null
  }
  return changeRequest(row, { status: "calling" })
}

const toErrorToken = (value) =>
  String(value || "")
    .replace(/[^A-Za-z0-9_.-]/g, "")
    .slice(0, 64)

// Code and field name only: Novofon error values may carry client data.
const describeError = ({ error, errorCode, errorField }) => {
  const code = toErrorToken(errorCode)
  if (!code) {
    return error || "novofon_error"
  }
  const field = toErrorToken(errorField)
  return field ? `${code}:${field}` : code
}

// A rejected `contact` is that client's bad number, except a wrong JSON type.
const isContractError = ({ errorCode, errorField }) =>
  CONTRACT_ERROR_CODES.has(errorCode) &&
  (errorField !== "contact" || errorCode === "data_type_error")

// Returns the alert text at most once per hour, otherwise an empty string.
const takeContractAlert = (state, result, now) => {
  if (!isContractError(result)) {
    return ""
  }
  const lastAlertAt = Number(state.lastContractAlertAt || 0)
  if (now.getTime() - lastAlertAt < CONTRACT_ALERT_INTERVAL_MS) {
    return ""
  }
  state.lastContractAlertAt = now.getTime()
  return `Очередь обратных звонков: Novofon отклоняет запросы, ошибка ${describeError(result)}. Заявки остаются в очереди.`
}

const applyCallResult = (row, result, now) => {
  const previousAttempts = Number(row.attempts || 0)
  const attempts = previousAttempts + 1
  if (result.error || !result.callSessionId) {
    if (isContractError(result)) {
      return changeRequest(row, {
        status: "pending",
        attempts: previousAttempts,
        last_error: describeError(result),
        next_attempt_at: new Date(
          now.getTime() + CONTRACT_RETRY_MS,
        ).toISOString(),
      })
    }
    if (attempts >= MAX_ATTEMPTS) {
      return changeRequest(row, {
        status: "task_pending",
        attempts,
        last_error: describeError(result),
      })
    }
    return changeRequest(row, {
      status: "pending",
      attempts,
      last_error: describeError(result),
      next_attempt_at: new Date(now.getTime() + MANAGER_RETRY_MS).toISOString(),
    })
  }
  return changeRequest(row, {
    status: "verifying",
    attempts,
    call_session_id: result.callSessionId,
    employee_id: result.employeeId || row.employee_id || null,
    last_error: null,
    next_attempt_at: new Date(now.getTime() + VERIFY_DEADLINE_MS).toISOString(),
  })
}

const reportTalked = (report) =>
  Boolean(
    report &&
      (report.is_talked ||
        (Array.isArray(report.employees) &&
          report.employees.some((employee) => employee.is_talked))),
  )

const reportManagerAnswered = (report) =>
  Boolean(
    report &&
      Array.isArray(report.employees) &&
      report.employees.some((employee) => employee.is_answered),
  )

// While `verifying`, next_attempt_at is the deadline for the report to appear
// and to get its `finish_time`.
const awaitReport = (row, now, failure = "report_missing") => {
  const deadline = parseTime(row.next_attempt_at)
  if (!deadline) {
    return changeRequest(row, {
      status: "verifying",
      next_attempt_at: new Date(
        now.getTime() + VERIFY_DEADLINE_MS,
      ).toISOString(),
    })
  }
  if (now < deadline) {
    return changeRequest(row, { status: "verifying" })
  }
  // The call may have happened: never redial automatically, staff checks it.
  return changeRequest(row, {
    status: "task_pending",
    last_error: failure,
  })
}

// Retries reuse request_id, so it is only a fallback for rows without a session id.
// Legacy webhook rows have no request_id: Start Call sends `cb-<id>` as external_id.
const reportExternalId = (row) => {
  const requestId = String(row?.request_id || "")
  if (requestId) {
    return requestId
  }
  if (row?.id === undefined || row?.id === null || String(row.id) === "") {
    return ""
  }
  return `cb-${row.id}`
}

const matchReport = (reports, row) => {
  const data = reports?.data || reports
  const list = Array.isArray(data) ? data : []
  const sessionId = String(row?.call_session_id || "")
  const externalId = reportExternalId(row)
  return (
    list.find((item) =>
      sessionId
        ? String(item.call_session_id || item.id || "") === sessionId
        : externalId !== "" && String(item.call_api_external_id || "") === externalId,
    ) || null
  )
}

// A retry never starts before the next working window opens.
const scheduleRetry = (row, now, delay, nextWindow, patch) => {
  const retryAt = new Date(now.getTime() + delay)
  const notBefore =
    nextWindow && retryAt < nextWindow.callFrom ? nextWindow.callFrom : retryAt
  const callUntil = nextWindow?.callUntil
    ? nextWindow.callUntil
    : row.call_until
  return changeRequest(row, {
    ...patch,
    status: "pending",
    next_attempt_at: notBefore.toISOString(),
    callback_not_before: notBefore.toISOString(),
    call_until:
      callUntil instanceof Date ? callUntil.toISOString() : callUntil,
  })
}

// Null when the client appealed again after this talk.
const closeByCallback = (row, report, now) => {
  const closed = closeRequest({
    row,
    expectedVersion: rowVersion(row),
    // The talk start: an earlier time never hides a later miss.
    closedAt:
      toUtcIso(report.start_time) ||
      toUtcIso(report.finish_time) ||
      lastAppealAt(row) ||
      now.toISOString(),
    sessionId:
      report.call_session_id || report.id || row.call_session_id || "",
    reason: "callback_talk",
  })
  if (!closed) {
    return null
  }
  const talked = (report.employees || []).find(
    (employee) => employee.is_talked,
  )
  const answered = (report.employees || []).find(
    (employee) => employee.is_answered,
  )
  return {
    ...closed,
    employee_id:
      report.first_talked_employee_id ||
      talked?.employee_id ||
      answered?.employee_id ||
      row.employee_id ||
      null,
  }
}

const verifyCall = (row, report, now, nextWindow) => {
  if (!report) {
    return awaitReport(row, now)
  }
  const talked = reportTalked(report)
  const closed = talked ? closeByCallback(row, report, now) : null
  if (closed) {
    return closed
  }
  if (!report.finish_time) {
    return awaitReport(row, now, "report_unfinished")
  }
  // The talk served the earlier appeal only: the new one gets its own attempts.
  if (talked) {
    return scheduleRetry(row, now, MANAGER_RETRY_MS, nextWindow, {
      attempts: 0,
      last_error: "new_appeal",
    })
  }
  const attempts = Number(row.attempts || 0)
  if (attempts >= MAX_ATTEMPTS) {
    return changeRequest(row, {
      status: "task_pending",
      last_error: "max_attempts",
    })
  }
  // Scenario calls ring the manager first, so an unanswered employee leg
  // means the group missed the call.
  const managerMissed = !reportManagerAnswered(report)
  const delay = managerMissed ? MANAGER_RETRY_MS : CLIENT_RETRY_MS
  return scheduleRetry(row, now, delay, nextWindow, {
    last_error: managerMissed ? "manager_no_answer" : "client_no_answer",
  })
}

const inspectCalling = (row, now) => {
  const started = parseTime(row.updatedAt || row.event_datetime)
  if (row.status !== "calling" || row.call_session_id) {
    return { action: "none", row }
  }
  if (started && now.getTime() - started.getTime() > CALLING_STALE_MS) {
    return {
      action: "task",
      row: changeRequest(row, { last_error: "calling_without_session" }),
    }
  }
  return { action: "wait", row }
}

const isExpired = (row, now, workingDaysBetween) => {
  const created = parseTime(row.event_datetime)
  if (!created) {
    return false
  }
  return workingDaysBetween(created, now) > TWO_WORKING_DAYS
}

// Body of `tasks.createCallback`. Carries the client phone: send it to ChatbotX
// only, never to alerts or logs. The key depends on the row id alone, so every
// report about one request updates the same task.
const buildCallbackPayload = (row) => {
  const requestedAt =
    parseTime(row.event_datetime) || parseTime(row.createdAt) || new Date()
  return {
    externalRequestId: `novofon-callback:${row.id}`,
    phone: String(row.phone || ""),
    reason: row.taskReason || row.last_error || "unknown",
    requestType: row.reason,
    requestedAt: requestedAt.toISOString(),
    attempts: Number(row.attempts || 0),
    contactId: row.contact_id || undefined,
    conversationId: row.conversation_id || undefined,
  }
}

// Takes a count only: failed items and API errors may carry the client phone.
const buildTaskErrorAlert = (count) =>
  `Очередь обратных звонков: ChatbotX не создал задачи менеджеру (заявок: ${count}). Повторим при следующем запуске.`

module.exports = {
  ACTIVE_STATUSES,
  REVIEW_STATUS,
  UNCONFIRMED_STATUS,
  VERIFY_DEADLINE_MS,
  acceptChatRequest,
  applyCallResult,
  buildCallbackPayload,
  buildEvent,
  buildTaskErrorAlert,
  CHAT_REASON,
  changeRequest,
  claimPending,
  closeRequest,
  inspectCalling,
  isCurrentVersion,
  isExpired,
  lastAppealAt,
  matchReport,
  normalizePhone,
  parseMoscowTime,
  parseTime,
  registerMiss,
  rowVersion,
  sortQueue,
  takeContractAlert,
  verifyCall,
}
