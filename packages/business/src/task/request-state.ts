import type { TaskRequestModel } from "@chatbotx.io/database/types"
import { taskResponseTimes, workingMs } from "./work-calendar"

export type TaskReply = NonNullable<TaskRequestModel["outcome"]> | "clarify"

export const replyState = (
  kind: TaskRequestModel["kind"],
  reply: TaskReply,
) => {
  if (kind === "review") {
    if (reply === "accepted") {
      return { phase: "resolved", status: "done" } as const
    }
    if (reply === "rework") {
      return { phase: "resolved", status: "in_progress" } as const
    }
    return null
  }
  if (reply === "clarify") {
    return { phase: "clarification", status: "in_progress" } as const
  }
  if (reply === "approved" || reply === "declined") {
    return { phase: "resolved", status: "in_progress" } as const
  }
  return null
}

type Budget = Pick<TaskRequestModel, "elapsedMs" | "calendarSnapshot">

// Only update the clock fields: resuming must not reset overdueNotifiedAt.
export const resumeWaiting = (
  { elapsedMs, calendarSnapshot }: Budget,
  now: Date,
) => ({
  elapsedMs,
  waitingSince: now,
  ...taskResponseTimes(now, elapsedMs, calendarSnapshot, calendarSnapshot),
})

export const stopWaiting = (
  {
    elapsedMs,
    calendarSnapshot,
    waitingSince,
  }: Budget & Pick<TaskRequestModel, "waitingSince">,
  now: Date,
) => {
  if (!waitingSince || now < waitingSince) {
    throw new RangeError("Invalid request waiting interval")
  }
  return {
    elapsedMs: elapsedMs + workingMs(waitingSince, now, calendarSnapshot),
    waitingSince: null,
    warningAt: null,
    respondBy: null,
  }
}
