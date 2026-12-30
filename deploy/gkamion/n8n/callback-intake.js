/**
 * Webhook intake for the PVZ callback draft. Reads only the confirmed fields and
 * returns a write plan; it writes nothing. The workflow records the event first
 * (the uniqueness gate: INSERT ... ON CONFLICT (event_key) DO NOTHING), then
 * applies `storeAction`, `close`, `insert` or `update`. A repeated event never
 * inserts or closes: it may apply `update` only when `repeatUpdate` is set (a
 * chat repeat of the request id stored on that row), and otherwise answers
 * with `repeatResponse`. Writes to a request are guarded by `guard.version`,
 * the version that was read.
 *
 * Confirmed webhook fields: phone, reason, datetime, callback_not_before, the
 * chat fields and the Bearer secret. The daytime Novofon request sends `numa`
 * and `start_time` instead. No Novofon session id is confirmed yet, so
 * a Novofon miss is stored `unconfirmed` and is not dialed until a report
 * confirms it.
 */

const MISS_REASONS = new Set(["after_hours", "operators_no_answer"])
const MISS_INPUT_ERROR =
  "phone and reason (after_hours|operators_no_answer) are required"
const NO_WRITE = "none"
const DAYTIME_PHONE_RE = /^7\d{10}$/
const DAYTIME_START_RE = /^\d{10}$/

// First non-empty value among the sources, as a string.
const readField = (sources, name) => {
  const value = sources.map((source) => source?.[name]).find(Boolean)
  return value ? String(value) : ""
}

// The daytime Novofon request names the phone `numa` and the call start
// `start_time` (epoch seconds). Unusable values are empty.
const readDaytimeFields = (body) => {
  const phone = normalizePhone(body.numa)
  const startTime = String(body.start_time ?? "")
  return {
    phone: DAYTIME_PHONE_RE.test(phone) ? phone : "",
    occurredAt: DAYTIME_START_RE.test(startTime) ? startTime : "",
  }
}

const readCallbackInput = (webhook) => {
  const body = webhook.body || webhook
  const query = webhook.query || {}
  const headers = webhook.headers || {}
  const reason = readField([body, query, webhook], "reason")
  // Chat has its own contract and never uses the daytime names.
  const daytime = MISS_REASONS.has(reason)
    ? readDaytimeFields(body)
    : { phone: "", occurredAt: "" }
  return {
    authorization: String(headers.authorization || headers.Authorization || ""),
    reason,
    phone:
      normalizePhone(readField([body, query, webhook], "phone")) ||
      daytime.phone,
    occurredAt: body.datetime || webhook.datetime || daytime.occurredAt,
    callbackNotBefore: readField([body, query], "callback_not_before"),
    chat: {
      requestId: readField([body], "request_id"),
      briefing: readField([body], "briefing"),
      importance: readField([body], "importance") || "normal",
      conversationId: readField([body], "conversation_id"),
      contactId: readField([body], "contact_id"),
      newRequestAllowed:
        body.new_request_allowed !== false &&
        body.new_request_allowed !== "false",
    },
  }
}

const bearerMatches = (authorization, secret) =>
  Boolean(secret) && authorization === `Bearer ${secret}`

// Single-quoted SQL literal. With standard strings only the quote needs doubling.
const sqlText = (value) => `'${String(value ?? "").replace(/'/g, "''")}'`

const buildEventInsertSql = (event) => {
  const values = [
    event.event_key,
    event.status,
    event.phone,
    event.reason,
    event.session_id,
    event.request_id,
  ].map(sqlText)
  return [
    "INSERT INTO novofon_callback_events (event_key, status, phone, reason, session_id, request_id, occurred_at)",
    `VALUES (${values.join(", ")}, ${sqlText(event.occurred_at)}::timestamptz)`,
    "ON CONFLICT (event_key) DO NOTHING",
    "RETURNING event_key",
  ].join("\n")
}

// A repeat queues nothing new, so a chat answer must not say `queued`.
const toRepeatResponse = (response) =>
  response.status ? { ...response, status: "alreadyQueued" } : response

// The shape the workflow reads. The event is recorded only when `event` is set.
const buildPlan = ({
  httpStatus,
  response,
  event = null,
  storeAction = NO_WRITE,
  insert = null,
  update = null,
  close = null,
  guard = null,
  repeatUpdate = false,
}) => ({
  httpStatus,
  response,
  repeatResponse: toRepeatResponse(response),
  repeatUpdate,
  store: Boolean(event) || storeAction !== NO_WRITE,
  recordEvent: Boolean(event),
  eventSql: event ? buildEventInsertSql(event) : "",
  storeAction,
  insert,
  update,
  close,
  guard,
})

const uniqueRowsById = (rows) => [
  ...new Map(
    rows.filter((row) => row && row.id).map((row) => [row.id, row]),
  ).values(),
]

// The row as read, with the version its write must match.
const guardFor = (rows, row) => ({
  id: row.id,
  version: rowVersion(rows.find((candidate) => candidate.id === row.id)),
})

