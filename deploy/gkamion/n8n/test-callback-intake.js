const assert = require("node:assert/strict")
const {
  bearerMatches,
  buildEventInsertSql,
  planCallbackIntake,
  readCallbackInput,
  sqlText,
  uniqueRowsById,
} = require("./callback-intake")
const { matchUnconfirmedEvent } = require("./novofon-reports")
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

// 8. Daytime Novofon miss: the phone is `numa`, the call start is `start_time`
const daytimeStart = "2026-12-25T13:58:00+03:00"
const daytimeStartIso = new Date(daytimeStart).toISOString()
const daytimeStartSeconds = Date.parse(daytimeStart) / 1000
const daytimeWebhook = (body, query = {}) => ({
  headers: {},
  query: { reason: "operators_no_answer", ...query },
  body,
})
const planDaytime = (body, { rows = [], at = now, query } = {}) =>
  planCallbackIntake({
    webhook: daytimeWebhook(body, query),
    rows,
    readSchedule,
    secret,
    now: at,
  })
const daytimeBody = { numa: "70000000131", start_time: daytimeStartSeconds }

// 8a. A new miss is stored unconfirmed at the call start
const planDay = planDaytime(daytimeBody)
assert.equal(planDay.httpStatus, 200)
assert.equal(planDay.recordEvent, true)
assert.equal(planDay.storeAction, "insert")
assert.equal(planDay.insert.status, "unconfirmed")
assert.equal(planDay.insert.phone, "70000000131")
assert.equal(planDay.insert.reason, "operators_no_answer")
assert.equal(planDay.insert.event_datetime, daytimeStartIso)

// 8b. A leading 8 becomes 7
assert.equal(
  readCallbackInput(daytimeWebhook({ ...daytimeBody, numa: "80000000131" }))
    .phone,
  "70000000131",
)

// 8c. A later repeat has the same event SQL, so the database drops it
const laterRepeat = planDaytime(daytimeBody, {
  at: new Date(now.getTime() + 60_000),
})
assert.equal(laterRepeat.eventSql, planDay.eventSql)

// 8d. With an open request only the event is written
const planDayOpen = planDaytime(daytimeBody, {
  rows: [
    {
      id: 992,
      phone: "70000000131",
      reason: "operators_no_answer",
      status: "pending",
      version: 1,
      miss_count: 1,
      event_datetime: "2026-12-25T10:00:00.000Z",
      first_miss_at: "2026-12-25T10:00:00.000Z",
      last_miss_at: "2026-12-25T10:00:00.000Z",
    },
  ],
})
assert.equal(planDayOpen.httpStatus, 200)
assert.equal(planDayOpen.recordEvent, true)
assert.equal(planDayOpen.storeAction, "none")

// 8e. `phone` and `datetime` win; a `phone` without digits does not
const bothInput = readCallbackInput(
  daytimeWebhook({
    ...daytimeBody,
    phone: "+70000000132",
    datetime: "2026-12-25T12:00:00+03:00",
  }),
)
assert.equal(bothInput.phone, "70000000132")
assert.equal(bothInput.occurredAt, "2026-12-25T12:00:00+03:00")
assert.equal(
  readCallbackInput(daytimeWebhook({ ...daytimeBody, phone: "anonymous" }))
    .phone,
  "70000000131",
)

// 8f. An unusable `numa` is no phone: 400 and nothing is written
for (const numa of [
  undefined,
  "",
  "1",
  "anonymous",
  "90000000131",
  "700000001310",
]) {
  const plan = planDaytime({ ...daytimeBody, numa })
  assert.equal(plan.httpStatus, 400)
  assert.equal(plan.store, false)
}

// 8g. An unusable `start_time` falls back to the current time
for (const startTime of [undefined, "", "123", "soon"]) {
  const plan = planDaytime({ ...daytimeBody, start_time: startTime })
  assert.equal(plan.httpStatus, 200)
  assert.equal(plan.insert.event_datetime, now.toISOString())
}

// 8h. The daytime fields are read from the body only
assert.equal(planDaytime({}, { query: daytimeBody }).httpStatus, 400)

// 8i. Chat never takes the phone or the time from the daytime fields
const chatInput = readCallbackInput({
  body: { ...daytimeBody, reason: "client_chat_request" },
})
assert.equal(chatInput.phone, "")
assert.equal(chatInput.occurredAt, "")

// 8j. The stored event finds its call in the report
const daytimeMatch = matchUnconfirmedEvent(
  { phone: planDay.insert.phone, occurred_at: planDay.insert.event_datetime },
  [
    {
      id: 5001,
      scenario_id: 115380,
      direction: "in",
      contact_phone_number: "70000000131",
      start_time: "2026-12-25 13:58:00",
      finish_time: "2026-12-25 13:59:10",
    },
  ],
  now,
)
assert.equal(daytimeMatch.status, "confirmed")
assert.equal(daytimeMatch.sessionId, "5001")

console.log("callback-intake tests passed")
