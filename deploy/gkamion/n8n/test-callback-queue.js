const assert = require("node:assert/strict")
const {
  acceptChatRequest,
  applyCallResult,
  buildCallbackPayload,
  buildEvent,
  buildTaskErrorAlert,
  changeRequest,
  claimPending,
  closeRequest,
  inspectCalling,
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
} = require("./callback-queue")

const window = {
  openNow: true,
  callFrom: "2026-12-23T14:00:00+03:00",
  callUntil: "2026-12-23T19:00:00+03:00",
}
const now = new Date("2026-12-23T14:00:00+03:00")

assert.equal(
  acceptChatRequest({
    secretOk: false,
    requestId: "r1",
    phone: "+70000000000",
    existingRows: [],
    window,
    now,
  }).httpStatus,
  401,
)

const queued = acceptChatRequest({
  secretOk: true,
  requestId: "r1",
  phone: "+70000000000",
  briefing: "brief",
  importance: "high",
  conversationId: "c1",
  contactId: "k1",
  existingRows: [],
  window,
  now,
})
assert.equal(queued.body.status, "queued")

const again = acceptChatRequest({
  secretOk: true,
  requestId: "r1",
  phone: "+70000000000",
  briefing: "updated",
  importance: "urgent",
  existingRows: [queued.insert],
  window: { ...window, callFrom: "2026-12-24T10:00:00+03:00" },
  now,
})
assert.equal(again.body.status, "alreadyQueued")
assert.equal(again.body.callFrom, queued.insert.callback_not_before)
assert.equal(again.body.callUntil, queued.insert.call_until)
assert.equal(again.update.briefing, "updated")

const refused = acceptChatRequest({
  secretOk: true,
  requestId: "r4",
  phone: "+70000000001",
  existingRows: [],
  window,
  now,
  newRequestAllowed: false,
})
assert.equal(refused.httpStatus, 429)
assert.equal(refused.insert, undefined)

assert.equal(claimPending({ status: "calling" }), null)
assert.equal(claimPending({ status: "pending" }).status, "calling")

const started = applyCallResult(
  { status: "calling", attempts: 0 },
  { callSessionId: 99, employeeId: 1 },
  now,
)
assert.equal(started.status, "verifying")

const talked = verifyCall(
  started,
  { employees: [{ employee_id: 7, is_answered: true, is_talked: true }] },
  now,
)
assert.equal(talked.status, "done")
assert.equal(talked.employee_id, 7)

const stillRinging = verifyCall(
  started,
  {
    finish_time: null,
    last_answered_employee_id: 9,
    employees: [{ employee_id: 7, is_answered: false, is_talked: false }],
  },
  now,
)
assert.equal(stillRinging.status, "verifying")

const managerMiss = verifyCall(
  { ...started, attempts: 1, reason: "client_chat_request" },
  {
    finish_time: "2026-12-23 14:01:00",
    employees: [{ is_answered: false, is_talked: false }],
  },
  now,
  { callFrom: now },
)
assert.equal(managerMiss.status, "pending")
assert.equal(managerMiss.last_error, "manager_no_answer")
assert.equal(
  new Date(managerMiss.next_attempt_at).getTime() - now.getTime(),
  10 * 60 * 1000,
)

const clientMiss = verifyCall(
  { ...started, attempts: 1, reason: "client_chat_request" },
  {
    finish_time: "2026-12-23 14:01:00",
    employees: [{ is_answered: true, is_talked: false }],
  },
  now,
  { callFrom: now },
)
assert.equal(clientMiss.status, "pending")
assert.equal(clientMiss.last_error, "client_no_answer")
assert.equal(
  new Date(clientMiss.next_attempt_at).getTime() - now.getTime(),
  60 * 60 * 1000,
)

// After the scenario switch every reason rings the manager first, so an
// unanswered employee leg is a manager miss regardless of finish_reason.
for (const reason of ["after_hours", "operators_no_answer", "client_chat_request"]) {
  const res = verifyCall(
    { ...started, attempts: 1, reason },
    {
      finish_time: "2026-12-23 14:01:00",
      finish_reason: "operator_busy",
      employees: [{ is_answered: false, is_talked: false }],
    },
    now,
    { callFrom: now },
  )
  assert.equal(res.status, "pending", `status for ${reason}`)
  assert.equal(res.last_error, "manager_no_answer", `last_error for ${reason}`)
  assert.equal(
    new Date(res.next_attempt_at).getTime() - now.getTime(),
    10 * 60 * 1000,
    `delay for ${reason}`,
  )
}

