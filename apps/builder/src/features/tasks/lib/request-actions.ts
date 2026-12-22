import type { SessionTask } from "./task-actions"

export type CompletionMode = "complete" | "review"
export type RequestReply =
  | "accepted"
  | "rework"
  | "approved"
  | "declined"
  | "clarify"

export const completionModes = (
  required: boolean,
  active: boolean,
): CompletionMode[] => {
  if (active) {
    return []
  }
  return required ? ["review"] : ["complete", "review"]
}

export const visibleCompletionModes = (
  task: Pick<
    SessionTask,
    "status" | "canModify" | "requiresReview" | "request" | "allowedActions"
  >,
): CompletionMode[] => {
  const open = task.status === "todo" || task.status === "in_progress"
  if (!(open && task.canModify)) {
    return []
  }
  const modes = completionModes(
    Boolean(task.requiresReview),
    Boolean(task.request),
  )
  if (!task.allowedActions) {
    return modes
  }
  return modes.filter(
    (mode) => mode === "complete" || task.allowedActions?.submitReview,
  )
}

export const replyActions = (kind: "review" | "decision"): RequestReply[] =>
  kind === "review"
    ? ["accepted", "rework"]
    : ["approved", "declined", "clarify"]

export const isTaskConflict = (error: unknown) => {
  if (!error || typeof error !== "object") {
    return false
  }
  const code = "code" in error ? error.code : undefined
  const status = "status" in error ? error.status : undefined
  return code === "CONFLICT" || status === 409
}

export const isTaskForbidden = (error: unknown) => {
  if (!error || typeof error !== "object") {
    return false
  }
  const code = "code" in error ? error.code : undefined
  const status = "status" in error ? error.status : undefined
  return code === "FORBIDDEN" || status === 403
}

export const requestClockTimes = (
  tasks: Pick<SessionTask, "dueAt" | "respondBy" | "request">[],
): Date[] =>
  tasks.flatMap((task) =>
    [task.dueAt, task.respondBy, task.request?.warningAt].filter(
      (value): value is Date => value instanceof Date,
    ),
  )

export const nextRefreshDelay = (
  asOf: Date,
  receivedAt: number,
  points: Date[],
) => {
  const future = points
    .map((point) => point.getTime())
    .filter((time) => time > asOf.getTime())
  if (future.length === 0) {
    return null
  }
  const elapsed = Math.max(0, Date.now() - receivedAt)
  return Math.max(100, Math.min(...future) - asOf.getTime() - elapsed + 50)
}
