import type { TaskStatus } from "@chatbotx.io/database/partials"
import type { z } from "zod"
import type { taskPrivateResource } from "../schema/public"

export type SessionTask = z.infer<typeof taskPrivateResource>
export const statusAction = (status: TaskStatus) =>
  status === "done" ? "result" : "update"

export const scheduleChange = (
  task: Pick<SessionTask, "dueAt" | "remindAt">,
  next: Date | null,
  now: Date,
) => {
  const { dueAt, remindAt } = task
  const changed = dueAt?.getTime() !== next?.getTime()
  const linked = Boolean(dueAt && remindAt)
  const removeReminder = changed && !next && linked
  let reminder = remindAt
  if (changed && dueAt && remindAt) {
    reminder = next
      ? new Date(next.getTime() - (dueAt.getTime() - remindAt.getTime()))
      : null
  }
  return {
    changed,
    reminder,
    removeReminder,
    reasonRequired: Boolean(changed && dueAt && (!next || dueAt < now)),
  }
}
