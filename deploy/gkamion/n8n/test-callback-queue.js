const assert = require("node:assert/strict")
const {
  acceptChatRequest,
  applyCallResult,
  claimPending,
  inspectCalling,
  sortQueue,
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
  { ...started, attempts: 1 },
  {
    finish_time: "2026-12-23 14:01:00",
    employees: [{ is_answered: false, is_talked: false }],
  },
  now,
  { callFrom: now },
)
assert.equal(managerMiss.status, "pending")
assert.equal(managerMiss.last_error, "manager_no_answer")

const clientMiss = verifyCall(
  { ...started, attempts: 1 },
  {
    finish_time: "2026-12-23 14:01:00",
    employees: [{ is_answered: true, is_talked: false }],
  },
  now,
  { callFrom: now },
)
assert.equal(clientMiss.last_error, "client_no_answer")

const failed = applyCallResult(
  { status: "calling", attempts: 2 },
  { error: "novofon" },
  now,
)
assert.equal(failed.status, "failed")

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

console.log("callback-queue tests passed")
