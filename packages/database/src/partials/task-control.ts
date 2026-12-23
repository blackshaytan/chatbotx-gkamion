import z from "zod"

export const requestKindValues = ["review", "decision"] as const
export const requestPhaseValues = [
  "waiting",
  "clarification",
  "resolved",
] as const
export const requestOutcomeValues = [
  "accepted",
  "rework",
  "approved",
  "declined",
] as const
export const requestKinds = z.enum(requestKindValues)
export const requestPhases = z.enum(requestPhaseValues)
export const requestOutcomes = z.enum(requestOutcomeValues)

export type TaskWeek = ([number, number] | null)[]
export type TaskCalendarSnapshot = {
  timezone: string
  week: TaskWeek
  warningMinutes: number
  responseMinutes: number
}
