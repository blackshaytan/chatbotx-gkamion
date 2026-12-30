#!/usr/bin/env python3
"""Build inactive n8n workflow drafts with tokens stripped."""

from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SCHEDULE_JS = (ROOT / "pvz-schedule.js").read_text(encoding="utf8")
QUEUE_JS = (ROOT / "callback-queue.js").read_text(encoding="utf8")
INTAKE_JS = (ROOT / "callback-intake.js").read_text(encoding="utf8")
REPORTS_JS = (ROOT / "novofon-reports.js").read_text(encoding="utf8")
METRICS_JS = (ROOT / "callback-metrics.js").read_text(encoding="utf8")
RECONCILE_JS = (ROOT / "callback-reconcile.js").read_text(encoding="utf8")
GUARD_JS = (ROOT / "callback-guard.js").read_text(encoding="utf8")
BACKFILL_JS = (ROOT / "callback-backfill.js").read_text(encoding="utf8")

CALLBACK_TABLE = {
    "__rl": True,
    "mode": "id",
    "value": "x06wOXN4fAjgekHO",
    "cachedResultName": "novofon_callbacks",
}
SCHEDULE_TABLE = {
    "__rl": True,
    "mode": "id",
    "value": "PvzSchedKonkov01",
    "cachedResultName": "pvz_schedule",
}


def inline(source: str) -> str:
    return source.split("module.exports")[0]


def if_true(node_id: str, name: str, expr: str, position: list[int]) -> dict:
    return {
        "parameters": {
            "conditions": {
                "options": {
                    "caseSensitive": True,
                    "leftValue": "",
                    "typeValidation": "loose",
                    "version": 2,
                },
                "conditions": [
                    {
                        "id": node_id,
                        "leftValue": expr,
                        "rightValue": True,
                        "operator": {"type": "boolean", "operation": "true"},
                    }
                ],
                "combinator": "and",
            },
            "options": {},
        },
        "id": node_id,
        "name": name,
        "type": "n8n-nodes-base.if",
        "typeVersion": 2.3,
        "position": position,
    }


def staff_task_request(node_id: str, name: str, position: list[int]) -> dict:
    return {
        "parameters": {
            "method": "POST",
            "url": "={{ $env.CHATBOTX_CALLBACK_TASK_URL }}",
            "sendHeaders": True,
            "headerParameters": {
                "parameters": [
                    {
                        "name": "Authorization",
                        "value": "={{ 'Bearer ' + $env.CHATBOTX_CALLBACK_TASK_TOKEN }}",
                    }
                ]
            },
            "sendBody": True,
            "specifyBody": "json",
            "jsonBody": "={{ { ...$json.task, assigneeUserId: $env.CHATBOTX_CALLBACK_TASK_USER_ID } }}",
            "options": {"timeout": 15000},
        },
        "id": node_id,
        "name": name,
        "type": "n8n-nodes-base.httpRequest",
        "typeVersion": 4.4,
        "position": position,
        "onError": "continueErrorOutput",
    }


ACCEPT_CODE = f"""
{inline(SCHEDULE_JS)}
{inline(QUEUE_JS)}
{inline(INTAKE_JS)}

const webhook = $('Novofon Callback Webhook').first().json;
return [{{ json: planCallbackIntake({{
  webhook,
  rows: $('Read Active Callbacks').all().map((item) => item.json),
  readSchedule: () => $('Read PVZ Schedule').all().map((item) => item.json),
  secret: String($env.MANAGER_CALLBACK_SECRET || ''),
  now: new Date(),
}}) }}];
"""

# Expression for a field of the plan the Accept Callback node produced.
ACCEPT_PLAN = "$('Accept Callback').first().json"


def plan_expr(path: str) -> str:
    return "={{ " + ACCEPT_PLAN + path + " }}"


def plan_expr_or(path: str, fallback: str) -> str:
    return "={{ " + ACCEPT_PLAN + path + " || " + fallback + " }}"

DISPATCH_CODE = f"""
{inline(SCHEDULE_JS)}
{inline(QUEUE_JS)}

const rows = $('Read Schedule').all().map((item) => item.json);
const index = indexSchedule(rows);
const now = new Date();
const pending = [...new Map($input.all().map((item) => item.json).filter((row) => row && row.id).map((row) => [row.id, row])).values()];
const verifications = [];
const other = [];
const calls = [];
// Items carry the row exactly as read: its version guards every later write.
const toTask = (row, taskReason) => ({{ json: {{ ...row, dispatch: 'task', taskReason, task: buildCallbackPayload({{ ...row, taskReason }}) }} }});
// Only marks the row: the next run sees task_pending and creates the task.
const toPending = (row, taskReason) => ({{ json: {{ ...row, dispatch: 'mark_pending', taskReason }} }});
// A phone with a call in progress gets no second call from another row.
const busyPhones = new Set(pending.filter((row) => row.status === 'calling' || row.status === 'verifying').map((row) => normalizePhone(row.phone)).filter(Boolean));
for (const row of sortQueue(pending)) {{
  if (row.status === 'done' || row.status === 'failed' || row.status === REVIEW_STATUS) {{
    const finished = parseTime(row.updatedAt || row.event_datetime);
    if (row.briefing && finished && now.getTime() - finished.getTime() > 30 * 24 * 60 * 60 * 1000) {{
      other.push({{ json: {{ ...row, dispatch: 'cleanup' }} }});
    }}
    continue;
  }}
  // A failed request stays here until ChatbotX accepts the task.
  if (row.status === 'task_pending') {{
    other.push(toTask(row, row.last_error || 'unknown'));
    continue;
  }}
  if (row.status === 'calling') {{
    const inspected = inspectCalling(row, now);
    if (inspected.action === 'task' && row.last_error !== 'calling_without_session') {{
      other.push(toPending(row, 'calling_without_session'));
    }}
    continue;
  }}
  if (row.status === 'verifying') {{
    verifications.push({{ json: {{ ...row, dispatch: 'verify' }} }});
    continue;
  }}
  if (row.status !== 'pending') continue;
  const created = parseTime(row.event_datetime);
  if (created && workingDaysBetween(index, created, now) > 2) {{
    other.push(toPending(row, 'expired'));
    continue;
  }}
  // The task does not replace the call: the same row goes on to dialing.
  if (row.call_until && new Date(row.call_until) < now && row.last_error !== 'window_missed') {{
    other.push(toTask(row, 'window_missed'));
  }}
  const notBefore = parseTime(row.next_attempt_at || row.callback_not_before);
  if (notBefore && notBefore > now) continue;
  if (!isOpenAt(index, now)) continue;
  if (busyPhones.has(normalizePhone(row.phone))) continue;
  calls.push({{ json: {{ ...row, dispatch: 'scenario' }} }});
}}
// Not limited here: Check Service applies the limits after the talk check, so a
// held request does not take the place of the next one.
return [...verifications, ...other, ...calls];
"""


RECONCILE_LIB = "\n".join(
    inline(source)
    for source in (QUEUE_JS, INTAKE_JS, REPORTS_JS, METRICS_JS, RECONCILE_JS)
)

