const assert = require("node:assert/strict")
const {
  buildConfirmEventSql,
  buildSessionEventSql,
  finishReconcile,
  hasFailedWrite,
  isOpenRow,
  loadCallReport,
  planReconcile,
  takeReconcileAlert,
} = require("./callback-reconcile")

const now = new Date("2026-12-25T14:00:00+03:00")
const from = new Date("2026-12-25T13:00:00+03:00")
const till = new Date("2026-12-25T13:55:00+03:00")

// 1. Partial or incomplete report
// When report.incomplete is true, reconcile MUST NOT advance boundary and MUST NOT write unconfirmed events
const incompleteReport = {
  rows: [],
  incomplete: true,
  reason: "api_error",
}
const planIncomplete = planReconcile({
  report: incompleteReport,
  from,
  till,
  rows: [
    {
      id: 101,
      phone: "+70000000201",
      status: "pending",
      version: 1,
      event_datetime: "2026-12-25T13:10:00+03:00",
    },
  ],
  events: [],
  now,
})
assert.equal(planIncomplete.failure, "report_api_error")
assert.equal(planIncomplete.processedUntil, "")
assert.equal(planIncomplete.eventSql.length, 0)
assert.equal(planIncomplete.inserts.length, 0)

// 2. Complete report: chronological misses, talks, and unconfirmed event matching
const mockReportRows = [
  // 13:05 Inbound miss (no prior webhook)
  {
    id: "rep-sess-001",
    call_session_id: "rep-sess-001",
    direction: "in",
    scenario_id: 115380,
    contact_phone_number: "+70000000202",
    start_time: "2026-12-25 13:05:00",
    finish_time: "2026-12-25 13:05:30",
    is_lost: true,
    employees: [{ employee_id: 10, is_answered: false, is_talked: false }],
  },
  // 13:15 Inbound miss matching an unconfirmed webhook event
  {
    id: "rep-sess-002",
    call_session_id: "rep-sess-002",
    direction: "in",
    scenario_id: 115380,
    contact_phone_number: "+70000000203",
    start_time: "2026-12-25 13:15:00",
    finish_time: "2026-12-25 13:15:20",
    is_lost: true,
    employees: [{ employee_id: 11, is_answered: false, is_talked: false }],
  },
  // 13:25 Inbound talk closing an active request for +70000000204
  {
    id: "rep-sess-003",
    call_session_id: "rep-sess-003",
    direction: "in",
    scenario_id: 115380,
    contact_phone_number: "+70000000204",
    start_time: "2026-12-25 13:25:00",
    finish_time: "2026-12-25 13:28:00",
    is_lost: false,
    talk_duration: 180,
    first_talked_employee_id: 12,
    employees: [{ employee_id: 12, is_answered: true, is_talked: true }],
  },
]

const unconfirmedEvent = {
  event_key: "provisional:70000000203:1766657700000",
  status: "unconfirmed",
  phone: "70000000203",
  reason: "operators_no_answer",
  session_id: "",
  request_id: "",
  occurred_at: "2026-12-25T10:15:00.000Z", // 13:15 Moscow
}

const existingQueueRows = [
  // Row for +70000000203 waiting in unconfirmed state
  {
    id: 201,
    phone: "+70000000203",
    status: "unconfirmed",
    reason: "operators_no_answer",
    version: 1,
    event_datetime: "2026-12-25T10:15:00.000Z",
  },
  // Active pending row for +70000000204 that should be closed by rep-sess-003
  {
    id: 202,
    phone: "+70000000204",
    status: "pending",
    reason: "after_hours",
    version: 1,
    event_datetime: "2026-12-25T09:00:00.000Z", // 12:00 Moscow
  },
]

const planComplete = planReconcile({
  report: { rows: mockReportRows, incomplete: false, reason: "" },
  from,
  till,
  rows: existingQueueRows,
  events: [unconfirmedEvent],
  now,
})

assert.equal(planComplete.failure, "")
assert.notEqual(planComplete.processedUntil, "")

// 2a. Event SQL includes confirming event for sess-002 and inserting event for sess-001
const confirmSql = planComplete.eventSql.find((sql) =>
  sql.includes("UPDATE novofon_callback_events"),
)
assert.ok(confirmSql)
assert.ok(confirmSql.includes("rep-sess-002"))

const sessionSql = planComplete.eventSql.find((sql) =>
  sql.includes("INSERT INTO novofon_callback_events"),
)
assert.ok(sessionSql)
assert.ok(sessionSql.includes("rep-sess-001"))

// 2b. Updates confirm row 201 and close row 202
const update201 = planComplete.updates.find((u) => u.guard.id === 201)
assert.ok(update201)
assert.equal(update201.row.status, "pending")
assert.equal(update201.row.inbound_session_id, "rep-sess-002")

const update202 = planComplete.updates.find((u) => u.guard.id === 202)
assert.ok(update202)
assert.equal(update202.row.status, "done")
assert.equal(update202.row.closed_reason, "inbound_talk")
assert.equal(update202.row.closed_session_id, "rep-sess-003")

// 2c. Inserts new queue row for rep-sess-001 (+70000000202)
const insert202 = planComplete.inserts.find(
  (ins) => ins.row.phone === "70000000202",
)
assert.ok(insert202)
assert.equal(insert202.row.status, "pending")
assert.equal(insert202.row.inbound_session_id, "rep-sess-001")

// 3. finishReconcile and boundary advancement
// 3a. Successful run produces boundarySql
const reconcileMem = {}
const finishSuccess = finishReconcile({
  plan: planComplete,
  eventResults: [{}],
  updatedIds: planComplete.updates.map((update) => String(update.guard.id)),
  insertResults: planComplete.inserts.map((_, index) => ({ id: 300 + index })),
  memory: reconcileMem,
  now,
})
assert.ok(finishSuccess.boundarySql.includes("UPDATE novofon_reconcile_state"))
assert.ok(finishSuccess.boundarySql.includes(planComplete.processedUntil))

// 3b. If row write failed, boundary does NOT advance (boundarySql is empty string)
const finishFailed = finishReconcile({
  plan: planComplete,
  eventResults: [{}],
  updatedIds: [],
  insertResults: [],
  memory: reconcileMem,
  now,
})
assert.equal(finishFailed.boundarySql, "")

// 4. takeReconcileAlert triggers after persistent failure >= 30m
const memory = {}
const alertImmediate = takeReconcileAlert(memory, "report_api_error", now)
assert.equal(alertImmediate, "") // First failure: recorded, no alert yet

const later31m = new Date(now.getTime() + 31 * 60 * 1000)
const alert31m = takeReconcileAlert(memory, "report_api_error", later31m)
assert.ok(alert31m.length > 0)
assert.ok(alert31m.includes("30 минут"))

console.log("callback-reconcile tests passed")
