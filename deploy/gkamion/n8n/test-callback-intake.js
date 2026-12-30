const assert = require("node:assert/strict")
const {
  bearerMatches,
  buildEventInsertSql,
  planCallbackIntake,
  readCallbackInput,
  sqlText,
  uniqueRowsById,
} = require("./callback-intake")
const { DEFAULT_SCHEDULE_ROWS } = require("./pvz-schedule")

const now = new Date("2026-12-25T14:00:00+03:00")
const readSchedule = () => DEFAULT_SCHEDULE_ROWS
const secret = "test_manager_secret_123"

// 1. sqlText escapes single quotes safely
assert.equal(sqlText("normal"), "'normal'")
assert.equal(sqlText("O'Reilly"), "'O''Reilly'")
assert.equal(sqlText(""), "''")

// 2. bearerMatches requires Bearer prefix and exact secret match
assert.equal(bearerMatches(`Bearer ${secret}`, secret), true)
assert.equal(bearerMatches(`Bearer wrong`, secret), false)
assert.equal(bearerMatches(secret, secret), false)
assert.equal(bearerMatches("", secret), false)
assert.equal(bearerMatches(`Bearer ${secret}`, ""), false)

// 3. readCallbackInput normalizes phone and reads body/query/headers
const rawWebhook = {
  headers: {
    authorization: `Bearer ${secret}`,
  },
  body: {
    phone: "+7 (000) 000-01-23",
    reason: "operators_no_answer",
    datetime: "2026-12-25T14:00:00+03:00",
  },
}
const input = readCallbackInput(rawWebhook)
assert.equal(input.phone, "70000000123")
assert.equal(input.reason, "operators_no_answer")
assert.equal(input.authorization, `Bearer ${secret}`)
assert.equal(input.occurredAt, "2026-12-25T14:00:00+03:00")

// 4. Input validation errors
// 4a. Missing phone -> 400 Bad Request
const planNoPhone = planCallbackIntake({
  webhook: { body: { reason: "operators_no_answer" } },
  rows: [],
  readSchedule,
  secret,
  now,
})
assert.equal(planNoPhone.httpStatus, 400)
assert.equal(planNoPhone.response.ok, false)
assert.equal(planNoPhone.store, false)

// 4b. Invalid reason -> 400 Bad Request
const planInvalidReason = planCallbackIntake({
  webhook: { body: { phone: "+70000000001", reason: "unknown_reason" } },
  rows: [],
  readSchedule,
  secret,
  now,
})
assert.equal(planInvalidReason.httpStatus, 400)
assert.equal(planInvalidReason.response.ok, false)

// 5. Novofon miss intake (operators_no_answer / after_hours)
// Misses are stored unconfirmed until confirmed by get.calls_report
const missWebhook = {
  body: {
    phone: "+70000000124",
    reason: "after_hours",
    datetime: "2026-12-25T21:00:00+03:00",
  },
}
const planMiss = planCallbackIntake({
  webhook: missWebhook,
  rows: [],
  readSchedule,
  secret,
  now,
})
assert.equal(planMiss.httpStatus, 200)
assert.equal(planMiss.response.ok, true)
assert.equal(planMiss.recordEvent, true)
assert.ok(planMiss.eventSql.includes("INSERT INTO novofon_callback_events"))
assert.ok(planMiss.eventSql.includes("ON CONFLICT (event_key) DO NOTHING"))
assert.equal(planMiss.storeAction, "insert")
assert.equal(planMiss.insert.status, "unconfirmed")
assert.equal(planMiss.insert.phone, "70000000124")
assert.equal(planMiss.insert.reason, "after_hours")

// 6. Chat request intake (client_chat_request)
// 6a. Unauthorized when Bearer token is missing or invalid -> 401
const chatUnauthorized = planCallbackIntake({
  webhook: {
    headers: { authorization: "Bearer invalid_secret" },
    body: {
      phone: "+70000000125",
      reason: "client_chat_request",
      request_id: "req-chat-01",
    },
  },
  rows: [],
  readSchedule,
  secret,
  now,
})
assert.equal(chatUnauthorized.httpStatus, 401)
assert.equal(chatUnauthorized.response.ok, false)
assert.equal(chatUnauthorized.store, false)

// 6b. Authorized chat request creates confirmed event and queued row
const chatAuthorized = planCallbackIntake({
  webhook: {
    headers: { authorization: `Bearer ${secret}` },
    body: {
      phone: "+70000000126",
      reason: "client_chat_request",
      request_id: "req-chat-02",
      briefing: "Клиент просит перезвонить по заказу",
      importance: "high",
    },
  },
  rows: [],
  readSchedule,
  secret,
  now,
})
assert.equal(chatAuthorized.httpStatus, 200)
assert.equal(chatAuthorized.response.status, "queued")
assert.equal(chatAuthorized.storeAction, "insert")
assert.equal(chatAuthorized.insert.status, "pending")
assert.equal(chatAuthorized.insert.request_id, "req-chat-02")
assert.equal(chatAuthorized.insert.importance, "high")
assert.equal(chatAuthorized.recordEvent, true)
assert.ok(chatAuthorized.eventSql.includes("chat:req-chat-02"))

// 6c. Repeated chat request with same request_id -> alreadyQueued
const existingChatRow = {
  id: 991,
  phone: "+70000000126",
  request_id: "req-chat-02",
  status: "pending",
  version: 1,
  briefing: "Клиент просит перезвонить по заказу",
}
const chatRepeat = planCallbackIntake({
  webhook: {
    headers: { authorization: `Bearer ${secret}` },
    body: {
      phone: "+70000000126",
      reason: "client_chat_request",
      request_id: "req-chat-02",
      briefing: "Обновленный бриф",
    },
  },
  rows: [existingChatRow],
  readSchedule,
  secret,
  now,
})
assert.equal(chatRepeat.httpStatus, 200)
assert.equal(chatRepeat.response.status, "alreadyQueued")
assert.equal(chatRepeat.repeatResponse.status, "alreadyQueued")
assert.equal(chatRepeat.storeAction, "update")
assert.equal(chatRepeat.update.briefing, "Обновленный бриф")
assert.equal(chatRepeat.repeatUpdate, true)

// 7. uniqueRowsById drops duplicates keeping first occurrence
const deduped = uniqueRowsById([
  { id: 1, name: "first" },
  { id: 2, name: "second" },
  { id: 1, name: "duplicate" },
])
assert.equal(deduped.length, 2)
assert.equal(deduped[0].name, "duplicate")
assert.equal(deduped[1].name, "second")

console.log("callback-intake tests passed")
