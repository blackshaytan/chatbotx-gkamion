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

// 1. Legacy reasons (after_hours, operators_no_answer):
// - method start.employee_call
// - no employee_message field
// - first_call is contact when env unset
// - employee.id is a number
const legacyAfterHours = evaluateStartCall({
  row: {
    id: 101,
    phone: "+70000000001",
    reason: "after_hours",
    dispatch: "legacy",
    employeeId: 42,
  },
})

assert.equal(legacyAfterHours.jsonrpc, "2.0")
assert.equal(legacyAfterHours.method, "start.employee_call")
assert.equal(legacyAfterHours.id, "cb-101")
assert.equal(legacyAfterHours.params.access_token, "fictional_test_token")
assert.equal(legacyAfterHours.params.virtual_phone_number, "74950000000")
assert.equal(legacyAfterHours.params.contact, "70000000001")
assert.equal(legacyAfterHours.params.first_call, "contact")
assert.equal(typeof legacyAfterHours.params.employee.id, "number")
assert.equal(legacyAfterHours.params.employee.id, 42)
assert.equal("employee_message" in legacyAfterHours.params, false)
assert.equal(legacyAfterHours.params.employee_message, undefined)

// Legacy with string employeeId: converted to number
const legacyOperators = evaluateStartCall({
  row: {
    id: 102,
    phone: "+70000000002",
    reason: "operators_no_answer",
    dispatch: "legacy",
    employeeId: "77",
  },
})
assert.equal(legacyOperators.method, "start.employee_call")
assert.equal(typeof legacyOperators.params.employee.id, "number")
assert.equal(legacyOperators.params.employee.id, 77)
assert.equal("employee_message" in legacyOperators.params, false)

// Legacy with explicit first_call env setting
const legacyCustomFirstCall = evaluateStartCall({
  row: {
    id: 103,
    phone: "+70000000003",
    reason: "after_hours",
    dispatch: "legacy",
    employeeId: 10,
  },
  env: {
    NOVOFON_CALLBACK_FIRST_CALL: "employee",
  },
})
assert.equal(legacyCustomFirstCall.params.first_call, "employee")

// 2. Chat (client_chat_request):
// - method start.scenario_call
// - both employee_message and contact_message are objects { type: 'tts', value }
// - external_id present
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

assert.equal(chatPayload.jsonrpc, "2.0")
assert.equal(chatPayload.method, "start.scenario_call")
assert.equal(chatPayload.id, "cb-201")
assert.equal(chatPayload.params.access_token, "fictional_test_token")
assert.equal(chatPayload.params.virtual_phone_number, "74950000000")
assert.equal(chatPayload.params.contact, "70000000004")
assert.equal(chatPayload.params.scenario_id, 118756)
assert.equal(typeof chatPayload.params.scenario_id, "number")
assert.equal(chatPayload.params.first_call, "employee")
assert.equal(chatPayload.params.direction, "out")
assert.equal(chatPayload.params.external_id, "req-chat-001")
assert.equal(typeof chatPayload.params.employee_message, "object")
assert.notEqual(chatPayload.params.employee_message, null)
assert.deepEqual(chatPayload.params.employee_message, {
  type: "tts",
  value: "Вопрос по заказу из чата.",
})
assert.equal(typeof chatPayload.params.contact_message, "object")
assert.notEqual(chatPayload.params.contact_message, null)
assert.deepEqual(chatPayload.params.contact_message, {
  type: "tts",
  value: "Здравствуйте, это магазин. Соединяем с менеджером.",
})

// Chat default briefing when omitted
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

// 3. Phone normalization: 8XXXXXXXXXX becomes 7XXXXXXXXXX
const phone8Digits = evaluateStartCall({
  row: {
    id: 301,
    phone: "80000000000",
    reason: "after_hours",
    dispatch: "legacy",
    employeeId: 1,
  },
})
assert.equal(phone8Digits.params.contact, "70000000000")

const phone8Formatted = evaluateStartCall({
  row: {
    id: 302,
    phone: "8 (000) 123-45-67",
    reason: "after_hours",
    dispatch: "legacy",
    employeeId: 1,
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