GUARD_LIB = "\n".join((RECONCILE_LIB, inline(GUARD_JS)))

# The service check of the due work: one report read, then guarded decisions.
CHECK_SERVICE_CODE = inline(SCHEDULE_JS) + GUARD_LIB + """
let nextWindow = null;
try {
  const rows = $('Read Schedule').all().map((item) => item.json);
  const computed = nextCallWindow(indexSchedule(rows), new Date());
  nextWindow = { callFrom: computed.callFrom, callUntil: computed.callUntil };
} catch (err) {
  nextWindow = null;
}
const state = $getWorkflowStaticData('global');
const memory = { ...state.guard };
const actions = await runGuard({
  items: $input.all().map((item) => item.json),
  post: (body) => this.helpers.httpRequest({ method: 'POST', url: NOVOFON_DATA_API_URL, body, json: true, timeout: 15000 }),
  token: $env.NOVOFON_DATA_API_TOKEN,
  now: new Date(),
  nextWindow,
  // One new call per run: simultaneous calls collide on operator_busy. 0 stops dialing.
  maxNewCalls: Math.min(1, Number($env.NOVOFON_CALLBACK_MAX_PARALLEL || 1)),
  memory,
});
state.guard = memory;
return actions.map((json) => ({ json }));
"""

# The rows are read again right before the POST and the call, as the report
# read takes time and another run or the intake may have changed them.
CONFIRM_TASK_CODE = GUARD_LIB + """
const tasks = $('Check Service').all().map((item) => item.json).filter((json) => json.dispatch === 'task');
const now = new Date();
return $input.all().flatMap((item, index) => {
  const read = tasks.find((task) => String(task.id) === String(item.json.id));
  if (!read || !isStillDue({ read, fresh: item.json, now })) return [];
  // A `window_missed` request stays open: it is saved over the row as it is now,
  // which a call may have claimed. Other tasks keep the decision version.
  const json = read.taskReason === 'window_missed'
    ? { ...read, version: Number(item.json.version || 0), status: item.json.status }
    : read;
  return [{ json, pairedItem: { item: index } }];
});
"""

CONFIRM_DIAL_CODE = GUARD_LIB + """
const read = $('Check Group Ready').first().json;
const fresh = $input.first().json;
if (!isStillDue({ read, fresh, now: new Date() })) return [];
return [{ json: { ...read, version: Number(fresh.version || 0) }, pairedItem: { item: 0 } }];
"""

# The intake may merge a new miss while the call is being started, so the result
# is applied to the row read again: the call session id is never lost.
APPLY_CALL_CODE = f"""
{inline(QUEUE_JS)}
const read = $('Check Group Ready').first().json;
const response = $('Start Call').first().json;
const fresh = $input.first().json;
const row = fresh.id ? fresh : claimPending(read);
// Closed in the meantime: the started call is not cut, the row stays closed.
if (row.status !== 'calling') return [];
const started = response.result?.data?.call_session_id || response.result?.call_session_id;
const result = started
  ? {{ callSessionId: started, employeeId: read.employeeId || null }}
  : {{ error: response.error?.message || 'novofon_error', errorCode: response.error?.data?.mnemonic, errorField: response.error?.data?.field }};
const now = new Date();
const updated = applyCallResult(row, result, now);
const alertText = started ? '' : takeContractAlert($getWorkflowStaticData('global'), result, now);
return [{{ json: {{ ...updated, guardVersion: Number(row.version || 0), alertText }}, pairedItem: {{ item: 0 }} }}];
"""

# Columns a decision of Check Service writes.
GUARD_COLUMNS = (
    "status",
    "version",
    "attempts",
    "last_error",
    "next_attempt_at",
    "callback_not_before",
    "call_until",
    "employee_id",
    "closed_at",
    "closed_session_id",
    "closed_reason",
)

# The no-op update makes RETURNING give the stored boundary. The first run seeds
# it at the start of the current Moscow day, so same-day misses are recovered.
# Older history is left to the separate, approved backfill run.
RECONCILE_STATE_SQL = """INSERT INTO novofon_reconcile_state (stream, processed_until)
VALUES ('calls_report', date_trunc('day', now() AT TIME ZONE 'Europe/Moscow') AT TIME ZONE 'Europe/Moscow')
ON CONFLICT (stream) DO UPDATE SET stream = EXCLUDED.stream
RETURNING processed_until"""

# A wide margin only: the plan filters by the report interval itself.
RECONCILE_EVENTS_SQL = """SELECT event_key, status, phone, reason, session_id, request_id, occurred_at
FROM novofon_callback_events
WHERE occurred_at >= (
  SELECT processed_until FROM novofon_reconcile_state WHERE stream = 'calls_report'
) - interval '1 day'"""

RECONCILE_PLAN_CODE = RECONCILE_LIB + """
const json = (name) => $(name).all().map((item) => item.json);
return [{ json: await runReconcile({
  stateItems: json('Read Reconcile State'),
  eventItems: json('Read Reconcile Events'),
  queueItems: json('Read Reconcile Queue'),
  post: (body) => this.helpers.httpRequest({ method: 'POST', url: NOVOFON_DATA_API_URL, body, json: true, timeout: 15000 }),
  token: $env.NOVOFON_DATA_API_TOKEN,
  now: new Date(),
}) }];
"""


# Each write stage passes at least one item on, so the chain reaches its end.
def event_items_code(plan_node: str) -> str:
    return (
        f"const sqls = $('{plan_node}').first().json.eventSql || [];\n"
        "return (sqls.length ? sqls : ['SELECT 1']).map((sql) => ({ json: { sql } }));\n"
    )


def update_items_code(plan_node: str) -> str:
    return (
        f"const updates = $('{plan_node}').first().json.updates || [];\n"
        "return (updates.length ? updates : [{ skip: true }]).map((json) => ({ json }));\n"
    )


def insert_items_code(library: str, plan_node: str) -> str:
    return library + (
        f"\nconst plan = $('{plan_node}').first().json;\n"
        "return prepareRowInserts(plan, $input.all().map((item) => item.json)).map((json) => ({ json }));\n"
    )


RECONCILE_EVENT_ITEMS_CODE = event_items_code("Plan Reconcile")
RECONCILE_UPDATE_ITEMS_CODE = update_items_code("Plan Reconcile")
RECONCILE_INSERT_ITEMS_CODE = insert_items_code(RECONCILE_LIB, "Plan Reconcile")

RECONCILE_FINISH_CODE = RECONCILE_LIB + """
const state = $getWorkflowStaticData('global');
const memory = { ...state.reconcile };
const result = finishReconcile({
  plan: $('Plan Reconcile').first().json,
  eventResults: $('Write Reconcile Events').all().map((item) => item.json),
  updatedIds: $('Prepare Row Inserts').first().json.updatedIds || [],
  insertResults: $input.all().map((item) => item.json),
  memory,
  now: new Date(),
});
state.reconcile = memory;
return [{ json: result }];
"""

