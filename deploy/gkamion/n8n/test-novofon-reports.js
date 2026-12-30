const assert = require("node:assert/strict")
const {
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
} = require("./novofon-reports")

const now = new Date("2026-12-25T14:00:00+03:00")

// 1. Three kinds of conversations
// 1a. Inbound PVZ call with employee talk
const inboundPvzTalkRow = {
  id: "session-in-001",
  direction: "in",
  scenario_id: 115380,
  contact_phone_number: "+70000000101",
  start_time: "2026-12-25 12:00:00",
  finish_time: "2026-12-25 12:03:00",
  is_lost: false,
  talk_duration: 180,
  first_talked_employee_id: 12,
  employees: [{ employee_id: 12, is_answered: true, is_talked: true }],
}
const classifiedInbound = classifyReportRow(inboundPvzTalkRow, now)
assert.equal(classifiedInbound.kind, "talk")
assert.equal(classifiedInbound.reason, "inbound_talk")
assert.equal(classifiedInbound.phone, "70000000101")
assert.equal(classifiedInbound.sessionId, "session-in-001")
assert.equal(classifiedInbound.talkAt, "2026-12-25T09:00:00.000Z")

// 1b. Autodial callback (scenario 118756) with employee talk
const callbackTalkRow = {
  id: "session-cb-001",
  direction: "out",
  scenario_id: 118756,
  contact_phone_number: "+70000000102",
  start_time: "2026-12-25 12:10:00",
  finish_time: "2026-12-25 12:12:00",
  is_lost: false,
  talk_duration: 120,
  employees: [{ employee_id: 14, is_answered: true, is_talked: true }],
}
const classifiedCallback = classifyReportRow(callbackTalkRow, now)
assert.equal(classifiedCallback.kind, "talk")
assert.equal(classifiedCallback.reason, "callback_talk")
assert.equal(classifiedCallback.talkAt, "2026-12-25T09:10:00.000Z")

// 1c. Manual outbound call by PVZ employee (not callback scenario)
const manualOutboundRow = {
  id: "session-out-001",
  direction: "out",
  scenario_id: null,
  contact_phone_number: "+70000000103",
  start_time: "2026-12-25 12:20:00",
  finish_time: "2026-12-25 12:25:00",
  talk_duration: 300,
  employees: [{ employee_id: 15, is_answered: true, is_talked: true }],
}
const classifiedManual = classifyReportRow(manualOutboundRow, now)
assert.equal(classifiedManual.kind, "review")
assert.equal(classifiedManual.reason, "manual_unconfirmed")
assert.equal(classifiedManual.talkTrace, true)
assert.equal(mayBeTalk(classifiedManual), true)

// 2. Negative examples
// 2a. Bot / IVR answer without an employee talk
const botTalkRow = {
  id: "session-bot-001",
  direction: "in",
  scenario_id: 115380,
  contact_phone_number: "+70000000104",
  start_time: "2026-12-25 12:30:00",
  finish_time: "2026-12-25 12:31:00",
  is_lost: false,
  talk_duration: 30,
  first_talked_employee_id: null,
  employees: [{ employee_id: 16, is_answered: true, is_talked: false }],
}
const classifiedBot = classifyReportRow(botTalkRow, now)
assert.equal(classifiedBot.kind, "review")
assert.equal(classifiedBot.reason, "talk_without_employee")
// An inbound PVZ call with a talk trace still needs a staff check.
assert.equal(mayBeTalk(classifiedBot), true)

const callbackBotRow = {
  ...botTalkRow,
  id: "session-bot-callback",
  direction: "out",
  scenario_id: CALLBACK_SCENARIO_ID,
}
const classifiedCallbackBot = classifyReportRow(callbackBotRow, now)
assert.equal(classifiedCallbackBot.reason, "talk_without_employee")
assert.equal(mayBeTalk(classifiedCallbackBot), false)

