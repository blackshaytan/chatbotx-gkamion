/**
 * Shared pickup-point schedule for Novofon callback workflows.
 * Times are Moscow wall clock. A missing table is a hard failure: callers
 * must not invent hours.
 */

const MOSCOW_OFFSET_MS = 3 * 60 * 60 * 1000
const MIN_REMAINING_MS = 30 * 60 * 1000
const MAX_DAYS = 400
const DEFAULT_PVZ_ID = "konkovo"

const pad = (value) => String(value).padStart(2, "0")

const moscowParts = (date) => {
  const shifted = new Date(date.getTime() + MOSCOW_OFFSET_MS)
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    weekday: shifted.getUTCDay(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    second: shifted.getUTCSeconds(),
  }
}

const moscowDateKey = (date) => {
  const parts = moscowParts(date)
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`
}

const moscowAt = (dateKey, hm) => {
  const [year, month, day] = dateKey.split("-").map(Number)
  const [hour, minute] = String(hm).split(":").map(Number)
  return new Date(
    Date.UTC(year, month - 1, day, hour, minute, 0) - MOSCOW_OFFSET_MS,
  )
}

const addMoscowDays = (dateKey, days) => {
  const start = moscowAt(dateKey, "00:00")
  return moscowDateKey(new Date(start.getTime() + days * 24 * 60 * 60 * 1000))
}

const HM_RE = /^(\d{1,2}):(\d{2})$/

const parseHm = (value) => {
  const match = String(value || "").match(HM_RE)
  if (!match) {
    return null
  }
  return `${pad(Number(match[1]))}:${match[2]}`
}

const truthyClosed = (value) =>
  value === true || value === "true" || value === 1 || value === "1"

/**
 * @param {Array<Record<string, unknown>>} rows
 * @param {string} [pvzId]
 */
const indexSchedule = (rows, pvzId = DEFAULT_PVZ_ID) => {
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error("pvz_schedule is empty")
  }
  const weekly = new Map()
  const special = new Map()
  for (const row of rows) {
    if (String(row.pvz_id || DEFAULT_PVZ_ID) !== pvzId) {
      continue
    }
    const date = row.date ? String(row.date).slice(0, 10) : ""
    const closed = truthyClosed(row.closed)
    const openFrom = parseHm(row.open_from)
    const openUntil = parseHm(row.open_until)
    const window =
      closed || !openFrom || !openUntil ? null : [openFrom, openUntil]
    if (date) {
      special.set(date, window)
      continue
    }
    const weekday = Number(row.weekday)
    if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) {
      throw new Error("pvz_schedule weekly row is missing weekday")
    }
    weekly.set(weekday, window)
  }
  if (weekly.size === 0) {
    throw new Error("pvz_schedule has no weekly rows")
  }
  return { weekly, special }
}

const workingDaysBetween = (index, from, to) => {
  let count = 0
  let key = moscowDateKey(from)
  const end = moscowDateKey(to)
  while (key < end) {
    key = addMoscowDays(key, 1)
    if (windowForDate(index, key)) {
      count += 1
    }
  }
  return count
}

const windowForDate = (index, dateKey) => {
  if (index.special.has(dateKey)) {
    return index.special.get(dateKey)
  }
  const weekday = moscowParts(moscowAt(dateKey, "12:00")).weekday
  if (!index.weekly.has(weekday)) {
    return null
  }
  return index.weekly.get(weekday)
}

const isOpenAt = (index, now) => {
  const dateKey = moscowDateKey(now)
  const window = windowForDate(index, dateKey)
  if (!window) {
    return false
  }
  const start = moscowAt(dateKey, window[0])
  const end = moscowAt(dateKey, window[1])
  return now >= start && now < end
}

/**
 * Next moment a call may start. If fewer than 30 minutes remain before close,
 * the call moves to the next working window.
 */
const nextCallWindow = (index, now) => {
  const requestedAt = now
  let cursor = now
  let dateKey = moscowDateKey(cursor)
  for (let i = 0; i < MAX_DAYS; i += 1) {
    const window = windowForDate(index, dateKey)
    if (window) {
      const start = moscowAt(dateKey, window[0])
      const end = moscowAt(dateKey, window[1])
      const candidate = cursor > start ? cursor : start
      if (
        candidate < end &&
        end.getTime() - candidate.getTime() >= MIN_REMAINING_MS
      ) {
        return {
          openNow: isOpenAt(index, requestedAt),
          callFrom: candidate,
          callUntil: end,
        }
      }
    }
    dateKey = addMoscowDays(dateKey, 1)
    cursor = moscowAt(dateKey, "00:00")
  }
  throw new Error("No working window found in pvz_schedule")
}

const toIsoMoscow = (date) => {
  const parts = moscowParts(date)
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}T${pad(parts.hour)}:${pad(parts.minute)}:${pad(parts.second)}+03:00`
}

const DEFAULT_SCHEDULE_ROWS = [
  {
    pvz_id: "konkovo",
    weekday: 1,
    closed: false,
    open_from: "10:00",
    open_until: "19:00",
  },
  {
    pvz_id: "konkovo",
    weekday: 2,
    closed: false,
    open_from: "10:00",
    open_until: "19:00",
  },
  {
    pvz_id: "konkovo",
    weekday: 3,
    closed: false,
    open_from: "10:00",
    open_until: "19:00",
  },
  {
    pvz_id: "konkovo",
    weekday: 4,
    closed: false,
    open_from: "10:00",
    open_until: "19:00",
  },
  {
    pvz_id: "konkovo",
    weekday: 5,
    closed: false,
    open_from: "10:00",
    open_until: "19:00",
  },
  {
    pvz_id: "konkovo",
    weekday: 6,
    closed: false,
    open_from: "12:00",
    open_until: "16:00",
  },
  {
    pvz_id: "konkovo",
    weekday: 0,
    closed: true,
    open_from: "",
    open_until: "",
  },
  { pvz_id: "konkovo", date: "2026-12-31", closed: true },
  { pvz_id: "konkovo", date: "2027-01-01", closed: true },
  { pvz_id: "konkovo", date: "2027-01-02", closed: true },
  { pvz_id: "konkovo", date: "2027-01-03", closed: true },
  { pvz_id: "konkovo", date: "2027-01-04", closed: true },
  {
    pvz_id: "konkovo",
    date: "2027-01-05",
    closed: false,
    open_from: "12:00",
    open_until: "16:00",
  },
  {
    pvz_id: "konkovo",
    date: "2027-01-06",
    closed: false,
    open_from: "12:00",
    open_until: "16:00",
  },
  { pvz_id: "konkovo", date: "2027-01-07", closed: true },
  {
    pvz_id: "konkovo",
    date: "2027-01-08",
    closed: false,
    open_from: "12:00",
    open_until: "16:00",
  },
  { pvz_id: "konkovo", date: "2027-01-09", closed: true },
  { pvz_id: "konkovo", date: "2027-01-10", closed: true },
]

module.exports = {
  DEFAULT_PVZ_ID,
  DEFAULT_SCHEDULE_ROWS,
  indexSchedule,
  isOpenAt,
  moscowDateKey,
  moscowAt,
  nextCallWindow,
  toIsoMoscow,
  windowForDate,
  workingDaysBetween,
}
