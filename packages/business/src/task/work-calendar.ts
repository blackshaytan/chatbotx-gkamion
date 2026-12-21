import { formatInTimeZone, fromZonedTime } from "date-fns-tz"
import { z } from "zod"

const minuteMs = 60_000
const minute = z.int().min(0).max(1440)
const shift = z.tuple([minute, minute]).refine(([start, end]) => start < end)
const week = z
  .array(shift.nullable())
  .length(7)
  .refine((days) => days.some(Boolean))
const limits = {
  warningMinutes: z.int().positive(),
  responseMinutes: z.int().positive(),
}
const ordered = (value: { warningMinutes: number; responseMinutes: number }) =>
  value.warningMinutes < value.responseMinutes

export const taskScheduleSchema = z
  .object({
    managerWeek: week,
    supervisorWeek: week,
    ...limits,
  })
  .refine(ordered, { path: ["warningMinutes"] })

export type TaskSchedule = z.infer<typeof taskScheduleSchema>
export type WorkCalendar = {
  timezone: string
  week: readonly (readonly [number, number] | null)[]
}

const defaultLimits = { warningMinutes: 60, responseMinutes: 120 }
const responseLimits = z.object(limits).refine(ordered)

export const defaultTaskSchedule = (): TaskSchedule => {
  const weekdays = (end: number) =>
    Array.from({ length: 5 }, (): [number, number] => [540, end])
  return {
    supervisorWeek: [null, ...weekdays(1080), null],
    managerWeek: [null, ...weekdays(1140), [660, 960]],
    ...defaultLimits,
  }
}

const validateCalendar = (calendar: WorkCalendar) => {
  if (
    !calendar.timezone ||
    calendar.timezone.startsWith("+") ||
    calendar.timezone.startsWith("-")
  ) {
    throw new RangeError("Expected an IANA timezone")
  }
  new Intl.DateTimeFormat("en", {
    timeZone: calendar.timezone,
  }).resolvedOptions()
  week.parse(calendar.week)
}

export const taskCalendar = (
  role: "manager" | "supervisor",
  timezone: string,
  schedule = defaultTaskSchedule(),
): WorkCalendar => {
  const calendar = { timezone, week: schedule[`${role}Week`] }
  validateCalendar(calendar)
  return calendar
}

// Advance the local date, not the UTC instant: a shift may cross a DST change.
function* shifts(from: Date, calendar: WorkCalendar) {
  validateCalendar(calendar)
  const { timezone, week: days } = calendar
  const local = formatInTimeZone(from, timezone, "yyyy-MM-dd")
  const day = new Date(`${local}T00:00:00Z`)
  const boundary = (minutes: number) => {
    const wallTime = new Date(day.getTime() + minutes * minuteMs)
      .toISOString()
      .slice(0, 19)
    return fromZonedTime(wallTime, timezone).getTime()
  }
  while (Number.isFinite(day.getTime())) {
    const hours = days[day.getUTCDay()]
    if (hours) {
      const start = Math.max(from.getTime(), boundary(hours[0]))
      const end = boundary(hours[1])
      if (end > start) {
        yield { start, end }
      }
    }
    day.setUTCDate(day.getUTCDate() + 1)
  }
}

export const workingMs = (from: Date, to: Date, calendar: WorkCalendar) => {
  if (!Number.isFinite(to.getTime())) {
    throw new RangeError("Invalid end date")
  }
  let elapsed = 0
  for (const { start, end } of shifts(from, calendar)) {
    if (start >= to.getTime()) {
      break
    }
    elapsed += Math.min(end, to.getTime()) - start
    if (end >= to.getTime()) {
      break
    }
  }
  return elapsed
}

export const addWorkingMs = (
  from: Date,
  amount: number,
  calendar: WorkCalendar,
): Date => {
  if (!(Number.isSafeInteger(amount) && Number.isFinite(from.getTime()))) {
    throw new RangeError("Invalid working interval")
  }
  if (amount <= 0) {
    return new Date(from)
  }
  let remaining = amount
  for (const { start, end } of shifts(from, calendar)) {
    if (remaining <= end - start) {
      return new Date(start + remaining)
    }
    remaining -= end - start
  }
  throw new RangeError("Working interval exceeds supported dates")
}

export const taskResponseTimes = (
  from: Date,
  elapsedMs: number,
  calendar: WorkCalendar,
  thresholds = defaultLimits,
) => {
  if (!Number.isSafeInteger(elapsedMs) || elapsedMs < 0) {
    throw new RangeError("Invalid elapsed working time")
  }
  const { warningMinutes, responseMinutes } = responseLimits.parse(thresholds)
  return {
    warningAt: addWorkingMs(
      from,
      warningMinutes * minuteMs - elapsedMs,
      calendar,
    ),
    respondBy: addWorkingMs(
      from,
      responseMinutes * minuteMs - elapsedMs,
      calendar,
    ),
  }
}