# Columns the reconcile may change on a row; an insert also sets the identity.
RECONCILE_UPDATE_COLUMNS = (
    "status",
    "version",
    "first_miss_at",
    "last_miss_at",
    "miss_count",
    "inbound_session_id",
    "closed_at",
    "closed_session_id",
    "closed_reason",
    "last_error",
)
RECONCILE_INSERT_COLUMNS = RECONCILE_UPDATE_COLUMNS + (
    "phone",
    "reason",
    "event_datetime",
    "callback_not_before",
    "request_id",
    "attempts",
    "briefing_at",
)


def reconcile_code(node_id: str, name: str, code: str, position: list[int]) -> dict:
    return {
        "parameters": {"mode": "runOnceForAllItems", "jsCode": code},
        "id": node_id,
        "name": name,
        "type": "n8n-nodes-base.code",
        "typeVersion": 2,
        "position": position,
        "onError": "continueRegularOutput",
    }


def reconcile_sql(node_id: str, name: str, query: str, position: list[int]) -> dict:
    return {
        "parameters": {
            "operation": "executeQuery",
            "query": query,
            "options": {"queryBatching": "independently"},
        },
        "id": node_id,
        "name": name,
        "type": "n8n-nodes-base.postgres",
        "typeVersion": 2.6,
        "position": position,
        "alwaysOutputData": True,
        "executeOnce": False,
        "onError": "continueRegularOutput",
    }


def reconcile_table(
    node_id: str, name: str, parameters: dict, position: list[int]
) -> dict:
    return {
        "parameters": {"dataTableId": CALLBACK_TABLE, **parameters},
        "id": node_id,
        "name": name,
        "type": "n8n-nodes-base.dataTable",
        "typeVersion": 1.1,
        "position": position,
        "alwaysOutputData": True,
        "onError": "continueRegularOutput",
    }


def row_columns(names: tuple[str, ...]) -> dict:
    return {
        "mappingMode": "defineBelow",
        "value": {name: "={{ $json.row." + name + " }}" for name in names},
    }


def plan_update_parameters() -> dict:
    """A planned row update. Status is matched too, in case a writer misses the version."""
    return {
        "operation": "update",
        "matchType": "allConditions",
        "filters": {
            "conditions": [
                {
                    "keyName": name,
                    "keyValue": "={{ $json.guard." + name + " }}",
                    "condition": "eq",
                }
                for name in ("id", "version", "status")
            ]
        },
        "columns": row_columns(RECONCILE_UPDATE_COLUMNS),
    }


def reconcile_nodes() -> list[dict]:
    read_queue = reconcile_table(
        "draft-reconcile-queue",
        "Read Reconcile Queue",
        {"operation": "get", "limit": 10000},
        [660, -400],
    )
    read_queue["executeOnce"] = True
    read_events = reconcile_sql(
        "draft-reconcile-events",
        "Read Reconcile Events",
        RECONCILE_EVENTS_SQL,
        [440, -400],
    )
    read_events["executeOnce"] = True
    return [
        reconcile_sql(
            "draft-reconcile-state",
            "Read Reconcile State",
            RECONCILE_STATE_SQL,
            [220, -400],
        ),
        read_events,
        read_queue,
        reconcile_code(
            "draft-reconcile-plan", "Plan Reconcile", RECONCILE_PLAN_CODE, [880, -400]
        ),
        reconcile_code(
            "draft-reconcile-event-items",
            "Prepare Event Writes",
            RECONCILE_EVENT_ITEMS_CODE,
            [1100, -400],
        ),
        reconcile_sql(
            "draft-reconcile-event-sql",
            "Write Reconcile Events",
            "={{ $json.sql }}",
            [1320, -400],
        ),
        reconcile_code(
            "draft-reconcile-update-items",
            "Prepare Row Updates",
            RECONCILE_UPDATE_ITEMS_CODE,
            [1540, -400],
        ),
        if_true(
            "draft-reconcile-has-updates",
            "Row Updates?",
            "={{ !$json.skip }}",
            [1760, -400],
        ),
        reconcile_table(
            "draft-reconcile-update",
            "Update Reconcile Rows",
            plan_update_parameters(),
            [1980, -480],
        ),
        reconcile_code(
            "draft-reconcile-insert-items",
            "Prepare Row Inserts",
            RECONCILE_INSERT_ITEMS_CODE,
            [2200, -400],
        ),
        if_true(
            "draft-reconcile-has-inserts",
            "Row Inserts?",
            "={{ !$json.skip }}",
            [2420, -400],
        ),
        reconcile_table(
            "draft-reconcile-insert",
            "Insert Reconcile Rows",
            {"columns": row_columns(RECONCILE_INSERT_COLUMNS)},
            [2640, -480],
        ),
        reconcile_code(
            "draft-reconcile-finish",
            "Finish Reconcile",
            RECONCILE_FINISH_CODE,
            [2860, -400],
        ),
        if_true(
            "draft-reconcile-can-advance",
            "Advance Boundary?",
            "={{ Boolean($json.boundarySql) }}",
            [3080, -480],
        ),
        reconcile_sql(
            "draft-reconcile-boundary",
            "Advance Boundary",
            "={{ $json.boundarySql }}",
            [3300, -480],
        ),
        if_true(
            "draft-reconcile-need-alert",
            "Reconcile Alert?",
            "={{ Boolean($json.alertText) }}",
            [3080, -300],
        ),
    ]


def read_version(item: str) -> str:
    return "Number(" + item + ".version || 0)"


def id_filters(row_id: str, **matches: str) -> dict:
    return {
        "conditions": [
            {"keyName": name, "keyValue": value, "condition": "eq"}
            for name, value in {"id": row_id, **matches}.items()
        ]
    }


def queue_update(
    node_id: str,
    name: str,
    filters: dict,
    columns: dict,
    position: list[int],
) -> dict:
    """A dispatcher write: matched by the version read, and it bumps it."""
    return {
        "parameters": {
            "operation": "update",
            "dataTableId": CALLBACK_TABLE,
            "matchType": "allConditions",
            "filters": filters,
            "columns": {"mappingMode": "defineBelow", "value": columns},
        },
        "id": node_id,
        "name": name,
        "type": "n8n-nodes-base.dataTable",
        "typeVersion": 1.1,
        "position": position,
    }


def marked_row_update(
    node_id: str, name: str, columns: dict, position: list[int]
) -> dict:
    """A write to the item's own row; a failure leaves the other rows going."""
    node = queue_update(
        node_id,
        name,
        id_filters("={{ $json.id }}", version="={{ " + read_version("$json") + " }}"),
        {**columns, "version": "={{ " + read_version("$json") + " + 1 }}"},
        position,
    )
    node["onError"] = "continueRegularOutput"
    return node


def reread_row(node_id: str, name: str, row_id: str, position: list[int]) -> dict:
    return {
        "parameters": {
            "operation": "get",
            "dataTableId": CALLBACK_TABLE,
            "matchType": "allConditions",
            "filters": id_filters(row_id),
        },
        "id": node_id,
        "name": name,
        "type": "n8n-nodes-base.dataTable",
        "typeVersion": 1.1,
        "position": position,
        "alwaysOutputData": True,
    }