// Manager answered, client did not: 60 minutes delay for old reasons too.
const legacyClientMiss = verifyCall(
  { ...started, attempts: 1, reason: "operators_no_answer" },
  {
    finish_time: "2026-12-23 14:01:00",
    finish_reason: "subscriber_not_responsible",
    employees: [{ is_answered: true, is_talked: false }],
  },
  now,
  { callFrom: now },
)
assert.equal(legacyClientMiss.status, "pending")
assert.equal(legacyClientMiss.last_error, "client_no_answer")
assert.equal(
  new Date(legacyClientMiss.next_attempt_at).getTime() - now.getTime(),
  60 * 60 * 1000,
)

// Missing employees means the group never answered: manager miss, not client miss.
const legacyManagerMissMissingEmployees = verifyCall(
  { ...started, attempts: 1, reason: "after_hours" },
  {
    finish_time: "2026-12-23 14:01:00",
  },
  now,
  { callFrom: now },
)
assert.equal(legacyManagerMissMissingEmployees.status, "pending")
assert.equal(legacyManagerMissMissingEmployees.last_error, "manager_no_answer")
assert.equal(
  new Date(legacyManagerMissMissingEmployees.next_attempt_at).getTime() -
    now.getTime(),
  10 * 60 * 1000,
)

// Max attempts behavior for both chat and legacy
const chatMaxAttempts = verifyCall(
  { ...started, attempts: 3, reason: "client_chat_request" },
  {
    finish_time: "2026-12-23 14:01:00",
    employees: [{ is_answered: false, is_talked: false }],
  },
  now,
  { callFrom: now },
)
assert.equal(chatMaxAttempts.status, "task_pending")
assert.equal(chatMaxAttempts.last_error, "max_attempts")

const legacyMaxAttempts = verifyCall(
  { ...started, attempts: 3, reason: "after_hours" },
  {
    finish_time: "2026-12-23 14:01:00",
    employees: [{ is_answered: false, is_talked: false }],
  },
  now,
  { callFrom: now },
)
assert.equal(legacyMaxAttempts.status, "task_pending")
assert.equal(legacyMaxAttempts.last_error, "max_attempts")

// Legacy talk behavior
const legacyTalked = verifyCall(
  { ...started, reason: "after_hours" },
  {
    finish_time: "2026-12-23 14:01:00",
    employees: [{ employee_id: 8, is_answered: true, is_talked: true }],
  },
  now,
  { callFrom: now },
)
assert.equal(legacyTalked.status, "done")
assert.equal(legacyTalked.employee_id, 8)

const failed = applyCallResult(
  { status: "calling", attempts: 2 },
  { error: "novofon" },
  now,
)
assert.equal(failed.status, "task_pending")

const stale = inspectCalling(
  {
    status: "calling",
    event_datetime: "2026-12-23T13:40:00+03:00",
  },
  now,
)
assert.equal(stale.action, "task")

assert.deepEqual(
  sortQueue([
    { importance: "normal", event_datetime: "1" },
    { importance: "urgent", event_datetime: "2" },
    { importance: "high", event_datetime: "0" },
  ]).map((row) => row.importance),
  ["urgent", "high", "normal"],
)

// Wave B3: Contract error handling (data_type_error + field name)
// Contract error on attempts=2 stays pending, attempts stay 2, last_error is code:field, retry ~30 min, field value not stored
const contractErrorWithField = applyCallResult(
  { status: "calling", attempts: 2 },
  {
    error: "Wrong field type",
    errorCode: "data_type_error",
    errorField: "employee_message",
    errorValue: "sensitive_employee_message_value_+70000000099",
  },
  now,
)
assert.equal(contractErrorWithField.status, "pending")
assert.equal(contractErrorWithField.attempts, 2)
assert.equal(
  contractErrorWithField.last_error,
  "data_type_error:employee_message",
)
assert.equal(
  new Date(contractErrorWithField.next_attempt_at).getTime() - now.getTime(),
  30 * 60 * 1000,
)
assert.equal(contractErrorWithField.errorValue, undefined)
assert.equal(
  JSON.stringify(contractErrorWithField).includes("sensitive_employee_message"),
  false,
)
assert.equal(
  JSON.stringify(contractErrorWithField).includes("+70000000099"),
  false,
)

