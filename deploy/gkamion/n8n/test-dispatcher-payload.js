const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")

const workflowPath = path.join(
  __dirname,
  "novofon-callback-dispatcher.draft.json",
)
const workflow = JSON.parse(fs.readFileSync(workflowPath, "utf8"))

const startCallNode = (workflow.nodes || []).find(
  (node) => node.name === "Start Call",
)
assert.ok(startCallNode, "Start Call node not found in dispatcher draft")

const rawExpr = startCallNode.parameters?.jsonBody
assert.ok(
  typeof rawExpr === "string" && rawExpr.length > 0,
  "Start Call jsonBody is missing or empty",
)

let expr = rawExpr.trim()
if (expr.startsWith("={{")) {
  expr = expr.slice(3)
}
if (expr.endsWith("}}")) {
  expr = expr.slice(0, -2)
}
expr = expr.trim()

const evaluateStartCall = ({ row, env = {}, json = {} }) => {
  const $ = (nodeName) => {
    if (nodeName === "Check Group Ready") {
      return { item: { json: row } }
    }
    throw new Error(`Unexpected node lookup in $: ${nodeName}`)
  }
  const $env = {
    NOVOFON_DATA_API_TOKEN: "fictional_test_token",
    NOVOFON_CALLBACK_SCENARIO_ID: "118756",
    NOVOFON_VIRTUAL_PHONE: "74950000000",
    ...env,
  }
  const $json = { ...json }

  const runner = new Function("$", "$env", "$json", `return (${expr});`)
  return runner($, $env, $json)
}

const assertScenarioPayload = (payload, { id, contact, briefing, externalId }) => {
  assert.equal(payload.jsonrpc, "2.0")
  assert.equal(payload.method, "start.scenario_call")
  assert.equal(payload.id, `cb-${id}`)
  assert.equal(payload.params.access_token, "fictional_test_token")
  assert.equal(payload.params.virtual_phone_number, "74950000000")
  assert.equal(payload.params.contact, contact)
  assert.equal(payload.params.scenario_id, 118756)
  assert.equal(typeof payload.params.scenario_id, "number")
  assert.equal(payload.params.first_call, "employee")
  assert.equal(payload.params.direction, "out")
  assert.equal(payload.params.external_id, externalId)
  assert.equal("employee" in payload.params, false)
  assert.equal(typeof payload.params.employee_message, "object")
  assert.notEqual(payload.params.employee_message, null)
  assert.deepEqual(payload.params.employee_message, {
    type: "tts",
    value: briefing,
  })
  assert.equal(typeof payload.params.contact_message, "object")
  assert.notEqual(payload.params.contact_message, null)
  assert.deepEqual(payload.params.contact_message, {
    type: "tts",
    value: "Здравствуйте, это магазин. Соединяем с менеджером.",
  })
}

// 1. Legacy reasons (after_hours, operators_no_answer) now use the same scenario
//    as chat: manager first, TTS briefing, no n8n-chosen employee id.
const legacyAfterHours = evaluateStartCall({
  row: {
    id: 101,
    phone: "+70000000001",
    reason: "after_hours",
    dispatch: "scenario",
    employeeId: 42,
  },
})
assertScenarioPayload(legacyAfterHours, {
  id: 101,
  contact: "70000000001",
  briefing: "Обратный звонок по пропущенному вызову.",
  externalId: "cb-101",
})

const legacyOperators = evaluateStartCall({
  row: {
    id: 102,
    phone: "+70000000002",
    reason: "operators_no_answer",
    dispatch: "scenario",
    employeeId: "77",
  },
})
assertScenarioPayload(legacyOperators, {
  id: 102,
  contact: "70000000002",
  briefing: "Обратный звонок по пропущенному вызову.",
  externalId: "cb-102",
})

// Explicit first_call env must not revive start.employee_call.
const legacyIgnoresFirstCallEnv = evaluateStartCall({
  row: {
    id: 103,
    phone: "+70000000003",
    reason: "after_hours",
    dispatch: "scenario",
    employeeId: 10,
  },
  env: {
    NOVOFON_CALLBACK_FIRST_CALL: "contact",
  },
})
assert.equal(legacyIgnoresFirstCallEnv.method, "start.scenario_call")
assert.equal(legacyIgnoresFirstCallEnv.params.first_call, "employee")

// 2. Chat (client_chat_request) keeps request_id and its own briefing.
const chatPayload = evaluateStartCall({
  row: {
    id: 201,
    request_id: "req-chat-001",
    phone: "+70000000004",
    reason: "client_chat_request",
    dispatch: "scenario",
    briefing: "Вопрос по заказу из чата.",
  },
})
assertScenarioPayload(chatPayload, {
  id: 201,
  contact: "70000000004",
  briefing: "Вопрос по заказу из чата.",
  externalId: "req-chat-001",
})

const chatDefaultBriefing = evaluateStartCall({
  row: {
    id: 202,
    request_id: "req-chat-002",
    phone: "+70000000005",
    reason: "client_chat_request",
    dispatch: "scenario",
  },
})
assert.deepEqual(chatDefaultBriefing.params.employee_message, {
  type: "tts",
  value: "Обратный звонок из чата.",
})
assert.equal(chatDefaultBriefing.params.external_id, "req-chat-002")

// 3. Phone normalization: 8XXXXXXXXXX becomes 7XXXXXXXXXX
const phone8Digits = evaluateStartCall({
  row: {
    id: 301,
    phone: "80000000000",
    reason: "after_hours",
    dispatch: "scenario",
  },
})
assert.equal(phone8Digits.params.contact, "70000000000")
assert.equal(phone8Digits.method, "start.scenario_call")

const phone8Formatted = evaluateStartCall({
  row: {
    id: 302,
    phone: "8 (000) 123-45-67",
    reason: "after_hours",
    dispatch: "scenario",
  },
})
assert.equal(phone8Formatted.params.contact, "70001234567")

const phonePlus7 = evaluateStartCall({
  row: {
    id: 303,
    phone: "+7 (000) 987-65-43",
    reason: "client_chat_request",
    dispatch: "scenario",
    request_id: "req-chat-003",
  },
})
assert.equal(phonePlus7.params.contact, "70009876543")

console.log("dispatcher-payload tests passed")
