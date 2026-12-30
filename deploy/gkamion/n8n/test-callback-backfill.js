const assert = require("node:assert/strict")
const {
  finishBackfill,
  planBackfill,
  readBackfillLaunch,
} = require("./callback-backfill")
const { DEFAULT_SCHEDULE_ROWS, indexSchedule } = require("./pvz-schedule")

const now = new Date("2026-12-29T15:00:00+03:00")
const schedule = indexSchedule(DEFAULT_SCHEDULE_ROWS)

// 1. readBackfillLaunch validation
// 1a. Default mode is preview
const launchPreview = readBackfillLaunch(
  {
    from: "2026-12-29 09:00:00",
    till: "2026-12-29 14:00:00",
  },
  now,
)
assert.equal(launchPreview.mode, "preview")
assert.equal(launchPreview.failure, "")
assert.ok(launchPreview.from.length > 0)
assert.ok(launchPreview.till.length > 0)

// 1b. Write mode without approved refs fails with approval_missing
const launchWriteNoApproved = readBackfillLaunch(
  {
    mode: "write",
    from: "2026-12-29 09:00:00",
    till: "2026-12-29 14:00:00",
    approved: "",
  },
  now,
)
assert.equal(launchWriteNoApproved.failure, "approval_missing")

// 1c. Invalid period fails
const launchInvalidPeriod = readBackfillLaunch(
  {
    from: "2026-12-29 16:00:00",
    till: "2026-12-29 14:00:00", // from > till
  },
  now,
)
assert.equal(launchInvalidPeriod.failure, "invalid_period")

// 2. Synthetic report with misses, talks, and unserved calls
const mockReportRows = [
  // Miss 1 at 10:00 for +70000000501: unserved -> should be enqueue
  {
    id: "bf-sess-001",
    call_session_id: "bf-sess-001",
    direction: "in",
    scenario_id: 115380,
    contact_phone_number: "+70000000501",
    start_time: "2026-12-29 10:00:00",
    finish_time: "2026-12-29 10:00:40",
    is_lost: true,
    employees: [{ employee_id: 10, is_answered: false, is_talked: false }],
  },
  // Miss 2 at 10:30 for +70000000502: followed by talk at 11:00 -> should be exclude/served
  {
    id: "bf-sess-002",
    call_session_id: "bf-sess-002",
    direction: "in",
    scenario_id: 115380,
    contact_phone_number: "+70000000502",
    start_time: "2026-12-29 10:30:00",
    finish_time: "2026-12-29 10:30:30",
    is_lost: true,
    employees: [{ employee_id: 10, is_answered: false, is_talked: false }],
  },
  // Talk at 11:00 for +70000000502
  {
    id: "bf-sess-003",
    call_session_id: "bf-sess-003",
    direction: "in",
    scenario_id: 115380,
    contact_phone_number: "+70000000502",
    start_time: "2026-12-29 11:00:00",
    finish_time: "2026-12-29 11:04:00",
    is_lost: false,
    talk_duration: 240,
    first_talked_employee_id: 12,
    employees: [{ employee_id: 12, is_answered: true, is_talked: true }],
  },
  // Miss 3 at 11:15 for +70000000503: unserved -> should be enqueue
  {
    id: "bf-sess-004",
    call_session_id: "bf-sess-004",
    direction: "in",
    scenario_id: 115380,
    contact_phone_number: "+70000000503",
    start_time: "2026-12-29 11:15:00",
    finish_time: "2026-12-29 11:15:45",
    is_lost: true,
    employees: [{ employee_id: 11, is_answered: false, is_talked: false }],
  },
]

// 3. Preview mode: returns candidate list without database writes
const previewPlan = planBackfill({
  launch: launchPreview,
  report: { rows: mockReportRows, incomplete: false, reason: "" },
  rows: [],
  events: [],
  schedule,
  now,
})

assert.equal(previewPlan.write, false)
assert.equal(previewPlan.eventSql.length, 0)
assert.equal(previewPlan.inserts.length, 0)
assert.equal(previewPlan.updates.length, 0)