// 2b. Answer without talk (accepted_without_talk)
const acceptedNoTalkRow = {
  id: "session-accept-001",
  direction: "in",
  scenario_id: 115380,
  contact_phone_number: "+70000000105",
  start_time: "2026-12-25 12:40:00",
  finish_time: "2026-12-25 12:40:30",
  is_lost: false,
  talk_duration: 0,
  employees: [{ employee_id: 17, is_answered: true, is_talked: false }],
}
const classifiedAcceptedNoTalk = classifyReportRow(acceptedNoTalkRow, now)
assert.equal(classifiedAcceptedNoTalk.kind, "review")
assert.equal(classifiedAcceptedNoTalk.reason, "accepted_without_talk")
assert.equal(mayBeTalk(classifiedAcceptedNoTalk), true)

// 2c. Hangup without operators (greeting or menu drop, employees list empty)
const noOperatorDialRow = {
  id: "session-menu-001",
  direction: "in",
  scenario_id: 115380,
  contact_phone_number: "+70000000106",
  start_time: "2026-12-25 12:50:00",
  finish_time: "2026-12-25 12:50:15",
  is_lost: true,
  talk_duration: 0,
  employees: [],
}
const classifiedNoOperator = classifyReportRow(noOperatorDialRow, now)
assert.equal(classifiedNoOperator.kind, "review")
assert.equal(classifiedNoOperator.reason, "no_operator_dial")
assert.equal(mayBeTalk(classifiedNoOperator), false)

// 2d. Conflicting flags (is_lost: true despite employee talk)
const conflictingFlagsRow = {
  id: "session-conflict-001",
  direction: "in",
  scenario_id: 115380,
  contact_phone_number: "+70000000107",
  start_time: "2026-12-25 12:55:00",
  finish_time: "2026-12-25 12:58:00",
  is_lost: true,
  talk_duration: 180,
  employees: [{ employee_id: 18, is_answered: true, is_talked: true }],
}
const classifiedConflict = classifyReportRow(conflictingFlagsRow, now)
assert.equal(classifiedConflict.kind, "review")
assert.equal(classifiedConflict.reason, "conflicting_flags")
assert.equal(mayBeTalk(classifiedConflict), true)

// 2e. Standard miss (lost inbound where operators were dialed but unanswered)
const missRow = {
  id: "session-miss-001",
  direction: "in",
  scenario_id: 115380,
  contact_phone_number: "+70000000108",
  start_time: "2026-12-25 13:00:00",
  finish_time: "2026-12-25 13:00:45",
  is_lost: true,
  talk_duration: 0,
  employees: [{ employee_id: 19, is_answered: false, is_talked: false }],
}
const classifiedMiss = classifyReportRow(missRow, now)
assert.equal(classifiedMiss.kind, "miss")
assert.equal(classifiedMiss.reason, "operators_no_answer")

// 2f. Inbound call belonging to another department's scenario
const otherScenarioRow = {
  id: "session-other-001",
  direction: "in",
  scenario_id: 999999,
  contact_phone_number: "+70000000109",
  start_time: "2026-12-25 13:05:00",
  finish_time: "2026-12-25 13:07:00",
}
const classifiedOther = classifyReportRow(otherScenarioRow, now)
assert.equal(classifiedOther.kind, "ignore")
assert.equal(classifiedOther.reason, "other_scenario")

// 2g. Callback without talk
const callbackNoTalkRow = {
  id: "session-cb-notalk",
  direction: "out",
  scenario_id: 118756,
  contact_phone_number: "+70000000110",
  start_time: "2026-12-25 13:10:00",
  finish_time: "2026-12-25 13:10:30",
  talk_duration: 0,
  employees: [{ employee_id: 20, is_answered: false, is_talked: false }],
}
const classifiedCallbackNoTalk = classifyReportRow(callbackNoTalkRow, now)
assert.equal(classifiedCallbackNoTalk.kind, "ignore")
assert.equal(classifiedCallbackNoTalk.reason, "callback_no_talk")

// 2h. Ongoing call without finish_time: recent vs stuck
const recentOngoingRow = {
  id: "session-ongoing-001",
  direction: "in",
  scenario_id: 115380,
  contact_phone_number: "+70000000111",
  start_time: "2026-12-25 13:50:00",
  finish_time: null,
}
const classifiedOngoing = classifyReportRow(recentOngoingRow, now)
assert.equal(classifiedOngoing.kind, "review")
assert.equal(classifiedOngoing.reason, "call_in_progress")
assert.equal(mayBeTalk(classifiedOngoing), false)