def code_node(node_id: str, name: str, code: str, position: list[int]) -> dict:
    return {
        "parameters": {"mode": "runOnceForAllItems", "jsCode": code},
        "id": node_id,
        "name": name,
        "type": "n8n-nodes-base.code",
        "typeVersion": 2,
        "position": position,
    }


def to_nodes(*names: str) -> list[dict]:
    return [{"node": name, "type": "main", "index": 0} for name in names]


def reconcile_connections() -> dict:
    # Source node -> targets of each of its outputs.
    links = {
        "Read Reconcile State": [["Read Reconcile Events"]],
        "Read Reconcile Events": [["Read Reconcile Queue"]],
        "Read Reconcile Queue": [["Plan Reconcile"]],
        "Plan Reconcile": [["Prepare Event Writes"]],
        "Prepare Event Writes": [["Write Reconcile Events"]],
        "Write Reconcile Events": [["Prepare Row Updates"]],
        "Prepare Row Updates": [["Row Updates?"]],
        "Row Updates?": [["Update Reconcile Rows"], ["Prepare Row Inserts"]],
        "Update Reconcile Rows": [["Prepare Row Inserts"]],
        "Prepare Row Inserts": [["Row Inserts?"]],
        "Row Inserts?": [["Insert Reconcile Rows"], ["Finish Reconcile"]],
        "Insert Reconcile Rows": [["Finish Reconcile"]],
        # Calls and tasks start only here, once the reconcile of this run has
        # written everything: the queue is read after it.
        "Finish Reconcile": [["Advance Boundary?", "Reconcile Alert?", "Read Schedule"]],
        "Advance Boundary?": [["Advance Boundary"], []],
        "Reconcile Alert?": [["Alert Manager"], []],
    }
    return {
        source: {"main": [to_nodes(*targets) for targets in outputs]}
        for source, outputs in links.items()
    }


