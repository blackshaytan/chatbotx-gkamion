#!/usr/bin/env python3
"""Build inactive n8n workflow drafts with tokens stripped."""

from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SCHEDULE_JS = (ROOT / "pvz-schedule.js").read_text(encoding="utf8")
QUEUE_JS = (ROOT / "callback-queue.js").read_text(encoding="utf8")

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

const webhook = $('Novofon Callback Webhook').first().json;
const headers = webhook.headers || {{}};
const body = webhook.body || webhook;
const query = webhook.query || {{}};
const reason = String(body.reason || query.reason || webhook.reason || '');
const rawPhone = String(body.phone || query.phone || webhook.phone || '');
const phoneDigits = rawPhone.replace(/\\D/g, '');
const phone = phoneDigits.startsWith('8') && phoneDigits.length === 11 ? ('7' + phoneDigits.slice(1)) : phoneDigits;
const auth = String(headers.authorization || headers.Authorization || '');
const secret = String($env.MANAGER_CALLBACK_SECRET || '');
const secretOk = Boolean(secret) && auth === ('Bearer ' + secret);

if (reason !== 'client_chat_request') {{
  const allowed = reason === 'after_hours' || reason === 'operators_no_answer';
  if (!allowed || !phone) {{
    return [{{ json: {{ httpStatus: 400, response: {{ ok: false, error: 'phone and reason (after_hours|operators_no_answer) are required' }}, store: false }} }}];
  }}
  return [{{ json: {{
    passthrough: true,
    store: true,
    storeAction: 'insert',
    httpStatus: 200,
    insert: {{
      phone,
      event_datetime: body.datetime || webhook.datetime || new Date().toISOString(),
      reason,
      callback_not_before: body.callback_not_before || query.callback_not_before || '',
      status: 'pending',
    }},
    response: {{ ok: true }},
  }} }}];
}}

let window;
try {{
  const rows = $('Read PVZ Schedule').all().map((item) => item.json);
  const index = indexSchedule(rows);
  const computed = nextCallWindow(index, new Date());
  window = {{
    openNow: computed.openNow,
    callFrom: toIsoMoscow(computed.callFrom),
    callUntil: toIsoMoscow(computed.callUntil),
  }};
}} catch (err) {{
  return [{{ json: {{ httpStatus: 503, response: {{ ok: false, error: 'unavailable' }}, store: false }} }}];
}}

