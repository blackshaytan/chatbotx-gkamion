/**
 * Queue state machine for the inactive Novofon callback copies.
 * Novofon is not called here: tests inject report rows and call results.
 */

const ACTIVE_STATUSES = new Set(["pending", "calling", "verifying"])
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
    return String(left.event_datetime || "").localeCompare(
      String(right.event_datetime || ""),
    )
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
      update: { ...current, ...patch },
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
    },
  }
}

const claimPending = (row) => {
  if (row.status !== "pending") {
    return null
  }
  return { ...row, status: "calling" }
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
      return {
        ...row,
        status: "pending",
        attempts: previousAttempts,
        last_error: describeError(result),
        next_attempt_at: new Date(
          now.getTime() + CONTRACT_RETRY_MS,
        ).toISOString(),
      }
    }
    if (attempts >= MAX_ATTEMPTS) {
      return {
        ...row,
        status: "task_pending",
        attempts,
        last_error: describeError(result),
      }
    }
    return {
      ...row,
      status: "pending",
      attempts,
      last_error: describeError(result),
      next_attempt_at: new Date(now.getTime() + MANAGER_RETRY_MS).toISOString(),
    }
  }
  return {
    ...row,
    status: "verifying",
    attempts,
    call_session_id: result.callSessionId,
    employee_id: result.employeeId || row.employee_id || null,
    last_error: null,
    next_attempt_at: new Date(now.getTime() + VERIFY_DEADLINE_MS).toISOString(),
  }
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

// While `verifying`, next_attempt_at is the deadline for the report to appear.
const awaitReport = (row, now) => {
  const deadline = parseTime(row.next_attempt_at)
  if (!deadline) {
    return {
      ...row,
      status: "verifying",
      next_attempt_at: new Date(
        now.getTime() + VERIFY_DEADLINE_MS,
      ).toISOString(),
    }
  }
  if (now < deadline) {
    return { ...row, status: "verifying" }
  }
  // The call may have happened: never redial automatically, staff checks it.
  return { ...row, status: "task_pending", last_error: "report_missing" }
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

const verifyCall = (row, report, now, nextWindow) => {
  if (!report) {
    return awaitReport(row, now)
  }
  if (reportTalked(report)) {
    const talked = (report.employees || []).find(
      (employee) => employee.is_talked,
    )
    const answered = (report.employees || []).find(
      (employee) => employee.is_answered,
    )
    return {
      ...row,
      status: "done",
      employee_id:
        report.first_talked_employee_id ||
        talked?.employee_id ||
        answered?.employee_id ||
        row.employee_id ||
        null,
    }
  }
  if (report && !report.finish_time) {
    return { ...row, status: "verifying" }
  }
  const attempts = Number(row.attempts || 0)
  if (attempts >= MAX_ATTEMPTS) {
    return { ...row, status: "task_pending", last_error: "max_attempts" }
  }
  // Scenario calls ring the manager first, so an unanswered employee leg
  // means the group missed the call.
  const managerMissed = !reportManagerAnswered(report)
  const delay = managerMissed ? MANAGER_RETRY_MS : CLIENT_RETRY_MS
  const retryAt = new Date(now.getTime() + delay)
  const notBefore =
    nextWindow && retryAt < nextWindow.callFrom ? nextWindow.callFrom : retryAt
  const callUntil = nextWindow?.callUntil
    ? nextWindow.callUntil
    : row.call_until
  return {
    ...row,
    status: "pending",
    last_error: managerMissed ? "manager_no_answer" : "client_no_answer",
    next_attempt_at: notBefore.toISOString(),
    callback_not_before: notBefore.toISOString(),
    call_until: callUntil instanceof Date ? callUntil.toISOString() : callUntil,
  }
}

const inspectCalling = (row, now) => {
  const started = parseTime(row.updatedAt || row.event_datetime)
  if (row.status !== "calling" || row.call_session_id) {
    return { action: "none", row }
  }
  if (started && now.getTime() - started.getTime() > CALLING_STALE_MS) {
    return {
      action: "task",
      row: { ...row, last_error: "calling_without_session" },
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
  acceptChatRequest,
  applyCallResult,
  buildCallbackPayload,
  buildTaskErrorAlert,
  claimPending,
  inspectCalling,
  isExpired,
  matchReport,
  parseTime,
  sortQueue,
  takeContractAlert,
  verifyCall,
}