def webhook_workflow() -> dict:
    return {
        "name": "Novofon PVZ Callback (draft)",
        "active": False,
        "nodes": [
            {
                "parameters": {
                    "httpMethod": "POST",
                    "path": "novofon/callback-draft",
                    "responseMode": "responseNode",
                    "options": {},
                },
                "id": "draft-webhook",
                "name": "Novofon Callback Webhook",
                "type": "n8n-nodes-base.webhook",
                "typeVersion": 2.1,
                "position": [0, 96],
                "webhookId": "draft-novofon-callback",
            },
            {
                "parameters": {
                    "operation": "get",
                    "dataTableId": {
                        "__rl": True,
                        "mode": "name",
                        "value": "pvz_schedule",
                    },
                    "limit": 200,
                },
                "id": "draft-read-schedule",
                "name": "Read PVZ Schedule",
                "type": "n8n-nodes-base.dataTable",
                "typeVersion": 1.1,
                "position": [220, 0],
                "alwaysOutputData": True,
                "executeOnce": True,
            },
            {
                "parameters": {
                    "operation": "get",
                    "dataTableId": CALLBACK_TABLE,
                    "limit": 10000,
                },
                "id": "draft-read-callbacks",
                "name": "Read Active Callbacks",
                "type": "n8n-nodes-base.dataTable",
                "typeVersion": 1.1,
                "position": [220, 192],
                "alwaysOutputData": True,
                "executeOnce": True,
            },
            {
                "parameters": {
                    "mode": "runOnceForAllItems",
                    "jsCode": ACCEPT_CODE,
                },
                "id": "draft-accept",
                "name": "Accept Callback",
                "type": "n8n-nodes-base.code",
                "typeVersion": 2,
                "position": [480, 96],
            },
            # The event row is the uniqueness gate: it is written first. A
            # conflict means this webhook was already registered, so it may
            # only update a still-open request and never insert or close one.
            if_true("draft-record-event", "Record Event?", "={{ $json.recordEvent }}", [700, 96]),
            {
                "parameters": {
                    "operation": "executeQuery",
                    "query": "={{ $json.eventSql }}",
                    "options": {},
                },
                "id": "draft-record-event-sql",
                "name": "Record Event",
                "type": "n8n-nodes-base.postgres",
                "typeVersion": 2.6,
                "position": [920, 0],
                "alwaysOutputData": True,
            },
            if_true("draft-event-new", "Event New?", "={{ Boolean($json.event_key) }}", [1140, 0]),
            # A repeated chat request may still change the briefing of its own
            # open row. `repeatUpdate` is never set for a miss or for a row
            # that was matched by phone only.
            if_true(
                "draft-repeat-update",
                "Repeat Update?",
                "={{ $('Accept Callback').first().json.repeatUpdate }}",
                [1340, -160],
            ),
            {
                "parameters": {
                    "respondWith": "json",
                    "responseBody": plan_expr(".repeatResponse"),
                    "options": {
                        "responseCode": plan_expr_or(".httpStatus", "200"),
                    },
                },
                "id": "draft-respond-repeat",
                "name": "Respond Repeat",
                "type": "n8n-nodes-base.respondToWebhook",
                "typeVersion": 1.5,
                "position": [1540, -240],
            },
            if_true(
                "draft-needs-write",
                "Write Needed?",
                "={{ $('Accept Callback').first().json.storeAction !== 'none' }}",
                [1340, 96],
            ),
            if_true(
                "draft-is-update",
                "Update Existing?",
                "={{ $('Accept Callback').first().json.storeAction === 'update' }}",
                [1540, 0],
            ),
            if_true(
                "draft-has-close",
                "Close Existing?",
                "={{ Boolean($('Accept Callback').first().json.close) }}",
                [1740, 160],
            ),
            {
                "parameters": {
                    "operation": "update",
                    "dataTableId": CALLBACK_TABLE,
                    "matchType": "allConditions",
                    "filters": {
                        "conditions": [
                            {
                                "keyName": "id",
                                "keyValue": plan_expr(".guard.id"),
                                "condition": "eq",
                            },
                            {
                                "keyName": "version",
                                "keyValue": plan_expr(".guard.version"),
                                "condition": "eq",
                            },
                        ]
                    },
                    "columns": {
                        "mappingMode": "defineBelow",
                        "value": {
                            "status": plan_expr(".close.status"),
                            "version": plan_expr(".close.version"),
                            "closed_at": plan_expr_or(".close.closed_at", "''"),
                            "closed_session_id": plan_expr_or(".close.closed_session_id", "''"),
                            "closed_reason": plan_expr_or(".close.closed_reason", "''"),
                        },
                    },
                },
                "id": "draft-close",
                "name": "Close Callback",
                "type": "n8n-nodes-base.dataTable",
                "typeVersion": 1.1,
                "position": [1940, 80],
                # A version conflict must not hide the insert from the flow.
                "alwaysOutputData": True,
            },
            {
                "parameters": {
                    "dataTableId": CALLBACK_TABLE,
                    "columns": {
                        "mappingMode": "defineBelow",
                        "value": {
                            "phone": plan_expr(".insert.phone"),
                            "event_datetime": plan_expr(".insert.event_datetime"),
                            "reason": plan_expr(".insert.reason"),
                            "callback_not_before": plan_expr_or(".insert.callback_not_before", "''"),
                            "status": plan_expr(".insert.status"),
                            "request_id": plan_expr_or(".insert.request_id", "''"),
                            "briefing": plan_expr_or(".insert.briefing", "''"),
                            "importance": plan_expr_or(".insert.importance", "''"),
                            "conversation_id": plan_expr_or(".insert.conversation_id", "''"),
                            "contact_id": plan_expr_or(".insert.contact_id", "''"),
                            "attempts": plan_expr_or(".insert.attempts", "0"),
                            "call_until": plan_expr_or(".insert.call_until", "''"),
                            "briefing_at": plan_expr_or(".insert.briefing_at", "''"),
                            "version": plan_expr_or(".insert.version", "1"),
                            "first_miss_at": plan_expr_or(".insert.first_miss_at", "''"),
                            "last_miss_at": plan_expr_or(".insert.last_miss_at", "''"),
                            "miss_count": plan_expr_or(".insert.miss_count", "0"),
                            "inbound_session_id": plan_expr_or(".insert.inbound_session_id", "''"),
                        },
                    },
                },
                "id": "draft-insert",
                "name": "Insert Callback",
                "type": "n8n-nodes-base.dataTable",
                "typeVersion": 1.1,
                "position": [2140, 160],
            },
            {
                "parameters": {
                    "operation": "update",
                    "dataTableId": CALLBACK_TABLE,
                    "matchType": "allConditions",
                    "filters": {
                        "conditions": [
                            {
                                "keyName": "id",
                                "keyValue": plan_expr(".guard.id"),
                                "condition": "eq",
                            },
                            {
                                "keyName": "version",
                                "keyValue": plan_expr(".guard.version"),
                                "condition": "eq",
                            },
                        ]
                    },
                    # Status is not written: the dispatcher owns it. Only the
                    # intake fields change here, and the version is bumped.
                    "columns": {
                        "mappingMode": "defineBelow",
                        "value": {
                            "version": plan_expr(".update.version"),
                            "first_miss_at": plan_expr_or(".update.first_miss_at", "''"),
                            "last_miss_at": plan_expr_or(".update.last_miss_at", "''"),
                            "miss_count": plan_expr_or(".update.miss_count", "0"),
                            "inbound_session_id": plan_expr_or(".update.inbound_session_id", "''"),
                            "briefing": plan_expr_or(".update.briefing", "''"),
                            "importance": plan_expr_or(".update.importance", "''"),
                            "conversation_id": plan_expr_or(".update.conversation_id", "''"),
                            "contact_id": plan_expr_or(".update.contact_id", "''"),
                            "briefing_at": plan_expr_or(".update.briefing_at", "''"),
                        },
                    },
                },
                "id": "draft-update",
                "name": "Update Callback",
                "type": "n8n-nodes-base.dataTable",
                "typeVersion": 1.1,
                "position": [2140, -80],
                # A version conflict must still answer the webhook.
                "alwaysOutputData": True,
            },
            {
                "parameters": {
                    "mode": "append",
                },
                "id": "draft-merge-reads",
                "name": "Merge Reads",
                "type": "n8n-nodes-base.merge",
                "typeVersion": 3,
                "position": [360, 96],
            },
            {
                "parameters": {
                    "respondWith": "json",
                    "responseBody": plan_expr(".response"),
                    "options": {
                        "responseCode": plan_expr_or(".httpStatus", "200"),
                    },
                },
                "id": "draft-respond",
                "name": "Respond",
                "type": "n8n-nodes-base.respondToWebhook",
                "typeVersion": 1.5,
                "position": [1380, 96],
            },
        ],
        "connections": {
            "Novofon Callback Webhook": {
                "main": [[
                    {"node": "Read PVZ Schedule", "type": "main", "index": 0},
                    {"node": "Read Active Callbacks", "type": "main", "index": 0},
                ]]
            },
            "Read PVZ Schedule": {
                "main": [[{"node": "Merge Reads", "type": "main", "index": 0}]]
            },
            "Read Active Callbacks": {
                "main": [[{"node": "Merge Reads", "type": "main", "index": 1}]]
            },
            "Merge Reads": {
                "main": [[{"node": "Accept Callback", "type": "main", "index": 0}]]
            },
            "Accept Callback": {
                "main": [[{"node": "Record Event?", "type": "main", "index": 0}]]
            },
            "Record Event?": {
                "main": [
                    [{"node": "Record Event", "type": "main", "index": 0}],
                    [{"node": "Write Needed?", "type": "main", "index": 0}],
                ]
            },
            "Record Event": {
                "main": [[{"node": "Event New?", "type": "main", "index": 0}]]
            },
            "Event New?": {
                "main": [
                    [{"node": "Write Needed?", "type": "main", "index": 0}],
                    [{"node": "Repeat Update?", "type": "main", "index": 0}],
                ]
            },
            "Repeat Update?": {
                "main": [
                    [{"node": "Update Callback", "type": "main", "index": 0}],
                    [{"node": "Respond Repeat", "type": "main", "index": 0}],
                ]
            },
            "Write Needed?": {
                "main": [
                    [{"node": "Update Existing?", "type": "main", "index": 0}],
                    [{"node": "Respond", "type": "main", "index": 0}],
                ]
            },
            "Update Existing?": {
                "main": [
                    [{"node": "Update Callback", "type": "main", "index": 0}],
                    [{"node": "Close Existing?", "type": "main", "index": 0}],
                ]
            },
            "Close Existing?": {
                "main": [
                    [{"node": "Close Callback", "type": "main", "index": 0}],
                    [{"node": "Insert Callback", "type": "main", "index": 0}],
                ]
            },
            "Close Callback": {
                "main": [[{"node": "Insert Callback", "type": "main", "index": 0}]]
            },
            "Insert Callback": {
                "main": [[{"node": "Respond", "type": "main", "index": 0}]]
            },
            "Update Callback": {
                "main": [[{"node": "Respond", "type": "main", "index": 0}]]
            },
        },
        "settings": {"executionOrder": "v1"},
    }


