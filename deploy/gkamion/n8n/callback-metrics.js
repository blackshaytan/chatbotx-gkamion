/**
 * Anonymous counters of the PVZ callback queue, kept in workflow static data.
 * Aggregates and the age alert hold counts, ages, failure codes and statuses
 * only: no phone, no token and no task text. The short dedup window may keep
 * queue row ids and stable event keys (`novofon:<session_id>`,
 * `chat:<request_id>`). A provisional event key carries the phone, so only its
 * time part is kept as an identity.
 *
 * `observeReconcile` and `observeGuard` change the `memory` they get (the
 * reconcile or guard part of the static data) and read nothing else. The
 * oldest-age alert is the only alert here; it fires at most once an hour.
 *
 * Inline it after `callback-queue.js`, `callback-intake.js` and
 * `novofon-reports.js`, before `callback-reconcile.js`.
 */

// An open request older than this needs a look. It is longer than two working
// days, so a normal weekend wait does not fire it. Tune by observation.
const METRICS_OLDEST_ALERT_MS = 72 * 60 * 60 * 1000
const METRICS_ALERT_INTERVAL_MS = 60 * 60 * 1000
// Identities older than this are dropped: no count looks further back.
const METRICS_KEEP_MS = 2 * 24 * 60 * 60 * 1000
const METRICS_OPEN_STATUSES = new Set([
  "pending",
  "calling",
  "verifying",
  "unconfirmed",
  "task_pending",
  "review",
])

const metricTime = (value) => parseMoscowTime(value)?.getTime() ?? 0

// A provisional key is `provisional:<phone>:<ms>`: keep the stable time part.
const eventIdentity = (eventKey) => {
  const key = String(eventKey || "")
  return key.startsWith("provisional:")
    ? `provisional:${key.split(":").pop()}`
    : key
}

const emptyReconcileMetrics = () => ({
  primed: false,
  seen: { events: {}, requests: {} },
  totals: {
    cycles: 0,
    failedCycles: 0,
    newEvents: 0,
    newRequests: 0,
    restoredEvents: 0,
    closedByTalk: 0,
    restoredShare: 0,
  },
  failures: {},
  gauge: null,
  ageAlertedAt: 0,
})

const emptyGuardMetrics = () => ({
  totals: {
    cycles: 0,
    closedByTalk: 0,
    reviewed: 0,
    deferred: 0,
    retryCalls: 0,
    taskPosts: 0,
    rowErrors: 0,
  },
  failures: {},
})

const ensureMetrics = (memory, create) => {
  if (!memory.metrics) {
    memory.metrics = create()
  }
  return memory.metrics
}

// Failure codes come from a fixed set, so the keys stay bounded.
const countFailure = (failures, failure) => {
  if (failure) {
    failures[failure] = (failures[failure] || 0) + 1
  }
}

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key)

// Marks the items as seen and returns how many recent ones were not seen before.
const markSeen = (seen, items, now) => {
  const cutoff = now.getTime() - METRICS_KEEP_MS
  let fresh = 0
  for (const { id, at } of items) {
    if (!id || at < cutoff) {
      continue
    }
    if (!hasOwn(seen, id)) {
      fresh += 1
    }
    seen[id] = at
  }
  for (const id of Object.keys(seen)) {
    if (seen[id] < cutoff) {
      delete seen[id]
    }
  }
  return fresh
}

// Open requests by status, and the age of the oldest one. No ids, no phones.
const buildOpenGauge = (queue, now) => {
  const byStatus = {}
  let oldest = null
  for (const row of queue) {
    const status = String(row.status)
    if (!METRICS_OPEN_STATUSES.has(status)) {
      continue
    }
    byStatus[status] = (byStatus[status] || 0) + 1
    const createdAt = metricTime(row.first_miss_at || row.event_datetime)
    if (createdAt && (!oldest || createdAt < oldest.createdAt)) {
      oldest = { createdAt, status }
    }
  }
  const openCount = Object.values(byStatus).reduce(
    (sum, count) => sum + count,
    0,
  )
  return {
    openCount,
    byStatus,
    oldestStatus: oldest?.status || "",
    oldestAgeMs: oldest ? Math.max(0, now.getTime() - oldest.createdAt) : 0,
  }
}

/**
 * Records one reconcile cycle. `plan.observation` is absent when the queue
 * could not be read, so only the cycle and its failure are counted then. The
 * first cycle that has an observation only learns what exists and counts nothing.
 */
const observeReconcile = (memory, plan, failure, now) => {
  const metrics = ensureMetrics(memory, emptyReconcileMetrics)
  metrics.totals.cycles += 1
  if (failure) {
    metrics.totals.failedCycles += 1
    countFailure(metrics.failures, failure)
  }
  const observation = plan.observation
  if (!observation) {
    return
  }
  const newEvents = markSeen(metrics.seen.events, observation.events, now)
  const newRequests = markSeen(metrics.seen.requests, observation.requests, now)
  markSeen(metrics.seen.events, observation.writtenEvents, now)
  if (metrics.primed) {
    metrics.totals.newEvents += newEvents
    metrics.totals.newRequests += newRequests
    metrics.totals.restoredEvents += observation.restoredEvents
    metrics.totals.closedByTalk += observation.closedByTalk
  }
  metrics.primed = true
  const incoming = metrics.totals.newEvents + metrics.totals.restoredEvents
  metrics.totals.restoredShare = incoming
    ? Number((metrics.totals.restoredEvents / incoming).toFixed(3))
    : 0
  metrics.gauge = { ...observation.gauge, observedAt: now.toISOString() }
}

// `counts` comes from `planGuard`: verdicts, retried calls and task posts.
const observeGuard = (memory, counts, failure, rowErrors) => {
  const metrics = ensureMetrics(memory, emptyGuardMetrics)
  const { totals } = metrics
  totals.cycles += 1
  totals.closedByTalk += counts.close
  totals.reviewed += counts.review
  totals.deferred += counts.defer
  totals.retryCalls += counts.retryCalls
  totals.taskPosts += counts.taskPosts
  totals.rowErrors += rowErrors
  countFailure(metrics.failures, failure)
}

// The alert text at most once an hour, otherwise an empty string.
const takeOldestAgeAlert = (memory, plan, now) => {
  const gauge = plan.observation?.gauge
  if (!gauge || gauge.oldestAgeMs <= METRICS_OLDEST_ALERT_MS) {
    return ""
  }
  const metrics = ensureMetrics(memory, emptyReconcileMetrics)
  if (
    now.getTime() - Number(metrics.ageAlertedAt || 0) <
    METRICS_ALERT_INTERVAL_MS
  ) {
    return ""
  }
  metrics.ageAlertedAt = now.getTime()
  const hours = Math.round(METRICS_OLDEST_ALERT_MS / (60 * 60 * 1000))
  return `Очередь обратных звонков: самая старая открытая заявка (статус ${gauge.oldestStatus}) ждёт больше ${hours} ч. Открытых заявок: ${gauge.openCount}. Телефоны и номера заявок в оповещении не указаны.`
}

module.exports = {
  buildOpenGauge,
  eventIdentity,
  markSeen,
  metricTime,
  observeGuard,
  observeReconcile,
  takeOldestAgeAlert,
}

// Stripped together with the exports when inlined, where all are in scope.
var { parseMoscowTime } = require("./callback-queue")
