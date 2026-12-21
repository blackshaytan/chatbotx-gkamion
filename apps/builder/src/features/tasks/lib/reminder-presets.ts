import {
  addDays,
  addMinutes,
  set,
  subDays,
  subHours,
  subMinutes,
} from "date-fns"

export const quickDeadline = (
  now: Date,
  preset: "min15" | "hour1" | "tomorrow",
) => {
  if (preset === "tomorrow") {
    return set(addDays(now, 1), {
      hours: 9,
      minutes: 0,
      seconds: 0,
      milliseconds: 0,
    })
  }
  return addMinutes(now, preset === "min15" ? 15 : 60)
}

export const REMINDER_PRESETS = ["min15", "hour1", "day1"] as const

export type ReminderPreset = (typeof REMINDER_PRESETS)[number]

export const remindAtFromPreset = (
  dueAt: Date,
  preset: ReminderPreset,
): Date => {
  if (preset === "min15") {
    return subMinutes(dueAt, 15)
  }

  if (preset === "hour1") {
    return subHours(dueAt, 1)
  }

  return subDays(dueAt, 1)
}