def dispatcher_workflow() -> dict:
    return {
        "name": "Novofon Callback Dispatcher (draft)",
        "active": False,
        "nodes": [
            {
                "parameters": {
                    "content": "Draft dispatcher. Token comes from $env.NOVOFON_DATA_API_TOKEN. All callback reasons use start.scenario_call; Novofon hunts the manager group. The upper chain reconciles the queue with the calls report and never starts a call. The calls and tasks chain starts after it and checks the talks again. Every queue write is matched by the row version read.",
                    "height": 180,
                    "width": 480,
                },
                "id": "draft-note",
                "name": "Note",
                "type": "n8n-nodes-base.stickyNote",
                "typeVersion": 1,
                "position": [0, 0],
            },
            {
                "parameters": {"rule": {"interval": [{"field": "minutes"}]}},
                "id": "draft-cron",
                "name": "Every 5 Minutes",
                "type": "n8n-nodes-base.scheduleTrigger",
                "typeVersion": 1.3,
                "position": [0, 240],
            },
            {
                "parameters": {
                    "operation": "get",
                    "dataTableId": SCHEDULE_TABLE,
                    "limit": 200,
                },
                "id": "draft-read-schedule",
                "name": "Read Schedule",
                "type": "n8n-nodes-base.dataTable",
                "typeVersion": 1.1,
                "position": [220, 240],
                "alwaysOutputData": True,
                "executeOnce": True,
            },
            {
                "parameters": {
                    "operation": "get",
                    "dataTableId": CALLBACK_TABLE,
                    "limit": 10000,
                },
                "id": "draft-read-queue",
                "name": "Read Queue",
                "type": "n8n-nodes-base.dataTable",
                "typeVersion": 1.1,
                "position": [440, 240],
                "alwaysOutputData": True,
                "executeOnce": True,
            },
            code_node("draft-filter", "Select Due Work", DISPATCH_CODE, [560, 240]),
            code_node("draft-check-service", "Check Service", CHECK_SERVICE_CODE, [700, 240]),
            if_true(
                "draft-is-guard-alert",
                "Guard Alert?",
                "={{ $json.dispatch === 'alert' }}",
                [780, 80],
            ),
            if_true(
                "draft-is-row-write",
                "Row Write?",
                "={{ $json.dispatch === 'save' }}",
                [880, 240],
            ),
            queue_update(
                "draft-save-decision",
                "Save Decision",
                id_filters("={{ $json.guard.id }}", version="={{ $json.guard.version }}"),
                row_columns(GUARD_COLUMNS)["value"],
                [1100, 160],
            )
            | {"onError": "continueRegularOutput"},
            reread_row("draft-reread-task", "Reread Task Row", "={{ $json.id }}", [880, 360]),
            code_node("draft-confirm-task", "Confirm Task", CONFIRM_TASK_CODE, [990, 360]),
            if_true(
                "draft-is-task",
                "Task?",
                "={{ $json.dispatch === 'task' }}",
                [880, 420],
            ),
            if_true(
                "draft-is-cleanup",
                "Cleanup?",
                "={{ $json.dispatch === 'cleanup' }}",
                [880, 600],
            ),
            staff_task_request("draft-create-task", "Create Staff Task", [1100, 420]),
            queue_update(
                "draft-save-task",
                "Save Task Outcome",
                id_filters(
                    "={{ $('Confirm Task').item.json.id }}",
                    version="={{ " + read_version("$('Confirm Task').item.json") + " }}",
                ),
                {
                    "status": "={{ $('Confirm Task').item.json.taskReason === 'window_missed' ? $('Confirm Task').item.json.status : 'failed' }}",
                    "last_error": "={{ $('Confirm Task').item.json.taskReason || 'task' }}",
                    # A missed window is reported once, even if later errors replace last_error.
                    "call_until": "={{ $('Confirm Task').item.json.taskReason === 'window_missed' ? '' : ($('Confirm Task').item.json.call_until || '') }}",
                    "version": "={{ " + read_version("$('Confirm Task').item.json") + " + 1 }}",
                },
                [1320, 420],
            )
            | {"onError": "continueRegularOutput"},
            if_true(
                "draft-is-mark-pending",
                "Mark Pending?",
                "={{ $json.dispatch === 'mark_pending' }}",
                [880, 780],
            ),
            marked_row_update(
                "draft-mark-pending",
                "Mark Task Pending",
                {"status": "task_pending", "last_error": "={{ $json.taskReason }}"},
                [1100, 780],
            ),
            {
                "parameters": {
                    "mode": "runOnceForAllItems",
                    "jsCode": f"""
{inline(QUEUE_JS)}
return [{{ json: {{ alertText: buildTaskErrorAlert($input.all().length) }} }}];
""",
                },
                "id": "draft-task-alert",
                "name": "Build Task Alert",
                "type": "n8n-nodes-base.code",
                "typeVersion": 2,
                "position": [1320, 560],
            },
            marked_row_update(
                "draft-cleanup", "Clear Briefing", {"briefing": ""}, [1100, 600]
            ),
            {
                "parameters": {
                    "method": "POST",
                    "url": "https://dataapi-jsonrpc.novofon.ru/v2.0",
                    "sendBody": True,
                    "specifyBody": "json",
                    "jsonBody": '={{ { "jsonrpc": "2.0", "method": "get.employees", "id": "ops", "params": { "access_token": $env.NOVOFON_DATA_API_TOKEN, "limit": 1000, "fields": ["id", "status", "calls_available", "groups"] } } }}',
                    "options": {"timeout": 15000},
                },
                "id": "draft-employees",
                "name": "Get Employees",
                "type": "n8n-nodes-base.httpRequest",
                "typeVersion": 4.4,
                "position": [1100, 240],
            },
            {
                "parameters": {
                    "mode": "runOnceForEachItem",
                    "jsCode": f"""
{inline(QUEUE_JS)}
const GROUP_ID = Number($env.NOVOFON_OPERATOR_GROUP_ID || 0);
if (!GROUP_ID) {{
  throw new Error('NOVOFON_OPERATOR_GROUP_ID is not set');
}}
const item = $('Check Service').item.json;
const data = $json.result?.data;
const state = $getWorkflowStaticData('global');
if (!Array.isArray(data)) {{
  // A dead token fails here, before any call is attempted.
  const failure = $json.error?.data || {{}};
  const alertText = takeContractAlert(state, {{ errorCode: failure.mnemonic, errorField: failure.field }}, new Date());
  if (alertText) {{
    return {{ json: {{ ...item, dispatch: 'alert', alertText, employeeId: 0 }} }};
  }}
  throw new Error('get.employees failed');
}}
const members = data.filter((e) => (e.groups || []).some((g) => g.group_id === GROUP_ID));
const ready = members.filter((e) => e.status === 'available' && e.calls_available).map((e) => e.id).sort((a, b) => a - b);
if (!ready.length) {{
  if (!state.noOperatorSince) state.noOperatorSince = Date.now();
  const alert = Date.now() - Number(state.noOperatorSince) >= 30 * 60 * 1000;
  return {{ json: {{ ...item, dispatch: alert ? 'alert' : 'wait', last_error: 'no_available_operator', employeeId: 0 }} }};
}}
state.noOperatorSince = 0;
return {{ json: {{ ...item, employeeId: 0, claimed: true }} }};
"""
                },
                "id": "draft-ready",
                "name": "Check Group Ready",
                "type": "n8n-nodes-base.code",
                "typeVersion": 2,
                "position": [1320, 240],
            },
            if_true(
                "draft-operator-ready",
                "Operator Ready?",
                "={{ $json.dispatch !== 'wait' && $json.dispatch !== 'alert' }}",
                [1540, 240],
            ),
            if_true(
                "draft-need-alert",
                "Need Alert?",
                "={{ $json.dispatch === 'alert' }}",
                [1540, 400],
            ),
            {
                "parameters": {
                    "method": "POST",
                    "url": "={{ $env.CALLBACK_ALERT_URL }}",
                    "sendBody": True,
                    "specifyBody": "json",
                    "jsonBody": "={{ { text: $json.alertText || 'Очередь обратных звонков: все операторы недоступны больше 30 минут.' } }}",
                    "options": {"timeout": 10000},
                },
                "id": "draft-alert",
                "name": "Alert Manager",
                "type": "n8n-nodes-base.httpRequest",
                "typeVersion": 4.4,
                "position": [1760, 400],
                "onError": "continueRegularOutput",
            },
            reread_row("draft-reread-dial", "Reread Dial Row", "={{ $json.id }}", [1620, 160]),
            code_node("draft-confirm-dial", "Confirm Dial", CONFIRM_DIAL_CODE, [1700, 240]),
            queue_update(
                "draft-claim",
                "Claim Calling",
                id_filters(
                    "={{ $json.id }}",
                    version="={{ " + read_version("$json") + " }}",
                    status="pending",
                ),
                {
                    "status": "calling",
                    "version": "={{ " + read_version("$json") + " + 1 }}",
                },
                [1840, 240],
            ),
            if_true(
                "draft-claimed",
                "Claimed?",
                "={{ Boolean($json.id) }}",
                [1980, 240],
            ),
            {
                "parameters": {
                    "method": "POST",
                    "url": "https://callapi-jsonrpc.novofon.ru/v4.0",
                    "sendBody": True,
                    "specifyBody": "json",
                    "jsonBody": """={{ (() => { const row = $('Check Group Ready').item.json; const digits = String(row.phone || '').replace(/\\D/g, ''); const contact = digits.startsWith('8') && digits.length === 11 ? ('7' + digits.slice(1)) : digits; const briefing = String(row.briefing || (row.reason === 'client_chat_request' ? 'Обратный звонок из чата.' : 'Обратный звонок по пропущенному вызову.')); const externalId = String(row.request_id || '') || ('cb-' + row.id); return { jsonrpc: '2.0', method: 'start.scenario_call', id: 'cb-' + row.id, params: { access_token: $env.NOVOFON_DATA_API_TOKEN, scenario_id: Number($env.NOVOFON_CALLBACK_SCENARIO_ID), virtual_phone_number: $env.NOVOFON_VIRTUAL_PHONE, contact, first_call: 'employee', direction: 'out', employee_message: { type: 'tts', value: briefing }, contact_message: { type: 'tts', value: 'Здравствуйте, это магазин. Соединяем с менеджером.' }, external_id: externalId } }; })() }}""",
                    "options": {
                        "timeout": 15000,
                        "response": {
                            "response": {"neverError": True, "responseFormat": "json"}
                        },
                    },
                },
                "id": "draft-call",
                "name": "Start Call",
                "type": "n8n-nodes-base.httpRequest",
                "typeVersion": 4.4,
                "position": [2200, 240],
            },
            reread_row(
                "draft-reread-called",
                "Reread Called Row",
                "={{ $('Check Group Ready').item.json.id }}",
                [2310, 160],
            ),
            code_node("draft-apply-call", "Apply Call Result", APPLY_CALL_CODE, [2420, 240]),
            queue_update(
                "draft-save-call",
                "Save Call Result",
                id_filters("={{ $json.id }}", version="={{ $json.guardVersion }}"),
                {
                    "status": "={{ $json.status }}",
                    "version": "={{ $json.version }}",
                    "attempts": "={{ $json.attempts }}",
                    "call_session_id": "={{ $json.call_session_id || '' }}",
                    "employee_id": "={{ $json.employee_id || '' }}",
                    "last_error": "={{ $json.last_error || '' }}",
                    "next_attempt_at": "={{ $json.next_attempt_at || '' }}",
                },
                [2640, 240],
            ),
            if_true(
                "draft-contract-alert",
                "Contract Alert?",
                "={{ Boolean($json.alertText) }}",
                [2640, 420],
            ),
            *reconcile_nodes(),
        ],
        "connections": {
            **reconcile_connections(),
            "Every 5 Minutes": {"main": [to_nodes("Read Reconcile State")]},
            "Read Schedule": {"main": [to_nodes("Read Queue")]},
            "Read Queue": {"main": [to_nodes("Select Due Work")]},
            "Select Due Work": {"main": [to_nodes("Check Service")]},
            "Check Service": {"main": [to_nodes("Guard Alert?")]},
            "Guard Alert?": {
                "main": [to_nodes("Alert Manager"), to_nodes("Row Write?")]
            },
            "Row Write?": {
                "main": [to_nodes("Save Decision"), to_nodes("Task?")]
            },
            "Task?": {
                "main": [to_nodes("Reread Task Row"), to_nodes("Cleanup?")]
            },
            "Reread Task Row": {"main": [to_nodes("Confirm Task")]},
            "Confirm Task": {"main": [to_nodes("Create Staff Task")]},
            "Create Staff Task": {
                "main": [
                    [{"node": "Save Task Outcome", "type": "main", "index": 0}],
                    [{"node": "Build Task Alert", "type": "main", "index": 0}],
                ]
            },
            "Build Task Alert": {
                "main": [[{"node": "Alert Manager", "type": "main", "index": 0}]]
            },
            "Cleanup?": {
                "main": [
                    [{"node": "Clear Briefing", "type": "main", "index": 0}],
                    [{"node": "Mark Pending?", "type": "main", "index": 0}],
                ]
            },
            "Mark Pending?": {
                "main": [
                    [{"node": "Mark Task Pending", "type": "main", "index": 0}],
                    [{"node": "Get Employees", "type": "main", "index": 0}],
                ]
            },
            "Get Employees": {
                "main": [[{"node": "Check Group Ready", "type": "main", "index": 0}]]
            },
            "Check Group Ready": {
                "main": [[{"node": "Operator Ready?", "type": "main", "index": 0}]]
            },
            "Operator Ready?": {
                "main": [to_nodes("Reread Dial Row"), to_nodes("Need Alert?")]
            },
            "Reread Dial Row": {"main": [to_nodes("Confirm Dial")]},
            "Confirm Dial": {"main": [to_nodes("Claim Calling")]},
            "Need Alert?": {
                "main": [
                    [{"node": "Alert Manager", "type": "main", "index": 0}],
                    [],
                ]
            },
            "Claim Calling": {
                "main": [[{"node": "Claimed?", "type": "main", "index": 0}]]
            },
            "Claimed?": {
                "main": [
                    [{"node": "Start Call", "type": "main", "index": 0}],
                    [],
                ]
            },
            "Start Call": {"main": [to_nodes("Reread Called Row")]},
            "Reread Called Row": {"main": [to_nodes("Apply Call Result")]},
            "Apply Call Result": {
                "main": [[
                    {"node": "Save Call Result", "type": "main", "index": 0},
                    {"node": "Contract Alert?", "type": "main", "index": 0},
                ]]
            },
            "Contract Alert?": {
                "main": [
                    [{"node": "Alert Manager", "type": "main", "index": 0}],
                    [],
                ]
            },
        },
        "settings": {"executionOrder": "v1"},
    }