// Same contract error even when attempts already 3: still pending, attempts unchanged
const contractErrorAtMaxAttempts = applyCallResult(
  { status: "calling", attempts: 3 },
  {
    error: "Wrong field type",
    errorCode: "data_type_error",
    errorField: "employee_message",
  },
  now,
)
assert.equal(contractErrorAtMaxAttempts.status, "pending")
assert.equal(contractErrorAtMaxAttempts.attempts, 3)
assert.equal(
  contractErrorAtMaxAttempts.last_error,
  "data_type_error:employee_message",
)
assert.equal(
  new Date(contractErrorAtMaxAttempts.next_attempt_at).getTime() - now.getTime(),
  30 * 60 * 1000,
)

// Client-specific errors consume attempts:
// e.g. invalid contact phone number
const clientContactError = applyCallResult(
  { status: "calling", attempts: 1 },
  {
    error: "Invalid phone",
    errorCode: "invalid_parameter_value",
    errorField: "contact",
  },
  now,
)
assert.equal(clientContactError.status, "pending")
assert.equal(clientContactError.attempts, 2)
assert.equal(clientContactError.last_error, "invalid_parameter_value:contact")
assert.equal(
  new Date(clientContactError.next_attempt_at).getTime() - now.getTime(),
  10 * 60 * 1000,
)

// Client-specific error reaching max attempts waits for its staff task
const clientContactErrorFailed = applyCallResult(
  { status: "calling", attempts: 2 },
  {
    error: "Invalid phone",
    errorCode: "invalid_parameter_value",
    errorField: "contact",
  },
  now,
)
assert.equal(clientContactErrorFailed.status, "task_pending")
assert.equal(clientContactErrorFailed.attempts, 3)
assert.equal(
  clientContactErrorFailed.last_error,
  "invalid_parameter_value:contact",
)

// Non-contract error (e.g. subscriber blacklist) consumes attempts
const clientBlacklistError = applyCallResult(
  { status: "calling", attempts: 1 },
  {
    error: "Subscriber in blacklist",
    errorCode: "subscriber_blacklist",
  },
  now,
)
assert.equal(clientBlacklistError.status, "pending")
assert.equal(clientBlacklistError.attempts, 2)
assert.equal(clientBlacklistError.last_error, "subscriber_blacklist")

// Wave B3: parseTime with epoch seconds and milliseconds, empty is null
const epochSecNum = parseTime(1766500000)
assert.ok(epochSecNum instanceof Date)
assert.equal(epochSecNum.getTime(), 1766500000 * 1000)

const epochSecStr = parseTime("1766500000")
assert.ok(epochSecStr instanceof Date)
assert.equal(epochSecStr.getTime(), 1766500000 * 1000)

const epochMsNum = parseTime(1766500000123)
assert.ok(epochMsNum instanceof Date)
assert.equal(epochMsNum.getTime(), 1766500000123)

const epochMsStr = parseTime("1766500000123")
assert.ok(epochMsStr instanceof Date)
assert.equal(epochMsStr.getTime(), 1766500000123)

assert.equal(parseTime(""), null)
assert.equal(parseTime(null), null)
assert.equal(parseTime(undefined), null)

const validIso = parseTime("2026-12-23T14:00:00+03:00")
assert.ok(validIso instanceof Date)
assert.equal(
  validIso.toISOString(),
  new Date("2026-12-23T14:00:00+03:00").toISOString(),
)

const existingDate = new Date("2026-12-23T14:00:00+03:00")
assert.equal(parseTime(existingDate), existingDate)
assert.equal(parseTime("not-a-date"), null)

// Wave B3: isExpired / working-day logic can parse epoch event_datetime
let receivedCreated = null
const mockWorkingDays = (created, current) => {
  receivedCreated = created
  return 3 // > TWO_WORKING_DAYS (2)
}

assert.equal(
  isExpired({ event_datetime: "1766500000" }, now, mockWorkingDays),
  true,
)
assert.ok(receivedCreated instanceof Date)
assert.equal(receivedCreated.getTime(), 1766500000 * 1000)

assert.equal(
  isExpired({ event_datetime: "1766500000123" }, now, mockWorkingDays),
  true,
)
assert.equal(receivedCreated.getTime(), 1766500000123)