const stuckOngoingRow = {
  id: "session-stuck-001",
  direction: "in",
  scenario_id: 115380,
  contact_phone_number: "+70000000112",
  start_time: "2026-12-25 10:00:00", // 4 hours ago > REPORT_STUCK_CALL_MS (2 hours)
  finish_time: null,
}
const classifiedStuck = classifyReportRow(stuckOngoingRow, now)
assert.equal(classifiedStuck.kind, "review")
assert.equal(classifiedStuck.reason, "stuck_call_in_progress")
assert.equal(mayBeTalk(classifiedStuck), true)

// 3. classifyReport sorts oldest first
const sorted = classifyReport([missRow, inboundPvzTalkRow, callbackTalkRow], now)
assert.equal(sorted[0].sessionId, "session-in-001")
assert.equal(sorted[1].sessionId, "session-cb-001")
assert.equal(sorted[2].sessionId, "session-miss-001")

// 4. matchUnconfirmedEvent
const unconfirmedEvent = {
  phone: "+70000000120",
  occurred_at: "2026-12-25T12:01:00+03:00",
}
const matchingCandidate = {
  id: "match-session-001",
  direction: "in",
  scenario_id: 115380,
  contact_phone_number: "+70000000120",
  start_time: "2026-12-25 12:00:00",
  finish_time: "2026-12-25 12:02:00",
}
const matchSuccess = matchUnconfirmedEvent(
  unconfirmedEvent,
  [matchingCandidate],
  now,
)
assert.equal(matchSuccess.status, "confirmed")
assert.equal(matchSuccess.reason, "session_matched")
assert.equal(matchSuccess.sessionId, "match-session-001")

// Multiple candidates within the match window -> review: multiple_candidates
const duplicateCandidate = {
  id: "match-session-002",
  direction: "in",
  scenario_id: 115380,
  contact_phone_number: "+70000000120",
  start_time: "2026-12-25 12:01:30",
  finish_time: "2026-12-25 12:03:00",
}
const matchMultiple = matchUnconfirmedEvent(
  unconfirmedEvent,
  [matchingCandidate, duplicateCandidate],
  now,
)
assert.equal(matchMultiple.status, "review")
assert.equal(matchMultiple.reason, "multiple_candidates")

// No candidates
const matchNone = matchUnconfirmedEvent(unconfirmedEvent, [], now)
assert.equal(matchNone.status, "review")
assert.equal(matchNone.reason, "no_candidate")

// 5. Report paging
const pagingInit = startReportPaging({ limit: 10 })
assert.equal(pagingInit.done, false)
assert.equal(pagingInit.incomplete, true)
assert.equal(pagingInit.offset, 0)

// Page 1 with 10 rows out of 15 total items -> hasMore: offset becomes 10
const page1Response = {
  result: {
    metadata: { total_items: 15 },
    data: Array.from({ length: 10 }, (_, i) => ({
      id: `p1-${i + 1}`,
      call_session_id: `p1-${i + 1}`,
    })),
  },
}
const pagingStep1 = appendReportPage(pagingInit, page1Response)
assert.equal(pagingStep1.done, false)
assert.equal(pagingStep1.incomplete, true)
assert.equal(pagingStep1.rows.length, 10)
assert.equal(pagingStep1.offset, 10)

// Page 2 with remaining 5 rows -> done: true, incomplete: false
const page2Response = {
  result: {
    metadata: { total_items: 15 },
    data: Array.from({ length: 5 }, (_, i) => ({
      id: `p2-${i + 1}`,
      call_session_id: `p2-${i + 1}`,
    })),
  },
}
const pagingStep2 = appendReportPage(pagingStep1, page2Response)
assert.equal(pagingStep2.done, true)
assert.equal(pagingStep2.incomplete, false)
assert.equal(pagingStep2.rows.length, 15)

// API error response marks report incomplete with api_error
const errorResponse = { error: { code: -32000, message: "Novofon API error" } }
const pagingError = appendReportPage(pagingInit, errorResponse)
assert.equal(pagingError.done, true)
assert.equal(pagingError.incomplete, true)
assert.equal(pagingError.reason, "api_error")

console.log("novofon-reports tests passed")
