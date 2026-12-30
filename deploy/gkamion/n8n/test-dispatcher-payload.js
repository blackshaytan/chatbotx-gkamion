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

// 4. Schedule table is addressed by id, as in the live dispatcher.
const findNode = (name) => workflow.nodes.find((node) => node.name === name)
const targets = (name, output = 0) =>
  (workflow.connections[name]?.main?.[output] || []).map((link) => link.node)

const readSchedule = findNode("Read Schedule")
assert.deepEqual(readSchedule.parameters, {
  operation: "get",
  dataTableId: {
    __rl: true,
    mode: "id",
    value: "PvzSchedKonkov01",
    cachedResultName: "pvz_schedule",
  },
  limit: 200,
})
assert.equal(readSchedule.alwaysOutputData, true)
assert.equal(readSchedule.executeOnce, true)

// 5. One shared task branch; failed rows are only saved on the failing run.
assert.equal(findNode("Build Failed Task"), undefined)
assert.equal(findNode("Create Failed Task"), undefined)
assert.equal(findNode("Save Verify"), undefined)
assert.deepEqual(targets("Row Write?", 0), ["Save Decision"])
assert.deepEqual(targets("Save Decision"), [])
assert.deepEqual(targets("Save Call Result"), [])
assert.deepEqual(targets("Save Task Outcome"), [])

const createTask = findNode("Create Staff Task")
assert.equal(createTask.onError, "continueErrorOutput")
assert.equal(createTask.parameters.url, "={{ $env.CHATBOTX_CALLBACK_TASK_URL }}")
assert.deepEqual(targets("Create Staff Task", 0), ["Save Task Outcome"])
// An API error writes nothing: the row keeps its status and is retried.
assert.deepEqual(targets("Create Staff Task", 1), ["Build Task Alert"])
assert.deepEqual(targets("Build Task Alert"), ["Alert Manager"])
assert.deepEqual(targets("Cleanup?", 1), ["Mark Pending?"])
assert.deepEqual(targets("Mark Pending?", 0), ["Mark Task Pending"])
assert.deepEqual(targets("Mark Pending?", 1), ["Get Employees"])
assert.deepEqual(targets("Mark Task Pending"), [])

// 6. Select Due Work sends the createCallback payload and repeats it until saved.
const scheduleRows = require("./pvz-schedule.seed.json")
const selectDueWork = (rows) => {
  const $ = (nodeName) => {
    assert.equal(nodeName, "Read Schedule")
    return { all: () => scheduleRows.map((json) => ({ json })) }
  }
  const $input = { all: () => rows.map((json) => ({ json })) }
  const run = new Function(
    "$",
    "$input",
    "$env",
    "$getWorkflowStaticData",
    findNode("Select Due Work").parameters.jsCode,
  )
  return run($, $input, {}, () => ({})).map((item) => item.json)
}
const tasksOf = (rows) =>
  selectDueWork(rows).filter((item) => item.dispatch === "task")

const pendingRow = {
  id: 401,
  status: "task_pending",
  reason: "after_hours",
  last_error: "max_attempts",
  phone: "+70000000006",
  event_datetime: "2026-12-25T10:00:00+03:00",
  attempts: 3,
}
const firstRun = selectDueWork([pendingRow])
assert.equal(firstRun.length, 1)
assert.equal(firstRun[0].dispatch, "task")
assert.equal(firstRun[0].status, "task_pending")
assert.deepEqual(firstRun[0].task, {
  externalRequestId: "novofon-callback:401",
  phone: "+70000000006",
  reason: "max_attempts",
  requestType: "after_hours",
  requestedAt: "2026-12-25T07:00:00.000Z",
  attempts: 3,
  contactId: undefined,
  conversationId: undefined,
})
// Nothing was saved after an API error, so the next run sends the same request.
assert.deepEqual(selectDueWork([pendingRow]), firstRun)

const missedRow = {
  id: 402,
  status: "pending",
  reason: "client_chat_request",
  phone: "+70000000007",
  event_datetime: new Date().toISOString(),
  call_until: "2000-01-01T00:00:00.000Z",
  attempts: 1,
}
const [missedTask] = tasksOf([missedRow])
assert.equal(missedTask.task.reason, "window_missed")
const [exhaustedTask] = tasksOf([
  {
    ...missedRow,
    status: "task_pending",
    last_error: "max_attempts",
    attempts: 3,
  },
])
assert.equal(exhaustedTask.task.reason, "max_attempts")
assert.equal(missedTask.task.externalRequestId, "novofon-callback:402")
assert.equal(
  exhaustedTask.task.externalRequestId,
  missedTask.task.externalRequestId,
)

// A missed window is not saved on API error, so the next run repeats the task.
assert.deepEqual(tasksOf([missedRow]), [missedTask])

// expired and calling_without_session: first run only marks, next run posts.
const evaluateForItem = (expression, item) =>
  new Function("$json", `return (${expression.slice(3, -2)});`)(item)
const isMarkPending =
  findNode("Mark Pending?").parameters.conditions.conditions[0].leftValue
const markColumns = findNode("Mark Task Pending").parameters.columns.value
assert.equal(markColumns.status, "task_pending")