assert.equal(
  isExpired({ event_datetime: "1766500000" }, now, () => 1),
  false,
)
assert.equal(isExpired({ event_datetime: "" }, now, mockWorkingDays), false)
assert.equal(isExpired({ event_datetime: null }, now, mockWorkingDays), false)

// Wave B3: verifying call sets next_attempt_at ~30 min ahead (report deadline)
const callWithDeadline = applyCallResult(
  { status: "calling", attempts: 0 },
  { callSessionId: 7701, employeeId: 42 },
  now,
)
assert.equal(callWithDeadline.status, "verifying")
assert.equal(callWithDeadline.call_session_id, 7701)
assert.equal(callWithDeadline.employee_id, 42)
assert.equal(
  new Date(callWithDeadline.next_attempt_at).getTime() - now.getTime(),
  30 * 60 * 1000,
)

// Wave B3: missing report before deadline stays verifying
const verifyingBeforeDeadline = {
  status: "verifying",
  attempts: 1,
  call_session_id: 7701,
  next_attempt_at: new Date(now.getTime() + 15 * 60 * 1000).toISOString(),
}
const awaitBeforeDeadline = verifyCall(verifyingBeforeDeadline, null, now)
assert.equal(awaitBeforeDeadline.status, "verifying")

// Missing report when next_attempt_at is not yet populated: stays verifying and sets ~30m deadline
const verifyingNoDeadline = {
  status: "verifying",
  attempts: 1,
  call_session_id: 7701,
}
const awaitNoDeadline = verifyCall(verifyingNoDeadline, null, now)
assert.equal(awaitNoDeadline.status, "verifying")
assert.equal(
  new Date(awaitNoDeadline.next_attempt_at).getTime() - now.getTime(),
  30 * 60 * 1000,
)

// Missing report after deadline becomes task_pending/report_missing
const verifyingAfterDeadline = {
  status: "verifying",
  attempts: 1,
  call_session_id: 7701,
  next_attempt_at: new Date(now.getTime() - 1000).toISOString(),
}
const awaitAfterDeadline = verifyCall(verifyingAfterDeadline, null, now)
assert.equal(awaitAfterDeadline.status, "task_pending")
assert.equal(awaitAfterDeadline.last_error, "report_missing")

// A task_pending row is neither claimed for a call nor treated as active.
assert.equal(claimPending({ status: "task_pending" }), null)
const afterTaskPending = acceptChatRequest({
  secretOk: true,
  requestId: "r9",
  phone: "+70000000009",
  existingRows: [
    { id: 9, phone: "+70000000009", request_id: "r9", status: "task_pending" },
  ],
  window,
  now,
})
assert.equal(afterTaskPending.body.status, "queued")

// createCallback payload: ChatbotX builds title, priority and description itself
const callbackRow = {
  id: 701,
  reason: "after_hours",
  last_error: "max_attempts",
  phone: "+70000000010",
  event_datetime: "2026-12-25T10:00:00+03:00",
  attempts: 3,
  contact_id: "cnt-123",
  conversation_id: "cnv-456",
}
assert.deepEqual(buildCallbackPayload(callbackRow), {
  externalRequestId: "novofon-callback:701",
  phone: "+70000000010",
  reason: "max_attempts",
  requestType: "after_hours",
  requestedAt: "2026-12-25T07:00:00.000Z",
  attempts: 3,
  contactId: "cnt-123",
  conversationId: "cnv-456",
})

const unlinkedPayload = buildCallbackPayload({
  id: 702,
  reason: "client_chat_request",
  last_error: "report_missing",
  phone: "+70000000011",
  event_datetime: "1766500000",
  contact_id: "",
  conversation_id: "",
})
assert.equal(unlinkedPayload.reason, "report_missing")
assert.equal(unlinkedPayload.attempts, 0)
assert.equal(
  unlinkedPayload.requestedAt,
  new Date(1_766_500_000 * 1000).toISOString(),
)
assert.equal(unlinkedPayload.contactId, undefined)
assert.equal(unlinkedPayload.conversationId, undefined)

// Unreadable request time falls back to the row creation time
assert.equal(
  buildCallbackPayload({
    id: 703,
    event_datetime: "not-a-date",
    createdAt: "2026-12-25T08:00:00.000Z",
  }).requestedAt,
  "2026-12-25T08:00:00.000Z",
)

