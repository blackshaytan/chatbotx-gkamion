/**
 * Queue state machine for the inactive Novofon callback copies.
 * Novofon is not called here: tests inject report rows and call results.
 */

const ACTIVE_STATUSES = new Set(["pending", "calling", "verifying"])
const MAX_ATTEMPTS = 3
const CALLING_STALE_MS = 15 * 60 * 1000
const MANAGER_RETRY_MS = 10 * 60 * 1000
const CLIENT_RETRY_MS = 60 * 60 * 1000
const TWO_WORKING_DAYS = 2
const MANAGER_MISS_FINISH_REASONS = new Set([
  "operator_busy",
  "operator_channels_busy",
  "employee_status_do_not_disturb",
  "no_success_operator_call",
])

const parseTime = (value) => {
  const date = value instanceof Date ? value : new Date(value)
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

const applyCallResult = (row, result, now) => {
  const attempts = Number(row.attempts || 0) + 1
  if (result.error || !result.callSessionId) {
    if (attempts >= MAX_ATTEMPTS) {
      return {
        ...row,
        status: "failed",
        attempts,
        last_error: result.error || "novofon_error",
      }
    }
    return {
      ...row,
      status: "pending",
      attempts,
      last_error: result.error || "novofon_error",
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

const verifyCall = (row, report, now, nextWindow) => {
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
    return { ...row, status: "failed", last_error: "max_attempts" }
  }
  // Legacy reasons dial the client first, so an unanswered employee leg
  // does not tell who missed the call: only finish_reason does.
  const managerMissed =
    row.reason === "client_chat_request"
      ? !reportManagerAnswered(report)
      : MANAGER_MISS_FINISH_REASONS.has(report?.finish_reason)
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

module.exports = {
  ACTIVE_STATUSES,
  acceptChatRequest,
  applyCallResult,
  claimPending,
  inspectCalling,
  isExpired,
  sortQueue,
  verifyCall,
}
