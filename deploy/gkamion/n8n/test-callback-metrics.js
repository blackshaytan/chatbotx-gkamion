const assert = require("node:assert/strict")
const {
  buildOpenGauge,
  eventIdentity,
  markSeen,
  observeGuard,
  observeReconcile,
  takeOldestAgeAlert,
} = require("./callback-metrics")

const now = new Date("2026-12-25T14:00:00+03:00")
// Digit boundaries: a 13-digit timestamp can contain `7` plus ten digits.
const phoneRegex = /(?<!\d)\+?7\d{10}(?!\d)/

// 1. eventIdentity strips client phone from provisional keys
const provisionalKeyWithPlus = "provisional:+70000000401:1766657700000"
const provisionalKeyWithoutPlus = "provisional:70000000401:1766657700000"
const stableNovofonKey = "novofon:998877"
const stableChatKey = "chat:req-chat-401"

const identPlus = eventIdentity(provisionalKeyWithPlus)
assert.equal(identPlus, "provisional:1766657700000")
assert.equal(phoneRegex.test(identPlus), false)

const identNoPlus = eventIdentity(provisionalKeyWithoutPlus)
assert.equal(identNoPlus, "provisional:1766657700000")
assert.equal(phoneRegex.test(identNoPlus), false)

assert.equal(eventIdentity(stableNovofonKey), "novofon:998877")
assert.equal(eventIdentity(stableChatKey), "chat:req-chat-401")

// 2. buildOpenGauge aggregates counts without exposing phones or row IDs
const mockQueue = [
  { id: 1, phone: "+70000000401", status: "pending", event_datetime: "2026-12-25T10:00:00+03:00" },
  { id: 2, phone: "+70000000402", status: "calling", event_datetime: "2026-12-25T11:00:00+03:00" },
  { id: 3, phone: "+70000000403", status: "verifying", event_datetime: "2026-12-25T12:00:00+03:00" },
  { id: 4, phone: "+70000000404", status: "unconfirmed", event_datetime: "2026-12-25T13:00:00+03:00" },
  { id: 5, phone: "+70000000405", status: "task_pending", event_datetime: "2026-12-25T09:00:00+03:00" },
  { id: 6, phone: "+70000000406", status: "review", event_datetime: "2026-12-25T08:00:00+03:00" },
  { id: 7, phone: "+70000000407", status: "done", event_datetime: "2026-12-25T07:00:00+03:00" },
  { id: 8, phone: "+70000000408", status: "failed", event_datetime: "2026-12-25T06:00:00+03:00" },
]

const gauge = buildOpenGauge(mockQueue, now)
assert.equal(gauge.openCount, 6) // 6 open statuses, excluding done and failed
assert.equal(gauge.byStatus.pending, 1)
assert.equal(gauge.byStatus.calling, 1)
assert.equal(gauge.byStatus.verifying, 1)
assert.equal(gauge.byStatus.unconfirmed, 1)
assert.equal(gauge.byStatus.task_pending, 1)
assert.equal(gauge.byStatus.review, 1)
assert.equal(gauge.byStatus.done, undefined)
assert.equal(gauge.byStatus.failed, undefined)
assert.equal(gauge.oldestStatus, "review") // 08:00 is oldest open row

const gaugeJson = JSON.stringify(gauge)
assert.equal(phoneRegex.test(gaugeJson), false)

// 3. observeReconcile and observeGuard memory state has no phones
const memory = {}
const plan1 = {
  observation: {
    events: [{ id: "novofon:101", at: now.getTime() - 1000 }],
    writtenEvents: [],
    requests: [{ id: "1", at: now.getTime() - 1000 }],
    restoredEvents: 0,
    closedByTalk: 0,
    gauge,
  },
}
observeReconcile(memory, plan1, "", now)
assert.equal(memory.metrics.totals.cycles, 1)
assert.equal(memory.metrics.totals.newEvents, 0) // First cycle: primed only

const plan2 = {
  observation: {
    events: [
      { id: "novofon:101", at: now.getTime() - 1000 },
      { id: "novofon:102", at: now.getTime() },
    ],
    writtenEvents: [{ id: "novofon:103", at: now.getTime() }],
    requests: [
      { id: "1", at: now.getTime() - 1000 },
      { id: "2", at: now.getTime() },
    ],
    restoredEvents: 1,
    closedByTalk: 1,
    gauge,
  },
}
observeReconcile(memory, plan2, "", now)
assert.equal(memory.metrics.totals.cycles, 2)
assert.equal(memory.metrics.totals.newEvents, 1)
assert.equal(memory.metrics.totals.newRequests, 1)
assert.equal(memory.metrics.totals.restoredEvents, 1)
assert.equal(memory.metrics.totals.closedByTalk, 1)

observeGuard(memory, { close: 1, review: 0, defer: 1, retryCalls: 0, taskPosts: 1 }, "guard_err", 0)

const memoryJson = JSON.stringify(memory)
assert.equal(phoneRegex.test(memoryJson), false)

// 4. takeOldestAgeAlert fires only past 72h and contains no phone numbers
// 4a. Age <= 72h: empty alert
const recentGauge = { ...gauge, oldestAgeMs: 24 * 60 * 60 * 1000 }
const planRecent = { observation: { gauge: recentGauge } }
assert.equal(takeOldestAgeAlert(memory, planRecent, now), "")

// 4b. Age > 72h: alert generated without phones
const oldGauge = { ...gauge, oldestAgeMs: 75 * 60 * 60 * 1000, oldestStatus: "pending" }
const planOld = { observation: { gauge: oldGauge } }
const alertText = takeOldestAgeAlert(memory, planOld, now)
assert.ok(alertText.length > 0)
assert.ok(alertText.includes("72 ч"))
assert.ok(alertText.includes("статус pending"))
assert.ok(alertText.includes("Телефоны и номера заявок в оповещении не указаны"))
assert.equal(phoneRegex.test(alertText), false)

// 4c. Suppressed within 1 hour
const alertSuppressed = takeOldestAgeAlert(
  memory,
  planOld,
  new Date(now.getTime() + 30 * 60 * 1000),
)
assert.equal(alertSuppressed, "")

console.log("callback-metrics tests passed")
