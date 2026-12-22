import type { DatabaseClient } from "@chatbotx.io/database/client"
import {
  type TaskUpdate,
  taskControlRepository,
  taskRepository,
} from "@chatbotx.io/database/repositories"
import type { TaskModel } from "@chatbotx.io/database/types"
import { encodeAssignee } from "./changes"
import {
  taskCalendar,
  taskScheduleSchema,
  type WorkCalendar,
  workingMs,
} from "./work-calendar"

type Clock = Pick<
  TaskModel,
  | "status"
  | "dueAt"
  | "executionAccountedAt"
  | "executionOverdueMs"
  | "needsNewDue"
>

const chargeFrom = (task: Clock, now: Date, waitingSince: Date | null) => {
  if (
    waitingSince ||
    task.needsNewDue ||
    !task.dueAt ||
    !task.executionAccountedAt ||
    task.status === "done" ||
    task.status === "canceled"
  ) {
    return null
  }
  const from = new Date(
    Math.max(task.dueAt.getTime(), task.executionAccountedAt.getTime()),
  )
  return from < now ? from : null
}

export const accountExecution = (
  task: Clock,
  now: Date,
  calendar: WorkCalendar | null,
  waitingSince: Date | null,
  set: TaskUpdate,
) => {
  const from = chargeFrom(task, now, waitingSince)
  if (from && !calendar) {
    throw new Error("Missing manager calendar")
  }
  const expiredWhileWaiting = Boolean(
    waitingSince &&
      task.dueAt &&
      waitingSince < task.dueAt &&
      task.dueAt <= now,
  )
  return {
    executionAccountedAt: now,
    executionOverdueMs:
      task.executionOverdueMs +
      (from && calendar ? workingMs(from, now, calendar) : 0),
    needsNewDue:
      set.status !== "done" &&
      set.status !== "canceled" &&
      set.dueAt === undefined &&
      (task.needsNewDue || expiredWhileWaiting),
  }
}

// Caller holds the task lock. Attribute elapsed time to the previous assignee
// before changing the deadline, owner or waiting phase.
export const closeExecutionInterval = async (
  tx: DatabaseClient,
  task: Clock &
    Pick<TaskModel, "workspaceId" | "assigneeUserId" | "assigneeTeamId">,
  now: Date,
  waitingSince: Date | null,
  set: TaskUpdate,
) => {
  let calendar: WorkCalendar | null = null
  if (chargeFrom(task, now, waitingSince)) {
    const workspace = await taskRepository.findWorkspace({
      workspaceId: task.workspaceId,
      tx,
    })
    if (!workspace) {
      throw new Error("Task workspace not found")
    }
    const settings = await taskControlRepository.getSettings(
      tx,
      task.workspaceId,
    )
    calendar = taskCalendar(
      "manager",
      workspace.timezone,
      settings ? taskScheduleSchema.parse(settings) : undefined,
    )
  }
  const clock = accountExecution(task, now, calendar, waitingSince, set)
  Object.assign(set, clock)
  const delta = clock.executionOverdueMs - task.executionOverdueMs
  return delta > 0
    ? { execution: { assignee: encodeAssignee(task), overdueMs: delta } }
    : {}
}
