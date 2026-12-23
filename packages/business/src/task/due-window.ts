import type { TaskBucket, TaskDueFilter } from "@chatbotx.io/database/partials"
import { addDays, format, parseISO } from "date-fns"
import { formatInTimeZone, fromZonedTime } from "date-fns-tz"

export type TaskDueWindow = {
  dueFrom?: Date
  dueBefore?: Date
  withoutDue?: boolean
  /** Restrict to `todo` / `in_progress`. */
  openOnly?: boolean
}

const DAY_FORMAT = "yyyy-MM-dd"

const dayStartInZone = (day: string, timezone: string): Date =>
  fromZonedTime(`${day}T00:00:00`, timezone)

const shiftDay = (day: string, days: number): string =>
  format(addDays(parseISO(day), days), DAY_FORMAT)

export const tomorrowWindow = (now: Date, timezone: string) => {
  const today = formatInTimeZone(now, timezone, DAY_FORMAT)
  return {
    dueFrom: dayStartInZone(shiftDay(today, 1), timezone),
    dueBefore: dayStartInZone(shiftDay(today, 2), timezone),
  }
}

/** Local calendar day that contains `now`, right edge exclusive. */
export const localDayWindow = (now: Date, timezone: string) => {
  const today = formatInTimeZone(now, timezone, DAY_FORMAT)
  return {
    from: dayStartInZone(today, timezone),
    before: dayStartInZone(shiftDay(today, 1), timezone),
  }
}

export const resolveTaskDueWindow = (input: {
  due: TaskDueFilter
  now: Date
  timezone: string
}): TaskDueWindow => {
  const { due, now, timezone } = input
  if (due === "none") {
    return { withoutDue: true }
  }
  if (due === "overdue") {
    return { dueBefore: now, openOnly: true }
  }
  if (due === "tomorrow") {
    return tomorrowWindow(now, timezone)
  }
  const today = formatInTimeZone(now, timezone, DAY_FORMAT)
  const length = due === "today" ? 1 : 7
  return {
    dueFrom: dayStartInZone(today, timezone),
    dueBefore: dayStartInZone(shiftDay(today, length), timezone),
  }
}

/** Queue buckets partition open tasks; the list's `due=today` spans the full day. */
export const queueWindow = (
  bucket: TaskBucket,
  now: Date,
  timezone: string,
): TaskDueWindow => {
  const window = resolveTaskDueWindow({ due: bucket, now, timezone })
  if (bucket === "today") {
    return { dueFrom: now, dueBefore: window.dueBefore, openOnly: true }
  }
  return { ...window, openOnly: true }
}