// Check list entries
const itemMiss1 = previewPlan.list.find((item) => item.ref === "bf-sess-001")
assert.ok(itemMiss1)
assert.equal(itemMiss1.action, "enqueue")
assert.equal(itemMiss1.client, 1) // sequential client number
assert.equal("phone" in itemMiss1, false) // no phone exposed!

const itemMiss2 = previewPlan.list.find((item) => item.ref === "bf-sess-002")
assert.ok(itemMiss2)
assert.equal(itemMiss2.action, "exclude")
assert.equal(itemMiss2.reason, "served")
assert.equal("phone" in itemMiss2, false)

const itemMiss3 = previewPlan.list.find((item) => item.ref === "bf-sess-004")
assert.ok(itemMiss3)
assert.equal(itemMiss3.action, "enqueue")
assert.equal(itemMiss3.client, 3)

assert.equal(previewPlan.counts.enqueue, 2)
assert.equal(previewPlan.counts.exclude, 1)
assert.equal(previewPlan.approvable, "bf-sess-001,bf-sess-004")

// 4. Incomplete report writes nothing even in write mode
const launchWriteApproved = readBackfillLaunch(
  {
    mode: "write",
    from: "2026-12-29 09:00:00",
    till: "2026-12-29 14:00:00",
    approved: "bf-sess-001",
  },
  now,
)
const incompletePlan = planBackfill({
  launch: launchWriteApproved,
  report: { rows: mockReportRows, incomplete: true, reason: "api_error" },
  rows: [],
  events: [],
  schedule,
  now,
})
assert.equal(incompletePlan.write, false)
assert.equal(incompletePlan.failure, "report_api_error")
assert.equal(incompletePlan.inserts.length, 0)

// 5. Write mode with selective approval:
// bf-sess-001 is approved -> enqueued and written
// bf-sess-004 is NOT approved -> review: not_approved
const selectivePlan = planBackfill({
  launch: launchWriteApproved, // only bf-sess-001 approved
  report: { rows: mockReportRows, incomplete: false, reason: "" },
  rows: [],
  events: [],
  schedule,
  now,
})

assert.equal(selectivePlan.write, true)
assert.equal(selectivePlan.inserts.length, 1)
assert.equal(selectivePlan.inserts[0].row.inbound_session_id, "bf-sess-001")
assert.equal(selectivePlan.inserts[0].row.phone, "70000000501")

const unapprovedItem = selectivePlan.list.find(
  (item) => item.ref === "bf-sess-004",
)
assert.ok(unapprovedItem)
assert.equal(unapprovedItem.action, "review")
assert.equal(unapprovedItem.reason, "not_approved")

// 6. Repeat run without duplicates:
// Running backfill when bf-sess-001 is already inserted in rows
const existingRows = [
  {
    id: 601,
    phone: "+70000000501",
    inbound_session_id: "bf-sess-001",
    status: "pending",
    version: 1,
    event_datetime: "2026-12-29T07:00:00.000Z",
  },
]
const repeatPlan = planBackfill({
  launch: launchWriteApproved,
  report: { rows: mockReportRows, incomplete: false, reason: "" },
  rows: existingRows,
  events: [
    {
      event_key: "novofon:bf-sess-001",
      session_id: "bf-sess-001",
      phone: "70000000501",
      occurred_at: "2026-12-29T07:00:00.000Z",
    },
  ],
  schedule,
  now,
})
// bf-sess-001 is already in queue -> action: "exclude", reason: "already_registered"
const repeatItem = repeatPlan.list.find((item) => item.ref === "bf-sess-001")
assert.ok(repeatItem)
assert.equal(repeatItem.action, "exclude")
assert.equal(repeatItem.reason, "already_registered")
assert.equal(repeatPlan.inserts.length, 0) // Zero duplicates added!

// 7. finishBackfill output summary
const finishOutput = finishBackfill({
  plan: selectivePlan,
  eventResults: [{}],
  updatedIds: [],
  insertResults: [{ id: 701 }],
})
assert.equal(finishOutput.insertedRows, 1)
assert.equal(finishOutput.failure, "")

console.log("callback-backfill tests passed")