// window_missed and a later max_attempts share one externalRequestId
const missedPayload = buildCallbackPayload({
  ...callbackRow,
  taskReason: "window_missed",
  last_error: "manager_no_answer",
  attempts: 1,
})
assert.equal(missedPayload.reason, "window_missed")
assert.equal(
  missedPayload.externalRequestId,
  buildCallbackPayload(callbackRow).externalRequestId,
)

const taskErrorAlert = buildTaskErrorAlert(2)
assert.ok(taskErrorAlert.includes("заявок: 2"))
assert.equal(/\+?7\d{10}/.test(taskErrorAlert), false)

// Wave B3: takeContractAlert fires once per hour and contains code/field, not a phone
const alertState = {}
const contractAlertResult = {
  errorCode: "data_type_error",
  errorField: "employee_message",
  error: "Wrong field type",
}

const firstAlert = takeContractAlert(alertState, contractAlertResult, now)
assert.ok(firstAlert.length > 0)
assert.ok(firstAlert.includes("data_type_error:employee_message"))
assert.ok(firstAlert.includes("Novofon отклоняет запросы"))
assert.equal(/\+?7\d{10}/.test(firstAlert), false)

const suppressedAlert = takeContractAlert(
  alertState,
  contractAlertResult,
  new Date(now.getTime() + 30 * 60 * 1000),
)
assert.equal(suppressedAlert, "")

const repeatedAlert = takeContractAlert(
  alertState,
  contractAlertResult,
  new Date(now.getTime() + 61 * 60 * 1000),
)
assert.ok(repeatedAlert.length > 0)
assert.ok(repeatedAlert.includes("data_type_error:employee_message"))

const nonContractAlertResult = {
  errorCode: "invalid_parameter_value",
  errorField: "contact",
  error: "invalid contact",
}
assert.equal(takeContractAlert({}, nonContractAlertResult, now), "")

// Wave B3: matchReport prefers session id and ignores older report with same request_id
const duplicateRequestIdReports = [
  {
    id: 1001,
    call_session_id: 1001,
    call_api_external_id: "req-chat-999",
    finish_time: "2026-12-25 10:00:00",
    employees: [{ employee_id: 10, is_answered: false, is_talked: false }],
  },
  {
    id: 2002,
    call_session_id: 2002,
    call_api_external_id: "req-chat-999",
    finish_time: "2026-12-25 11:00:00",
    employees: [{ employee_id: 10, is_answered: true, is_talked: true }],
  },
]

// Matches session id 2002, ignoring the older session 1001 with same request_id
const matchBySession = matchReport(duplicateRequestIdReports, {
  call_session_id: 2002,
  request_id: "req-chat-999",
})
assert.notEqual(matchBySession, null)
assert.equal(matchBySession.call_session_id, 2002)

// Fallback to request_id when call_session_id is absent
const matchByRequestFallback = matchReport(duplicateRequestIdReports, {
  call_session_id: null,
  request_id: "req-chat-999",
})
assert.notEqual(matchByRequestFallback, null)
assert.equal(matchByRequestFallback.call_session_id, 1001)

// Returns null when no report matches
assert.equal(
  matchReport(duplicateRequestIdReports, {
    call_session_id: 9999,
    request_id: "req-other",
  }),
  null,
)

// Legacy rows have no request_id: match the synthetic external_id from Start Call.
const legacySyntheticReports = [
  {
    id: 3003,
    call_session_id: 3003,
    call_api_external_id: "cb-1355",
    finish_time: "2026-12-25 12:00:00",
    employees: [{ employee_id: 10, is_answered: true, is_talked: true }],
  },
]
const matchByLegacyExternalId = matchReport(legacySyntheticReports, {
  id: 1355,
  call_session_id: null,
  request_id: "",
})
assert.notEqual(matchByLegacyExternalId, null)
assert.equal(matchByLegacyExternalId.call_session_id, 3003)

// Wave B3: Item pairing simulation for verifying rows and reports
// Simulates two verifying rows and two reports: asserts each row keeps its own session outcome
const pairingRow1 = {
  id: 601,
  status: "verifying",
  attempts: 1,
  call_session_id: 9101,
  phone: "+70000000031",
  reason: "client_chat_request",
}
const pairingRow2 = {
  id: 602,
  status: "verifying",
  attempts: 1,
  call_session_id: 9102,
  phone: "+70000000032",
  reason: "after_hours",
}