const terminalRows = {
  expired: {
    ...missedRow,
    id: 403,
    event_datetime: "2026-01-12T10:00:00+03:00",
    call_until: "",
  },
  calling_without_session: {
    id: 404,
    status: "calling",
    reason: "operators_no_answer",
    phone: "+70000000008",
    event_datetime: "2026-01-12T10:00:00+03:00",
  },
}
for (const [cause, row] of Object.entries(terminalRows)) {
  const detected = selectDueWork([row])
  assert.equal(detected.length, 1, cause)
  assert.equal(detected[0].dispatch, "mark_pending", cause)
  assert.equal(detected[0].task, undefined, cause)
  assert.equal(evaluateForItem(isMarkPending, detected[0]), true, cause)

  const saved = {
    ...row,
    status: markColumns.status,
    last_error: evaluateForItem(markColumns.last_error, detected[0]),
  }
  const next = selectDueWork([saved])
  assert.equal(next.length, 1, cause)
  assert.equal(next[0].dispatch, "task", cause)
  assert.equal(next[0].task.reason, cause)
  assert.equal(next[0].task.externalRequestId, `novofon-callback:${row.id}`)
  assert.equal(evaluateForItem(isMarkPending, next[0]), false, cause)
}

// 7. Request body: the row payload plus the assignee from env.
const taskBody = new Function(
  "$json",
  "$env",
  `return (${createTask.parameters.jsonBody.slice(3, -2)});`,
)(firstRun[0], { CHATBOTX_CALLBACK_TASK_USER_ID: "user-1" })
assert.deepEqual(taskBody, { ...firstRun[0].task, assigneeUserId: "user-1" })

// 8. Row updates after the API answer.
const evaluateForRow = (expression, row) =>
  new Function("$", `return (${expression.slice(3, -2)});`)(() => ({
    item: { json: row },
  }))

const savedColumns = findNode("Save Task Outcome").parameters.columns.value
assert.equal(evaluateForRow(savedColumns.status, firstRun[0]), "failed")
assert.equal(evaluateForRow(savedColumns.last_error, firstRun[0]), "max_attempts")
assert.equal(evaluateForRow(savedColumns.status, missedTask), "pending")

// 9. The API error alert never repeats the phone from the item or the error.
const alertItems = [
  { json: { ...firstRun[0], error: "rejected +70000000006" } },
]
const [alert] = new Function(
  "$input",
  findNode("Build Task Alert").parameters.jsCode,
)({ all: () => alertItems })
assert.ok(alert.json.alertText.includes("заявок: 1"))
assert.equal(/\+?7\d{10}/.test(alert.json.alertText), false)
assert.deepEqual(Object.keys(alert.json), ["alertText"])

// 10. isStillDue and window_missed in both execution orders, plus race guards.
const { isStillDue } = require("./callback-guard")
const testNow = new Date("2026-12-25T11:00:00+03:00")

// Order 1: Task executes first, then scenario call
const readForTask = {
  id: 501,
  dispatch: "task",
  taskReason: "window_missed",
  status: "pending",
  version: 1,
  attempts: 1,
  phone: "+70000000021",
  event_datetime: "2026-12-25T10:00:00+03:00",
  last_error: "initial_error",
}
const readForCall = {
  id: 501,
  dispatch: "scenario",
  status: "pending",
  version: 1,
  attempts: 1,
  phone: "+70000000021",
  event_datetime: "2026-12-25T10:00:00+03:00",
  last_error: "initial_error",
}

// 10a. Task runs first: row is still pending, version 1
assert.equal(isStillDue({ read: readForTask, fresh: readForTask, now: testNow }), true)

// Task completes and saves outcome: version becomes 2, last_error becomes window_missed, status stays pending
const freshAfterTask = {
  ...readForCall,
  version: 2,
  last_error: "window_missed",
}
// Scenario call runs second: versionStep is 1, isMissedTaskSaved is true -> still due!
assert.equal(isStillDue({ read: readForCall, fresh: freshAfterTask, now: testNow }), true)

// 10b. Order 2: Call executes first, then task
// Call runs first: row is still pending, version 1 -> still due!
assert.equal(isStillDue({ read: readForCall, fresh: readForCall, now: testNow }), true)

// Call claims the row: status becomes "calling", version becomes 2
const freshAfterCall = {
  ...readForTask,
  status: "calling",
  version: 2,
}
// Task runs second: status is "calling" which is in ACTIVE_STATUSES -> still due!
assert.equal(isStillDue({ read: readForTask, fresh: freshAfterCall, now: testNow }), true)

// 10c. Race condition: new client appeal arrived while report was read
const freshWithNewAppeal = {
  ...readForCall,
  last_miss_at: "2026-12-25T10:55:00+03:00",
}
assert.equal(isStillDue({ read: readForCall, fresh: freshWithNewAppeal, now: testNow }), false)
assert.equal(isStillDue({ read: readForTask, fresh: freshWithNewAppeal, now: testNow }), false)

// 10d. Race condition: row was closed in the meantime (e.g. customer called and talked)
const freshClosed = {
  ...readForCall,
  status: "done",
  closed_reason: "inbound_talk",
  version: 2,
}
assert.equal(isStillDue({ read: readForCall, fresh: freshClosed, now: testNow }), false)
assert.equal(isStillDue({ read: readForTask, fresh: freshClosed, now: testNow }), false)

// 10e. Race condition: attempts changed or row postponed
const freshAttemptsChanged = {
  ...readForCall,
  attempts: 2,
}
assert.equal(isStillDue({ read: readForCall, fresh: freshAttemptsChanged, now: testNow }), false)

const freshPostponed = {
  ...readForCall,
  next_attempt_at: "2026-12-25T12:00:00+03:00",
}
assert.equal(isStillDue({ read: readForCall, fresh: freshPostponed, now: testNow }), false)

console.log("dispatcher-payload tests passed")
