/**
 * Last check before the PVZ callback dispatcher dials, expires a request or
 * creates its task. `runGuard` reads the calls report through the injected
 * `post` and turns the due work into guarded row writes plus the actions that
 * are still allowed. It writes nothing itself and starts no call.
 *
 * Inline it after `callback-queue.js`, `callback-intake.js`,
 * `novofon-reports.js` and `callback-reconcile.js`.
 */

// Shorter than the cron interval, so the next run picks the request up again.
const GUARD_RETRY_MS = 4 * 60 * 1000
// Covers a call that was already going on when the client appealed.
const GUARD_REPORT_MARGIN_MS = 2 * 60 * 60 * 1000
// An older request is not proven by one report read: staff checks it.
const GUARD_MAX_LOOKBACK_MS = 30 * 24 * 60 * 60 * 1000
const GUARD_CLOCK_SKEW_MS = 2 * 60 * 1000
const GUARD_MAX_TASKS = 10
const GUARD_MAX_CLEANUPS = 10
// Only these may get a next check time: a write to a `calling` row would reset
// its stale timer, and `verifying` keeps its report deadline there.
const GUARD_DEFERRABLE_STATUSES = new Set(["pending", "task_pending"])

const GUARD_TEXT_COLUMNS = [
  "status",
  "last_error",
  "next_attempt_at",
  "callback_not_before",
  "call_until",
  "employee_id",
  "closed_at",
  "closed_session_id",
  "closed_reason",
]

// A write of `next`, accepted only while the row still has the version read.
const toRowWrite = (read, next) => ({
  dispatch: "save",
  guard: { id: read.id, version: rowVersion(read) },
  row: {
    ...Object.fromEntries(
      GUARD_TEXT_COLUMNS.map((name) => [name, next[name] || ""]),
    ),
    attempts: Number(next.attempts || 0),
    version: rowVersion(next),
  },
})

// The earliest moment the report must cover for these rows.
const guardReportFrom = (rows, now) => {
  const starts = rows.flatMap((row) => {
    const appeal = parseMoscowTime(lastAppealAt(row))?.getTime()
    // While `verifying`, the deadline tells when the call was started.
    const deadline =
      row.status === "verifying"
        ? parseTime(row.next_attempt_at)?.getTime()
        : null
    return [appeal, deadline && deadline - VERIFY_DEADLINE_MS].filter(Boolean)
  })
  const earliest = Math.min(now.getTime(), ...starts)
  return new Date(
    Math.max(
      earliest - GUARD_REPORT_MARGIN_MS,
      now.getTime() - GUARD_MAX_LOOKBACK_MS,
    ),
  )
}

// Why no report can show whether this request was served, or an empty string.
const findHistoryProblem = (row, now) => {
  if (!normalizePhone(row.phone)) {
    return "no_phone"
  }
  const appeal = lastAppealAt(row)
  if (!appeal) {
    return "no_request_time"
  }
  return now.getTime() - Date.parse(appeal) > GUARD_MAX_LOOKBACK_MS
    ? "history_too_old"
    : ""
}

const holdForReview = (row, reason) =>
  changeRequest(row, {
    status: REVIEW_STATUS,
    last_error: `review:${reason}`,
  })

// Sets the next check time. No attempt is used.
const deferRequest = (row, now) => {
  const retryAt = now.getTime() + GUARD_RETRY_MS
  const notBefore = parseTime(row.next_attempt_at || row.callback_not_before)
  if (
    !GUARD_DEFERRABLE_STATUSES.has(String(row.status)) ||
    (notBefore && notBefore.getTime() >= retryAt)
  ) {
    return row
  }
  return changeRequest(row, {
    next_attempt_at: new Date(retryAt).toISOString(),
  })
}

/**
 * `close`, `review` and `defer` carry the changed row. `verify` leaves the
 * request to `verifyCall`. Only `pass` allows a call, an expiry or a task.
 */
