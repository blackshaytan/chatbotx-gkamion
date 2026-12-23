import {
  addWorkingMs,
  type TaskSchedule,
  taskCalendar,
} from "@chatbotx.io/business/task/work-calendar"
import { fromZonedTime } from "date-fns-tz"

export const RESPONSE_PREVIEW_STARTS = [
  { id: "mon1400", day: "2026-12-21", time: "14:00" },
  { id: "fri1730", day: "2026-12-25", time: "17:30" },
  { id: "fri1830", day: "2026-12-25", time: "18:30" },
  { id: "sat1200", day: "2026-12-26", time: "12:00" },
] as const

export type ResponsePreviewId = (typeof RESPONSE_PREVIEW_STARTS)[number]["id"]

export const previewResponseTimes = (
  timezone: string,
  schedule: TaskSchedule,
) => {
  const calendar = taskCalendar("supervisor", timezone, schedule)
  const amount = schedule.responseMinutes * 60_000
  return RESPONSE_PREVIEW_STARTS.map((example) => {
    const from = fromZonedTime(`${example.day}T${example.time}:00`, timezone)
    return {
      id: example.id,
      from,
      respondBy: addWorkingMs(from, amount, calendar),
    }
  })
}

export const minutesToTime = (minutes: number) => {
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return `${String(hours).padStart(2, "0")}:${String(rest).padStart(2, "0")}`
}

export const timeToMinutes = (value: string) => {
  const [hours, minutes] = value.split(":").map(Number)
  if (
    hours === undefined ||
    minutes === undefined ||
    !Number.isInteger(hours) ||
    !Number.isInteger(minutes)
  ) {
    return null
  }
  return hours * 60 + minutes
}
