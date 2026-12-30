const assert = require("node:assert/strict")
const { isStillDue, planGuard } = require("./callback-guard")

const now = new Date("2026-12-25T14:00:00+03:00")
const nextWindow = {
  callFrom: new Date("2026-12-25T14:00:00+03:00"),
  callUntil: new Date("2026-12-25T19:00:00+03:00"),
}

// 1. isStillDue: window_missed and scenario call in both execution orders
const itemTask = {
  id: 301,
  dispatch: "task",
  taskReason: "window_missed",
  status: "pending",
  version: 1,
  attempts: 0,
  phone: "+70000000301",
  event_datetime: "2026-12-25T13:00:00+03:00",
}

const itemCall = {
  id: 301,
  dispatch: "scenario",
  status: "pending",
  version: 1,
  attempts: 0,
  phone: "+70000000301",
  event_datetime: "2026-12-25T13:00:00+03:00",
}

// Order 1: Task runs first, saves window_missed, then scenario call runs
// 1a. Task check passes
assert.equal(isStillDue({ read: itemTask, fresh: itemTask, now }), true)

// 1b. Task saved: version becomes 2, last_error is window_missed, status is pending
const freshAfterTaskSave = {
  ...itemCall,
  version: 2,
  last_error: "window_missed",
}
// Scenario call check passes because isMissedTaskSaved is true
assert.equal(isStillDue({ read: itemCall, fresh: freshAfterTaskSave, now }), true)

// Order 2: Scenario call runs first, claims calling, then task runs
// 2a. Call check passes
assert.equal(isStillDue({ read: itemCall, fresh: itemCall, now }), true)

// 2b. Call claimed: version becomes 2, status becomes calling
const freshAfterCallClaim = {
  ...itemTask,
  version: 2,
  status: "calling",
}
// Task check still passes because status "calling" is an ACTIVE_STATUS
assert.equal(isStillDue({ read: itemTask, fresh: freshAfterCallClaim, now }), true)

// 2. isStillDue: race conditions and cancellations
// 2a. New client appeal arrived in the meantime -> canceled
const freshNewAppeal = {
  ...itemCall,
  last_miss_at: "2026-12-25T13:58:00+03:00",
}
assert.equal(isStillDue({ read: itemCall, fresh: freshNewAppeal, now }), false)

// 2b. Customer already talked and closed the row -> canceled
const freshClosed = {
  ...itemCall,
  status: "done",
  closed_reason: "inbound_talk",
  version: 2,
}
assert.equal(isStillDue({ read: itemCall, fresh: freshClosed, now }), false)

// 2c. Non-window_missed task (e.g. max_attempts) with bumped version -> canceled
const itemMaxAttemptsTask = {
  id: 302,
  dispatch: "task",
  taskReason: "max_attempts",
  status: "task_pending",
  version: 1,
  attempts: 3,
  phone: "+70000000302",
  event_datetime: "2026-12-25T13:00:00+03:00",
}
assert.equal(
  isStillDue({ read: itemMaxAttemptsTask, fresh: itemMaxAttemptsTask, now }),
  true,
)
const freshTaskBumped = { ...itemMaxAttemptsTask, version: 2 }
assert.equal(
  isStillDue({ read: itemMaxAttemptsTask, fresh: freshTaskBumped, now }),
  false,
)

// 3. planGuard: decision checks with call reports
// 3a. Report shows customer already had an inbound talk -> close write generated
const pendingRowWithTalk = {
  id: 303,
  dispatch: "scenario",
  status: "pending",
  version: 1,
  attempts: 0,
  phone: "+70000000303",
  event_datetime: "2026-12-25T13:00:00+03:00",
}
const reportWithTalk = {
  rows: [
    {
      id: "guard-sess-01",
      direction: "in",
      scenario_id: 115380,
      contact_phone_number: "+70000000303",
      start_time: "2026-12-25 13:30:00",
      finish_time: "2026-12-25 13:33:00",
      is_lost: false,
      talk_duration: 180,
      first_talked_employee_id: 15,
      employees: [{ employee_id: 15, is_answered: true, is_talked: true }],
    },
  ],
  incomplete: false,
}
const planWithTalk = planGuard({
  items: [pendingRowWithTalk],
  report: reportWithTalk,
  now,
  nextWindow,
  maxNewCalls: 1,
})
assert.equal(planWithTalk.counts.close, 1)
const closeWrite = planWithTalk.actions.find((a) => a.dispatch === "save")
assert.ok(closeWrite)
assert.equal(closeWrite.row.status, "done")
assert.equal(closeWrite.row.closed_reason, "inbound_talk")
assert.equal(closeWrite.row.closed_session_id, "guard-sess-01")

// 3b. Incomplete report defers pending requests without consuming attempts
const planWithIncompleteReport = planGuard({
  items: [pendingRowWithTalk],
  report: { rows: [], incomplete: true, reason: "api_error" },
  now,
  nextWindow,
  maxNewCalls: 1,
})
assert.equal(planWithIncompleteReport.counts.defer, 1)
const deferWrite = planWithIncompleteReport.actions.find((a) => a.dispatch === "save")
assert.ok(deferWrite)
assert.notEqual(deferWrite.row.next_attempt_at, "")
assert.equal(deferWrite.row.attempts, 0) // attempts not consumed!

// 3c. Verifying row is verified via verifyCall
const verifyingRow = {
  id: 304,
  dispatch: "verify",
  status: "verifying",
  version: 1,
  attempts: 1,
  call_session_id: "verify-sess-99",
  phone: "+70000000304",
  event_datetime: "2026-12-25T13:00:00+03:00",
  next_attempt_at: new Date(now.getTime() + 15 * 60 * 1000).toISOString(),
}
const reportForVerifying = {
  rows: [
    {
      id: "verify-sess-99",
      call_session_id: "verify-sess-99",
      direction: "out",
      scenario_id: 118756,
      contact_phone_number: "+70000000304",
      start_time: "2026-12-25 13:45:00",
      finish_time: "2026-12-25 13:47:00",
      talk_duration: 120,
      employees: [{ employee_id: 22, is_answered: true, is_talked: true }],
    },
  ],
  incomplete: false,
}
const planVerify = planGuard({
  items: [verifyingRow],
  report: reportForVerifying,
  now,
  nextWindow,
  maxNewCalls: 1,
})
const verifyWrite = planVerify.actions.find((a) => a.dispatch === "save")
assert.ok(verifyWrite)
assert.equal(verifyWrite.row.status, "done")
assert.equal(verifyWrite.row.closed_reason, "callback_talk")
assert.equal(verifyWrite.row.closed_session_id, "verify-sess-99")

// 3d. Max parallel call enforcement (maxNewCalls = 1)
const callItems = [
  {
    id: 310,
    dispatch: "scenario",
    status: "pending",
    version: 1,
    phone: "+70000000310",
    event_datetime: "2026-12-25T13:00:00+03:00",
  },
  {
    id: 311,
    dispatch: "scenario",
    status: "pending",
    version: 1,
    phone: "+70000000311",
    event_datetime: "2026-12-25T13:01:00+03:00",
  },
]
const planLimitedCalls = planGuard({
  items: callItems,
  report: { rows: [], incomplete: false },
  now,
  nextWindow,
  maxNewCalls: 1,
})
const allowedScenarioCalls = planLimitedCalls.actions.filter(
  (a) => a.dispatch === "scenario",
)
assert.equal(allowedScenarioCalls.length, 1)
assert.equal(allowedScenarioCalls[0].id, 310)

console.log("callback-guard tests passed")