const judgeRequest = ({ row, calls, incomplete, now }) => {
  const phone = normalizePhone(row.phone)
  const samePhone = phone ? calls.filter((call) => call.phone === phone) : []
  const isVerifying = row.status === "verifying"
  // Calls come oldest first. The row's own attempt is left to `verifyCall`.
  const talk = samePhone
    .filter(
      (call) =>
        call.kind === "talk" &&
        !(isVerifying && call.sessionId === String(row.call_session_id)),
    )
    .at(-1)
  const closed =
    talk &&
    closeRequest({
      row,
      expectedVersion: rowVersion(row),
      closedAt: talk.talkAt,
      sessionId: talk.sessionId,
      reason: talk.reason,
    })
  if (closed) {
    return { action: "close", next: closed }
  }
  if (isVerifying) {
    return { action: "verify" }
  }
  const problem = findHistoryProblem(row, now)
  if (problem) {
    return {
      action: "review",
      reason: problem,
      next: holdForReview(row, problem),
    }
  }
  if (
    incomplete ||
    samePhone.some((call) => call.reason === "call_in_progress")
  ) {
    return { action: "defer", next: deferRequest(row, now) }
  }
  const appealAt = Date.parse(lastAppealAt(row))
  const doubt = samePhone.find(
    (call) =>
      mayBeTalk(call) &&
      (!call.occurredAt || Date.parse(call.occurredAt) >= appealAt),
  )
  return doubt
    ? {
        action: "review",
        reason: doubt.reason,
        next: holdForReview(row, doubt.reason),
      }
    : { action: "pass" }
}

/**
 * `items` is the due work: rows marked `verify`, `task`, `mark_pending`,
 * `scenario` or `cleanup`. One row may come both as a task and as a call.
 * A row that fails to be judged is skipped and does not stop the others.
 */
const planGuard = ({ items, report, now, nextWindow, maxNewCalls }) => {
  const calls = classifyReport(report.rows, now)
  const writes = []
  const reviews = []
  const failedIds = []
  const allowed = new Map()
  // Verdicts that keep a request from a call or a task, once per row.
  const counts = { close: 0, review: 0, defer: 0 }

  const addWrite = (read, next) => {
    if (rowVersion(next) !== rowVersion(read)) {
      writes.push(toRowWrite(read, next))
    }
  }

  // True when the actions of this row may go on.
  const decide = (row) => {
    const verdict = judgeRequest({
      row,
      calls,
      incomplete: report.incomplete,
      now,
    })
    if (verdict.action === "pass") {
      return true
    }
    if (verdict.action === "verify") {
      const match = matchReport(report.rows, row)
      // A missing row of an incomplete report proves nothing.
      if (match || !report.incomplete) {
        addWrite(row, verifyCall(row, match, now, nextWindow))
      }
      return false
    }
    if (verdict.action === "review") {
      reviews.push({ id: row.id, reason: verdict.reason })
    }
    // Only close, review and defer are left here.
    counts[verdict.action] += 1
    addWrite(row, verdict.next)
    return false
  }

  const passed = items.filter((item) => {
    if (item.dispatch === "cleanup") {
      return true
    }
    const key = String(item.id)
    if (!allowed.has(key)) {
      try {
        allowed.set(key, decide(item))
      } catch {
        // The error text may carry client data: keep only the row id.
        allowed.set(key, false)
        failedIds.push(item.id)
      }
    }
    return allowed.get(key)
  })

  const pick = (dispatch) => passed.filter((item) => item.dispatch === dispatch)
  // Least recently touched first: tasks the API keeps rejecting do not starve
  // the rest.
  const touchedAt = (row) => parseTime(row.updatedAt)?.getTime() ?? 0
  const tasks = pick("task").sort(
    (left, right) => touchedAt(left) - touchedAt(right),
  )

  const dueTasks = tasks.slice(0, GUARD_MAX_TASKS)
  const dueCalls = pick("scenario").slice(0, Math.max(0, maxNewCalls))

  return {
    actions: [
      ...writes,
      ...pick("cleanup").slice(0, GUARD_MAX_CLEANUPS),
      ...pick("mark_pending"),
      ...dueTasks,
      ...dueCalls,
    ],
    reviews,
    failedIds,
    counts: {
      ...counts,
      // A call of a request that already had attempts is a retry.
      retryCalls: dueCalls.filter((call) => Number(call.attempts || 0) > 0)
        .length,
      taskPosts: dueTasks.length,
    },
  }
}