// Stubbed reports array (in reverse order to verify matching by session id, not array index)
const stubbedReportsList = [
  {
    id: 9102,
    call_session_id: 9102,
    finish_time: "2026-12-25 10:02:00",
    finish_reason: "operator_busy",
    employees: [{ employee_id: 4, is_answered: false, is_talked: false }],
  },
  {
    id: 9101,
    call_session_id: 9101,
    finish_time: "2026-12-25 10:01:00",
    employees: [{ employee_id: 2, is_answered: true, is_talked: true }],
  },
]

const simulateApplyVerifyItem = (rowItem, reports) => {
  const matched = matchReport(reports, rowItem)
  return verifyCall(rowItem, matched, now, { callFrom: now })
}

const pairingOutcome1 = simulateApplyVerifyItem(pairingRow1, stubbedReportsList)
const pairingOutcome2 = simulateApplyVerifyItem(pairingRow2, stubbedReportsList)

// Row 1 matched session 9101 (talked) -> done
assert.equal(pairingOutcome1.id, 601)
assert.equal(pairingOutcome1.status, "done")
assert.equal(pairingOutcome1.employee_id, 2)
assert.equal(pairingOutcome1.call_session_id, 9101)

// Row 2 matched session 9102 (no employee answered) -> pending (manager_no_answer retry)
assert.equal(pairingOutcome2.id, 602)
assert.equal(pairingOutcome2.status, "pending")
assert.equal(pairingOutcome2.last_error, "manager_no_answer")
assert.equal(pairingOutcome2.call_session_id, 9102)
assert.equal(pairingOutcome2.attempts, 1)

// Independent outcomes: neither row overwrote or contaminated the other
assert.notEqual(pairingOutcome1.status, pairingOutcome2.status)
assert.equal(pairingOutcome1.call_session_id, pairingRow1.call_session_id)
assert.equal(pairingOutcome2.call_session_id, pairingRow2.call_session_id)

// Wave Task 14: Пропуск -> Разговор -> Новый пропуск
const phoneA = "+70000000050"
const eventMiss1 = buildEvent({
  sessionId: "sess-miss-001",
  phone: phoneA,
  reason: "operators_no_answer",
  occurredAt: "2026-12-25T10:00:00+03:00",
  now,
})
const planMiss1 = registerMiss({
  event: eventMiss1,
  knownEventKeys: [],
  rows: [],
})
assert.equal(planMiss1.action, "insert")
assert.equal(planMiss1.insert.phone, "70000000050")
assert.equal(planMiss1.insert.status, "pending")
assert.equal(planMiss1.insert.miss_count, 1)
assert.equal(planMiss1.insert.version, 1)

// Second miss before talk: merges into active row, increments miss_count
const activeRowA = { id: 801, ...planMiss1.insert }
const eventMiss2 = buildEvent({
  sessionId: "sess-miss-002",
  phone: phoneA,
  reason: "operators_no_answer",
  occurredAt: "2026-12-25T10:15:00+03:00",
  now,
})
const planMiss2 = registerMiss({
  event: eventMiss2,
  knownEventKeys: [eventMiss1.event_key],
  rows: [activeRowA],
})
assert.equal(planMiss2.action, "update")
assert.equal(planMiss2.update.miss_count, 2)
assert.equal(planMiss2.update.first_miss_at, eventMiss1.occurred_at)
assert.equal(planMiss2.update.last_miss_at, eventMiss2.occurred_at)
assert.equal(planMiss2.update.version, 2)

// Talk occurs and closes the request
const updatedRowA = { ...activeRowA, ...planMiss2.update }
const closedRowA = closeRequest({
  row: updatedRowA,
  expectedVersion: rowVersion(updatedRowA),
  closedAt: "2026-12-25T11:00:00+03:00",
  sessionId: "sess-talk-001",
  reason: "inbound_talk",
})
assert.notEqual(closedRowA, null)
assert.equal(closedRowA.status, "done")
assert.equal(closedRowA.closed_reason, "inbound_talk")
assert.equal(closedRowA.closed_session_id, "sess-talk-001")