const accepted = acceptChatRequest({{
  secretOk,
  requestId: String(body.request_id || ''),
  phone,
  briefing: String(body.briefing || ''),
  importance: String(body.importance || 'normal'),
  conversationId: String(body.conversation_id || ''),
  contactId: String(body.contact_id || ''),
  existingRows: [...new Map($('Read Active Callbacks').all().map((item) => item.json).filter((row) => row && row.id).map((row) => [row.id, row])).values()],
  window,
  now: new Date(),
  newRequestAllowed: body.new_request_allowed !== false && body.new_request_allowed !== 'false',
}});
const storeAction = accepted.update ? 'update' : accepted.insert ? 'insert' : 'none';
return [{{ json: {{ ...accepted, store: accepted.httpStatus === 200 && storeAction !== 'none', storeAction, response: accepted.body }} }}];
"""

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
const toTask = (row, taskReason) => ({{ json: {{ ...row, dispatch: 'task', taskReason, task: buildCallbackPayload({{ ...row, taskReason }}) }} }});
// Only marks the row: the next run sees task_pending and creates the task.
const toPending = (row, taskReason) => ({{ json: {{ ...row, dispatch: 'mark_pending', taskReason }} }});
let openQueue = 0;
for (const row of sortQueue(pending)) {{
  if (row.status === 'done' || row.status === 'failed') {{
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
  if (ACTIVE_STATUSES.has(String(row.status))) openQueue += 1;
  if (row.status === 'calling') {{
    const inspected = inspectCalling(row, now);
    if (inspected.action === 'task' && row.last_error !== 'calling_without_session') {{
      other.push(toPending(inspected.row, 'calling_without_session'));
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
  if (row.call_until && new Date(row.call_until) < now && row.last_error !== 'window_missed') {{
    other.push(toTask(row, 'window_missed'));
  }}
  const notBefore = parseTime(row.next_attempt_at || row.callback_not_before);
  if (notBefore && notBefore > now) continue;
  if (!isOpenAt(index, now)) continue;
  calls.push({{ json: {{ ...row, dispatch: 'scenario' }} }});
}}
const state = $getWorkflowStaticData('global');
if (openQueue > 0 && isOpenAt(index, now)) {{
  // availability is decided later; keep a timestamp only when a previous run saw nobody ready
}}
// One new call per run: simultaneous calls collide on operator_busy. 0 stops dialing.
const newCalls = Math.min(1, Number($env.NOVOFON_CALLBACK_MAX_PARALLEL || 1));
return [...verifications, ...other.slice(0, 10), ...calls.slice(0, newCalls)];
"""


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
            if_true("draft-should-store", "Should Store?", "={{ $json.store }}", [700, 96]),
            if_true(
                "draft-is-update",
                "Update Existing?",
                "={{ $json.storeAction === 'update' }}",
                [920, 0],
            ),
            {
                "parameters": {
                    "dataTableId": CALLBACK_TABLE,
                    "columns": {
                        "mappingMode": "defineBelow",
                        "value": {
                            "phone": "={{ $json.insert.phone }}",
                            "event_datetime": "={{ $json.insert.event_datetime }}",
                            "reason": "={{ $json.insert.reason }}",
                            "callback_not_before": "={{ $json.insert.callback_not_before }}",
                            "status": "={{ $json.insert.status }}",
                            "request_id": "={{ $json.insert.request_id || '' }}",
                            "briefing": "={{ $json.insert.briefing || '' }}",
                            "importance": "={{ $json.insert.importance || '' }}",
                            "conversation_id": "={{ $json.insert.conversation_id || '' }}",
                            "contact_id": "={{ $json.insert.contact_id || '' }}",
                            "attempts": "={{ $json.insert.attempts || 0 }}",
                            "call_until": "={{ $json.insert.call_until || '' }}",
                        },
                    },
                },
                "id": "draft-insert",
                "name": "Insert Callback",
                "type": "n8n-nodes-base.dataTable",
                "typeVersion": 1.1,
                "position": [1140, 80],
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
                                "keyValue": "={{ $json.update.id }}",
                                "condition": "eq",
                            }
                        ]
                    },
                    "columns": {
                        "mappingMode": "defineBelow",
                        "value": {
                            "briefing": "={{ $json.update.briefing || '' }}",
                            "importance": "={{ $json.update.importance || '' }}",
                            "conversation_id": "={{ $json.update.conversation_id || '' }}",
                            "contact_id": "={{ $json.update.contact_id || '' }}",
                        },
                    },
                },
                "id": "draft-update",
                "name": "Update Callback",
                "type": "n8n-nodes-base.dataTable",
                "typeVersion": 1.1,
                "position": [1140, -80],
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
                    "responseBody": "={{ $('Accept Callback').item.json.response }}",
                    "options": {
                        "responseCode": "={{ $('Accept Callback').item.json.httpStatus || 200 }}"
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
                "main": [[{"node": "Should Store?", "type": "main", "index": 0}]]
            },
            "Should Store?": {
                "main": [
                    [{"node": "Update Existing?", "type": "main", "index": 0}],
                    [{"node": "Respond", "type": "main", "index": 0}],
                ]
            },
            "Update Existing?": {
                "main": [
                    [{"node": "Update Callback", "type": "main", "index": 0}],
                    [{"node": "Insert Callback", "type": "main", "index": 0}],
                ]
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
                    "content": "Draft dispatcher. Token comes from $env.NOVOFON_DATA_API_TOKEN. All callback reasons use start.scenario_call; Novofon hunts the manager group.",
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
            {
                "parameters": {"mode": "append"},
                "id": "draft-merge-queue",
                "name": "Merge Queue Reads",
                "type": "n8n-nodes-base.merge",
                "typeVersion": 3,
                "position": [560, 240],
            },
            {
                "parameters": {
                    "mode": "runOnceForAllItems",
                    "jsCode": DISPATCH_CODE,
                },
                "id": "draft-filter",
                "name": "Select Due Work",
                "type": "n8n-nodes-base.code",
                "typeVersion": 2,
                "position": [660, 240],
            },
            if_true(
                "draft-is-verify",
                "Verify?",
                "={{ $json.dispatch === 'verify' }}",
                [880, 240],
            ),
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
            {
                "parameters": {
                    "method": "POST",
                    "url": "https://dataapi-jsonrpc.novofon.ru/v2.0",
                    "sendBody": True,
                    "specifyBody": "json",
                    "jsonBody": """={{ (() => { const pad = (n) => String(n).padStart(2, '0'); const fmt = (d) => { const msk = new Date(d.getTime() + 3 * 60 * 60 * 1000); return msk.getUTCFullYear() + '-' + pad(msk.getUTCMonth() + 1) + '-' + pad(msk.getUTCDate()) + ' ' + pad(msk.getUTCHours()) + ':' + pad(msk.getUTCMinutes()) + ':' + pad(msk.getUTCSeconds()); }; const till = new Date(Date.now() + 2 * 60 * 1000); const from = new Date(Date.now() - 6 * 60 * 60 * 1000); return { jsonrpc: '2.0', method: 'get.calls_report', id: 'rep-' + $json.id, params: { access_token: $env.NOVOFON_DATA_API_TOKEN, date_from: fmt(from), date_till: fmt(till), include_ongoing_calls: true, limit: 200, fields: ['id', 'start_time', 'finish_time', 'finish_reason', 'is_lost', 'talk_duration', 'wait_duration', 'employees', 'scenario_id', 'call_api_external_id', 'first_answered_employee_id', 'first_talked_employee_id', 'last_answered_employee_id'] } }; })() }}""",
                    "options": {"timeout": 15000},
                },
                "id": "draft-report",
                "name": "Get Calls Report",
                "type": "n8n-nodes-base.httpRequest",
                "typeVersion": 4.4,
                "position": [1100, 160],
            },
            {
                "parameters": {
                    "mode": "runOnceForEachItem",
                    "jsCode": f"""
{inline(SCHEDULE_JS)}
{inline(QUEUE_JS)}
const row = $('Select Due Work').item.json;
const reports = $json.result?.data || $json.result || [];
const report = matchReport(reports, row);
let nextWindow = null;
try {{
  const index = indexSchedule($('Read Schedule').all().map((item) => item.json));
  const computed = nextCallWindow(index, new Date());
  nextWindow = {{ callFrom: computed.callFrom, callUntil: computed.callUntil }};
}} catch (err) {{
  nextWindow = null;
}}
const updated = verifyCall(row, report, new Date(), nextWindow);
return {{ json: updated }};
"""
                },
                "id": "draft-apply-verify",
                "name": "Apply Verify",
                "type": "n8n-nodes-base.code",
                "typeVersion": 2,
                "position": [1320, 160],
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
                                "keyValue": "={{ $json.id }}",
                                "condition": "eq",
                            }
                        ]
                    },
                    "columns": {
                        "mappingMode": "defineBelow",
                        "value": {
                            "status": "={{ $json.status }}",
                            "employee_id": "={{ $json.employee_id || '' }}",
                            "last_error": "={{ $json.last_error || '' }}",
                            "next_attempt_at": "={{ $json.next_attempt_at || '' }}",
                            "callback_not_before": "={{ $json.callback_not_before || '' }}",
                            "call_until": "={{ $json.call_until || '' }}",
                        },
                    },
                },
                "id": "draft-save-verify",
                "name": "Save Verify",
                "type": "n8n-nodes-base.dataTable",
                "typeVersion": 1.1,
                "position": [1540, 160],
            },
            staff_task_request("draft-create-task", "Create Staff Task", [1100, 420]),
            {
                "parameters": {
                    "operation": "update",
                    "dataTableId": CALLBACK_TABLE,
                    "matchType": "allConditions",
                    "filters": {
                        "conditions": [
                            {
                                "keyName": "id",
                                "keyValue": "={{ $('Select Due Work').item.json.id }}",
                                "condition": "eq",
                            }
                        ]
                    },
                    "columns": {
                        "mappingMode": "defineBelow",
                        "value": {
                            "status": "={{ $('Select Due Work').item.json.taskReason === 'window_missed' ? $('Select Due Work').item.json.status : 'failed' }}",
                            "last_error": "={{ $('Select Due Work').item.json.taskReason || 'task' }}",
                            # A missed window is reported once, even if later errors replace last_error.
                            "call_until": "={{ $('Select Due Work').item.json.taskReason === 'window_missed' ? '' : ($('Select Due Work').item.json.call_until || '') }}",
                        },
                    },
                },
                "id": "draft-save-task",
                "name": "Save Task Outcome",
                "type": "n8n-nodes-base.dataTable",
                "typeVersion": 1.1,
                "position": [1320, 420],
            },
            if_true(
                "draft-is-mark-pending",
                "Mark Pending?",
                "={{ $json.dispatch === 'mark_pending' }}",
                [880, 780],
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
                                "keyValue": "={{ $json.id }}",
                                "condition": "eq",
                            }
                        ]
                    },
                    "columns": {
                        "mappingMode": "defineBelow",
                        "value": {
                            "status": "task_pending",
                            "last_error": "={{ $json.taskReason }}",
                        },
                    },
                },
                "id": "draft-mark-pending",
                "name": "Mark Task Pending",
                "type": "n8n-nodes-base.dataTable",
                "typeVersion": 1.1,
                "position": [1100, 780],
            },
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
            {
                "parameters": {
                    "operation": "update",
                    "dataTableId": CALLBACK_TABLE,
                    "matchType": "allConditions",
                    "filters": {
                        "conditions": [
                            {
                                "keyName": "id",
                                "keyValue": "={{ $json.id }}",
                                "condition": "eq",
                            }
                        ]
                    },
                    "columns": {
                        "mappingMode": "defineBelow",
                        "value": {"briefing": ""},
                    },
                },
                "id": "draft-cleanup",
                "name": "Clear Briefing",
                "type": "n8n-nodes-base.dataTable",
                "typeVersion": 1.1,
                "position": [1100, 600],
            },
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
const item = $('Select Due Work').item.json;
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
            {
                "parameters": {
                    "operation": "update",
                    "dataTableId": CALLBACK_TABLE,
                    "matchType": "allConditions",
                    "filters": {
                        "conditions": [
                            {
                                "keyName": "id",
                                "keyValue": "={{ $json.id }}",
                                "condition": "eq",
                            },
                            {
                                "keyName": "status",
                                "keyValue": "pending",
                                "condition": "eq",
                            },
                        ]
                    },
                    "columns": {
                        "mappingMode": "defineBelow",
                        "value": {"status": "calling"},
                    },
                },
                "id": "draft-claim",
                "name": "Claim Calling",
                "type": "n8n-nodes-base.dataTable",
                "typeVersion": 1.1,
                "position": [1760, 240],
            },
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
            {
                "parameters": {
                    "mode": "runOnceForEachItem",
                    "jsCode": f"""
{inline(QUEUE_JS)}
const started = $json.result?.data?.call_session_id || $json.result?.call_session_id;
const row = $('Check Group Ready').item.json;
const result = started
  ? {{ callSessionId: started, employeeId: row.employeeId || null }}
  : {{ error: $json.error?.message || 'novofon_error', errorCode: $json.error?.data?.mnemonic, errorField: $json.error?.data?.field }};
const now = new Date();
const updated = applyCallResult(row, result, now);
const alertText = started ? '' : takeContractAlert($getWorkflowStaticData('global'), result, now);
return {{ json: {{ ...updated, alertText }} }};
"""
                },
                "id": "draft-apply-call",
                "name": "Apply Call Result",
                "type": "n8n-nodes-base.code",
                "typeVersion": 2,
                "position": [2420, 240],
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
                                "keyValue": "={{ $json.id }}",
                                "condition": "eq",
                            }
                        ]
                    },
                    "columns": {
                        "mappingMode": "defineBelow",
                        "value": {
                            "status": "={{ $json.status }}",
                            "attempts": "={{ $json.attempts }}",
                            "call_session_id": "={{ $json.call_session_id || '' }}",
                            "employee_id": "={{ $json.employee_id || '' }}",
                            "last_error": "={{ $json.last_error || '' }}",
                            "next_attempt_at": "={{ $json.next_attempt_at || '' }}",
                        },
                    },
                },
                "id": "draft-save-call",
                "name": "Save Call Result",
                "type": "n8n-nodes-base.dataTable",
                "typeVersion": 1.1,
                "position": [2640, 240],
            },
            if_true(
                "draft-contract-alert",
                "Contract Alert?",
                "={{ Boolean($json.alertText) }}",
                [2640, 420],
            ),
        ],
        "connections": {
            "Every 5 Minutes": {
                "main": [[
                    {"node": "Read Schedule", "type": "main", "index": 0},
                    {"node": "Read Queue", "type": "main", "index": 0},
                ]]
            },
            "Read Schedule": {
                "main": [[{"node": "Merge Queue Reads", "type": "main", "index": 0}]]
            },
            "Read Queue": {
                "main": [[{"node": "Merge Queue Reads", "type": "main", "index": 1}]]
            },
            "Merge Queue Reads": {
                "main": [[{"node": "Select Due Work", "type": "main", "index": 0}]]
            },
            "Select Due Work": {
                "main": [[{"node": "Verify?", "type": "main", "index": 0}]]
            },
            "Verify?": {
                "main": [
                    [{"node": "Get Calls Report", "type": "main", "index": 0}],
                    [{"node": "Task?", "type": "main", "index": 0}],
                ]
            },
            "Get Calls Report": {
                "main": [[{"node": "Apply Verify", "type": "main", "index": 0}]]
            },
            "Apply Verify": {
                "main": [[{"node": "Save Verify", "type": "main", "index": 0}]]
            },
            "Task?": {
                "main": [
                    [{"node": "Create Staff Task", "type": "main", "index": 0}],
                    [{"node": "Cleanup?", "type": "main", "index": 0}],
                ]
            },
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
                "main": [
                    [{"node": "Claim Calling", "type": "main", "index": 0}],
                    [{"node": "Need Alert?", "type": "main", "index": 0}],
                ]
            },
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
            "Start Call": {
                "main": [[{"node": "Apply Call Result", "type": "main", "index": 0}]]
            },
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


def main() -> None:
    (ROOT / "novofon-pvz-callback.draft.json").write_text(
        json.dumps(webhook_workflow(), ensure_ascii=False, indent=2) + "\n",
        encoding="utf8",
    )
    (ROOT / "novofon-callback-dispatcher.draft.json").write_text(
        json.dumps(dispatcher_workflow(), ensure_ascii=False, indent=2) + "\n",
        encoding="utf8",
    )
    print("wrote draft workflows")


if __name__ == "__main__":
    main()