const planMissIntake = ({ input, rows, now }) => {
  if (!MISS_REASONS.has(input.reason) || !input.phone) {
    return buildPlan({
      httpStatus: 400,
      response: { ok: false, error: MISS_INPUT_ERROR },
    })
  }
  // The webhook has no session id, so the key is provisional and the event
  // stays `unconfirmed` until a report confirms the session.
  const event = buildEvent({
    sessionId: "",
    requestId: "",
    phone: input.phone,
    reason: input.reason,
    occurredAt: input.occurredAt,
    now,
  })
  const decision = registerMiss({
    event,
    rows,
    talk: null,
    callbackNotBefore: input.callbackNotBefore,
  })
  if (decision.action === "duplicate") {
    return buildPlan({ httpStatus: 200, response: { ok: true } })
  }
  if (decision.action === "rejected") {
    return buildPlan({
      httpStatus: 400,
      response: { ok: false, error: MISS_INPUT_ERROR },
    })
  }
  if (decision.action === "served" || decision.action === "deferred") {
    return buildPlan({ httpStatus: 200, response: { ok: true }, event })
  }
  if (decision.action === "update") {
    return buildPlan({
      httpStatus: 200,
      response: { ok: true },
      event,
      storeAction: "update",
      update: decision.update,
      guard: guardFor(rows, decision.update),
    })
  }
  return buildPlan({
    httpStatus: 200,
    response: { ok: true },
    event,
    storeAction: "insert",
    insert: decision.insert,
    close: decision.close,
    guard: decision.close ? guardFor(rows, decision.close) : null,
  })
}

// The request id is stored, but on no active row: that request is over.
const isClosedRequest = (rows, requestId) => {
  const sameRequest = rows.filter((row) => row.request_id === requestId)
  return (
    Boolean(requestId) &&
    sameRequest.length > 0 &&
    !sameRequest.some((row) => ACTIVE_STATUSES.has(String(row.status)))
  )
}

const planChatIntake = ({ input, rows, window, now, secretOk }) => {
  const chat = input.chat
  const accepted = acceptChatRequest({
    secretOk,
    requestId: chat.requestId,
    phone: input.phone,
    briefing: chat.briefing,
    importance: chat.importance,
    conversationId: chat.conversationId,
    contactId: chat.contactId,
    existingRows: rows,
    window,
    now,
    newRequestAllowed: chat.newRequestAllowed,
  })
  if (accepted.httpStatus !== 200) {
    return buildPlan({
      httpStatus: accepted.httpStatus,
      response: accepted.body,
    })
  }
  // Checked before `accepted` is applied: its phone fallback may have picked a
  // newer request, which a late repeat must not overwrite.
  if (isClosedRequest(rows, chat.requestId)) {
    return buildPlan({
      httpStatus: 200,
      response: toRepeatResponse(accepted.body),
    })
  }
  // Without a request id there is no stable key, so the chat keeps its
  // previous behaviour and is not gated by the event table.
  const event = chat.requestId
    ? buildEvent({
        sessionId: "",
        requestId: chat.requestId,
        phone: input.phone,
        reason: CHAT_REASON,
        occurredAt: now.toISOString(),
        now,
      })
    : null
  if (accepted.insert) {
    return buildPlan({
      httpStatus: 200,
      response: accepted.body,
      event,
      storeAction: "insert",
      insert: accepted.insert,
    })
  }
  // alreadyQueued: write only when the row actually changes.
  const guard = guardFor(rows, accepted.update)
  const changed = rowVersion(accepted.update) !== guard.version
  return buildPlan({
    httpStatus: 200,
    response: accepted.body,
    event,
    storeAction: changed ? "update" : NO_WRITE,
    update: changed ? accepted.update : null,
    guard: changed ? guard : null,
    // A row matched by phone only belongs to another request id.
    repeatUpdate: changed && accepted.update.request_id === chat.requestId,
  })
}

const callWindowFor = (scheduleRows, now) => {
  const computed = nextCallWindow(indexSchedule(scheduleRows), now)
  return {
    openNow: computed.openNow,
    callFrom: toIsoMoscow(computed.callFrom),
    callUntil: toIsoMoscow(computed.callUntil),
  }
}

/**
 * Entry point of the webhook draft. `readSchedule` is lazy: only the chat path
 * reads the PVZ schedule. `secret` is the MANAGER_CALLBACK_SECRET value.
 */
const planCallbackIntake = ({ webhook, rows, readSchedule, secret, now }) => {
  const input = readCallbackInput(webhook)
  const uniqueRows = uniqueRowsById(rows)
  if (input.reason !== CHAT_REASON) {
    return planMissIntake({ input, rows: uniqueRows, now })
  }
  let window
  try {
    window = callWindowFor(readSchedule(), now)
  } catch (error) {
    return buildPlan({
      httpStatus: 503,
      response: { ok: false, error: "unavailable" },
    })
  }
  return planChatIntake({
    input,
    rows: uniqueRows,
    window,
    now,
    secretOk: bearerMatches(input.authorization, secret),
  })
}

module.exports = {
  bearerMatches,
  buildEventInsertSql,
  planCallbackIntake,
  readCallbackInput,
  sqlText,
  uniqueRowsById,
}

// Stripped together with the exports when inlined, where schedule and queue
// helpers are already in scope.
var { indexSchedule, nextCallWindow, toIsoMoscow } = require("./pvz-schedule")
var {
  ACTIVE_STATUSES,
  acceptChatRequest,
  buildEvent,
  CHAT_REASON,
  normalizePhone,
  registerMiss,
  rowVersion,
} = require("./callback-queue")