// Late report of a miss that happened BEFORE the conversation (e.g. 10:30 < 11:00)
const eventLateMiss = buildEvent({
  sessionId: "sess-miss-late",
  phone: phoneA,
  reason: "after_hours",
  occurredAt: "2026-12-25T10:30:00+03:00",
  now,
})
const planLateMiss = registerMiss({
  event: eventLateMiss,
  knownEventKeys: [eventMiss1.event_key, eventMiss2.event_key],
  rows: [closedRowA],
  talk: {
    at: "2026-12-25T11:00:00+03:00",
    sessionId: "sess-talk-001",
    reason: "inbound_talk",
  },
})
assert.equal(planLateMiss.action, "served")
assert.equal(planLateMiss.insert, undefined)

// NEW miss arrives AFTER the conversation (12:00 > 11:00) -> opens a fresh request
const eventNewMiss = buildEvent({
  sessionId: "sess-miss-003",
  phone: phoneA,
  reason: "operators_no_answer",
  occurredAt: "2026-12-25T12:00:00+03:00",
  now,
})
const planNewMiss = registerMiss({
  event: eventNewMiss,
  knownEventKeys: [eventMiss1.event_key, eventMiss2.event_key],
  rows: [closedRowA],
})
assert.equal(planNewMiss.action, "insert")
assert.equal(planNewMiss.insert.phone, "70000000050")
assert.equal(planNewMiss.insert.status, "pending")
assert.equal(planNewMiss.insert.miss_count, 1)
assert.equal(planNewMiss.insert.version, 1)
assert.equal(planNewMiss.insert.inbound_session_id, "sess-miss-003")

// Wave Task 14: Одновременные события и повтор после закрытия
// Duplicate event key
const planDupEventKey = registerMiss({
  event: eventMiss1,
  knownEventKeys: [eventMiss1.event_key],
  rows: [activeRowA],
})
assert.equal(planDupEventKey.action, "duplicate")

// Duplicate session_id present in active rows
const planDupSession = registerMiss({
  event: { ...eventMiss1, event_key: "provisional:other" },
  knownEventKeys: [],
  rows: [activeRowA],
})
assert.equal(planDupSession.action, "duplicate")

// Repeat event after row is closed: must never reopen or duplicate
const planRepeatAfterClose = registerMiss({
  event: eventMiss1,
  knownEventKeys: [eventMiss1.event_key],
  rows: [closedRowA],
})
assert.equal(planRepeatAfterClose.action, "duplicate")

// Wave Task 14: Регрессия ночного и чатового пути
// Night intake creates unconfirmed miss with next working window
const nightEvent = buildEvent({
  sessionId: "sess-night-001",
  phone: "+70000000060",
  reason: "after_hours",
  occurredAt: "2026-12-25T22:00:00+03:00",
  now,
})
const nightQueueResult = registerMiss({
  event: nightEvent,
  knownEventKeys: [],
  rows: [],
  callbackNotBefore: "2026-12-26T10:00:00+03:00",
})
assert.equal(nightQueueResult.action, "insert")
assert.equal(nightQueueResult.insert.reason, "after_hours")
assert.equal(
  nightQueueResult.insert.callback_not_before,
  "2026-12-26T10:00:00+03:00",
)

// Chat intake creates chat event with request_id
const chatEvent = buildEvent({
  requestId: "req-chat-night-01",
  phone: "+70000000061",
  reason: "client_chat_request",
  occurredAt: "2026-12-25T22:30:00+03:00",
  now,
})
assert.equal(chatEvent.event_key, "chat:req-chat-night-01")
assert.equal(chatEvent.status, "confirmed")

// Chat payload preserves contactId and conversationId
const chatPayload = buildCallbackPayload({
  id: 888,
  phone: "+70000000061",
  reason: "client_chat_request",
  event_datetime: "2026-12-25T22:30:00+03:00",
  contact_id: "contact-xyz",
  conversation_id: "conv-abc",
  last_error: "max_attempts",
  attempts: 3,
})
assert.equal(chatPayload.contactId, "contact-xyz")
assert.equal(chatPayload.conversationId, "conv-abc")
assert.equal(chatPayload.requestType, "client_chat_request")

// Legacy payload leaves contactId and conversationId undefined
const legacyPayload = buildCallbackPayload({
  id: 889,
  phone: "+70000000062",
  reason: "after_hours",
  event_datetime: "2026-12-25T22:30:00+03:00",
  last_error: "max_attempts",
  attempts: 3,
})
assert.equal(legacyPayload.contactId, undefined)
assert.equal(legacyPayload.conversationId, undefined)
assert.equal(legacyPayload.requestType, "after_hours")

console.log("callback-queue tests passed")
