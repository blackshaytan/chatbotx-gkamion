import z from "zod"

export const requestKinds = z.enum(["review", "decision"])
export const requestPhases = z.enum(["waiting", "clarification", "resolved"])
export const requestOutcomes = z.enum([
  "accepted",
  "rework",
  "approved",
  "declined",
])

export type TaskWeek = ([number, number] | null)[]
export type TaskCalendarSnapshot = {
  timezone: string
  week: TaskWeek
  warningMinutes: number
  responseMinutes: number
}