// Codes and row ids only: no phones and no API error texts.
const describeGuardFailure = (failure) =>
  `Очередь обратных звонков: перед дозвоном и задачами не удаётся проверить разговоры больше 30 минут, причина ${failure}. Заявки ждут, попытки не расходуются.`

const buildReviewAlert = (reviews) => {
  if (reviews.length === 0) {
    return ""
  }
  const list = reviews
    .map((review) => `№ ${review.id} (${review.reason})`)
    .join(", ")
  return `Очередь обратных звонков: нужна проверка сотрудником: ${list}. Автоматически не звоним и задачу не создаём.`
}

// `memory` is the guard part of the workflow static data and is changed.
const runGuard = async ({
  items,
  post,
  token,
  now,
  nextWindow,
  maxNewCalls,
  memory,
}) => {
  const checked = items.filter((item) => item.dispatch !== "cleanup")
  let report = { rows: [], incomplete: false, reason: "" }
  if (checked.length > 0) {
    report = token
      ? await loadCallReport({
          post,
          token,
          from: guardReportFrom(checked, now),
          till: new Date(now.getTime() + GUARD_CLOCK_SKEW_MS),
        })
      : { rows: [], incomplete: true, reason: "token_missing" }
  }
  const plan = planGuard({ items, report, now, nextWindow, maxNewCalls })
  let failure = plan.failedIds.length > 0 ? "row_error" : ""
  if (report.incomplete) {
    failure = `report_${report.reason}`
  }
  observeGuard(memory, plan.counts, failure, plan.failedIds.length)
  const alertText = [
    takeReconcileAlert(memory, failure, now, describeGuardFailure),
    buildReviewAlert(plan.reviews),
  ]
    .filter(Boolean)
    .join("\n")
  return alertText
    ? [{ dispatch: "alert", alertText }, ...plan.actions]
    : plan.actions
}

/**
 * Compares the row read again right before a call or a task POST with the one
 * the decision was made on (`read.dispatch` is `scenario` or `task`). A
 * `window_missed` task and a call of one row may run in either order.
 */
const isStillDue = ({ read, fresh, now }) => {
  if (!fresh?.id || lastAppealAt(fresh) !== lastAppealAt(read)) {
    return false
  }
  // Its request stays open for dialing, so a call claim may move the version.
  if (read.dispatch === "task" && read.taskReason === "window_missed") {
    return ACTIVE_STATUSES.has(String(fresh.status))
  }
  const versionStep = rowVersion(fresh) - rowVersion(read)
  if (read.dispatch === "task") {
    return versionStep === 0 && fresh.status === "task_pending"
  }
  // A call accepts one other write: the save of its `window_missed` task. A row
  // that had the mark already at the decision gets no such save.
  const isMissedTaskSaved =
    versionStep === 1 &&
    fresh.last_error === "window_missed" &&
    read.last_error !== "window_missed"
  if (versionStep !== 0 && !isMissedTaskSaved) {
    return false
  }
  const notBefore = parseTime(
    fresh.next_attempt_at || fresh.callback_not_before,
  )
  return (
    fresh.status === "pending" &&
    Number(fresh.attempts || 0) === Number(read.attempts || 0) &&
    !(notBefore && notBefore > now)
  )
}

module.exports = {
  isStillDue,
  planGuard,
  runGuard,
}

// Stripped together with the exports when inlined, where all are in scope.
var {
  ACTIVE_STATUSES,
  REVIEW_STATUS,
  VERIFY_DEADLINE_MS,
  changeRequest,
  closeRequest,
  lastAppealAt,
  matchReport,
  normalizePhone,
  parseMoscowTime,
  parseTime,
  rowVersion,
  verifyCall,
} = require("./callback-queue")
var { classifyReport, mayBeTalk } = require("./novofon-reports")
var { loadCallReport, takeReconcileAlert } = require("./callback-reconcile")
var { observeGuard } = require("./callback-metrics")