BACKFILL_LIB = "\n".join((inline(SCHEDULE_JS), RECONCILE_LIB, inline(BACKFILL_JS)))

BACKFILL_LAUNCH_CODE = BACKFILL_LIB + """
return [{ json: readBackfillLaunch($('Launch Parameters').first().json, new Date()) }];
"""

BACKFILL_PLAN_CODE = BACKFILL_LIB + """
const json = (name) => $(name).all().map((item) => item.json);
return [{ json: await runBackfill({
  launch: $('Check Launch').first().json,
  scheduleItems: json('Read Backfill Schedule'),
  eventItems: json('Read Backfill Events'),
  queueItems: json('Read Backfill Queue'),
  post: (body) => this.helpers.httpRequest({ method: 'POST', url: NOVOFON_DATA_API_URL, body, json: true, timeout: 15000 }),
  token: $env.NOVOFON_DATA_API_TOKEN,
  now: new Date(),
}) }];
"""

BACKFILL_RESULT_CODE = BACKFILL_LIB + """
return [{ json: finishBackfill({
  plan: $('Plan Backfill').first().json,
  eventResults: $('Write Backfill Events').all().map((item) => item.json),
  updatedIds: $('Prepare Row Inserts').first().json.updatedIds || [],
  insertResults: $input.all().map((item) => item.json),
}) }];
"""


def backfill_nodes() -> list[dict]:
    read_schedule = {
        "parameters": {
            "operation": "get",
            "dataTableId": SCHEDULE_TABLE,
            "limit": 200,
        },
        "id": "draft-backfill-schedule",
        "name": "Read Backfill Schedule",
        "type": "n8n-nodes-base.dataTable",
        "typeVersion": 1.1,
        "position": [660, 0],
        "alwaysOutputData": True,
        "executeOnce": True,
        "onError": "continueRegularOutput",
    }
    read_events = reconcile_sql(
        "draft-backfill-events",
        "Read Backfill Events",
        "={{ $('Check Launch').first().json.eventsSql }}",
        [880, 0],
    )
    read_events["executeOnce"] = True
    read_queue = reconcile_table(
        "draft-backfill-queue",
        "Read Backfill Queue",
        {"operation": "get", "limit": 10000},
        [1100, 0],
    )
    read_queue["executeOnce"] = True
    return [
        {
            "parameters": {},
            "id": "draft-backfill-trigger",
            "name": "Run Backfill",
            "type": "n8n-nodes-base.manualTrigger",
            "typeVersion": 1,
            "position": [0, 0],
        },
        # Set `from` and `till` for each run. They are empty on purpose.
        {
            "parameters": {
                "assignments": {
                    "assignments": [
                        {
                            "id": "backfill-" + name,
                            "name": name,
                            "value": value,
                            "type": "string",
                        }
                        for name, value in (
                            ("from", ""),
                            ("till", ""),
                            ("mode", "preview"),
                            ("approved", ""),
                        )
                    ]
                },
                "options": {},
            },
            "id": "draft-backfill-parameters",
            "name": "Launch Parameters",
            "type": "n8n-nodes-base.set",
            "typeVersion": 3.4,
            "position": [220, 0],
        },
        reconcile_code(
            "draft-backfill-launch", "Check Launch", BACKFILL_LAUNCH_CODE, [440, 0]
        ),
        read_schedule,
        read_events,
        read_queue,
        reconcile_code(
            "draft-backfill-plan", "Plan Backfill", BACKFILL_PLAN_CODE, [1320, 0]
        ),
        if_true(
            "draft-backfill-confirmed",
            "Write Confirmed?",
            "={{ $json.write === true }}",
            [1540, 0],
        ),
        reconcile_code(
            "draft-backfill-event-items",
            "Prepare Event Writes",
            event_items_code("Plan Backfill"),
            [1760, -80],
        ),
        reconcile_sql(
            "draft-backfill-event-sql",
            "Write Backfill Events",
            "={{ $json.sql }}",
            [1980, -80],
        ),
        reconcile_code(
            "draft-backfill-update-items",
            "Prepare Row Updates",
            update_items_code("Plan Backfill"),
            [2200, -80],
        ),
        if_true(
            "draft-backfill-has-updates",
            "Row Updates?",
            "={{ !$json.skip }}",
            [2420, -80],
        ),
        reconcile_table(
            "draft-backfill-update",
            "Update Backfill Rows",
            plan_update_parameters(),
            [2640, -160],
        ),
        reconcile_code(
            "draft-backfill-insert-items",
            "Prepare Row Inserts",
            insert_items_code(BACKFILL_LIB, "Plan Backfill"),
            [2860, -80],
        ),
        if_true(
            "draft-backfill-has-inserts",
            "Row Inserts?",
            "={{ !$json.skip }}",
            [3080, -80],
        ),
        reconcile_table(
            "draft-backfill-insert",
            "Insert Backfill Rows",
            {"columns": row_columns(RECONCILE_INSERT_COLUMNS)},
            [3300, -160],
        ),
        reconcile_code(
            "draft-backfill-result",
            "Backfill Result",
            BACKFILL_RESULT_CODE,
            [3520, -80],
        ),
    ]


def backfill_workflow() -> dict:
    # Source node -> targets of each of its outputs. A preview ends at the IF.
    links = {
        "Run Backfill": [["Launch Parameters"]],
        "Launch Parameters": [["Check Launch"]],
        "Check Launch": [["Read Backfill Schedule"]],
        "Read Backfill Schedule": [["Read Backfill Events"]],
        "Read Backfill Events": [["Read Backfill Queue"]],
        "Read Backfill Queue": [["Plan Backfill"]],
        "Plan Backfill": [["Write Confirmed?"]],
        "Write Confirmed?": [["Prepare Event Writes"], []],
        "Prepare Event Writes": [["Write Backfill Events"]],
        "Write Backfill Events": [["Prepare Row Updates"]],
        "Prepare Row Updates": [["Row Updates?"]],
        "Row Updates?": [["Update Backfill Rows"], ["Prepare Row Inserts"]],
        "Update Backfill Rows": [["Prepare Row Inserts"]],
        "Prepare Row Inserts": [["Row Inserts?"]],
        "Row Inserts?": [["Insert Backfill Rows"], ["Backfill Result"]],
        "Insert Backfill Rows": [["Backfill Result"]],
    }
    return {
        "name": "Novofon Callback Backfill (draft)",
        "active": False,
        "nodes": backfill_nodes(),
        "connections": {
            source: {"main": [to_nodes(*targets) for targets in outputs]}
            for source, outputs in links.items()
        },
        "settings": {"executionOrder": "v1"},
    }


def main() -> None:
    (ROOT / "novofon-pvz-callback.draft.json").write_text(
        json.dumps(webhook_workflow(), ensure_ascii=False, indent=2) + "\n",
        encoding="utf8",
    )
    (ROOT / "novofon-callback-dispatcher.draft.json").write_text(
        json.dumps(dispatcher_workflow(), ensure_ascii=False, indent=2) + "\n",
        encoding="utf8",
    )
    (ROOT / "novofon-callback-backfill.draft.json").write_text(
        json.dumps(backfill_workflow(), ensure_ascii=False, indent=2) + "\n",
        encoding="utf8",
    )
    print("wrote draft workflows")


if __name__ == "__main__":
    main()
