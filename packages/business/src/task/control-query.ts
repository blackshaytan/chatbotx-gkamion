import { type DatabaseClient, db } from "@chatbotx.io/database/client"
import { OPEN_TASK_STATUSES } from "@chatbotx.io/database/partials"
import {
  type TaskListFilter,
  taskRepository,
} from "@chatbotx.io/database/repositories"
import { taskControlMetricsRepository } from "@chatbotx.io/database/repositories/task-control-metrics"
import { validationException } from "../errors"
import { toTaskMessageView } from "../internal-thread/view"
import type { TaskPrincipal } from "./actor"
import { resolveControlIdentity } from "./control-identity"
import { localDayWindow } from "./due-window"
import { taskForbiddenException } from "./permissions"
import { taskService } from "./service"

export type TaskControlMetric =
  | "open"
  | "inProgress"
  | "executorOverdue"
  | "withoutDue"
  | "waiting"
  | "doneToday"
  | "review"
  | "decision"
  | "controlled"
  | "responseOverdue"
  | "lastAction"
  | "repeatedMoves"
  | "returned"
  | "unclaimed"

type ControlRead = {
  principal: TaskPrincipal
  asOf?: Date
  page?: number
  perPage?: number
}

type ControlItemsInput = ControlRead & {
  metric: TaskControlMetric
  assigneeUserId?: string
  assigneeTeamId?: string
  repeatedMoves?: boolean
  returned?: boolean
  unclaimed?: boolean
  responseOverdue?: boolean
  withoutDue?: boolean
}

const openStatuses = [...OPEN_TASK_STATUSES]

const metricFilter = (
  metric: TaskControlMetric,
  asOf: Date,
  day: { from: Date; before: Date },
): Omit<TaskListFilter, "workspaceId"> => {
  if (metric === "doneToday") {
    return { doneFrom: day.from, doneBefore: day.before }
  }
  if (metric === "lastAction") {
    return { orderByLastAction: true }
  }
  const open = { statuses: openStatuses, asOf }
  if (metric === "open") {
    return open
  }
  if (metric === "inProgress") {
    return { ...open, inProgress: true }
  }
  if (metric === "executorOverdue") {
    return { ...open, executorOverdue: true }
  }
  if (metric === "withoutDue") {
    return { ...open, withoutDue: true }
  }
  if (metric === "waiting") {
    return { ...open, waiting: true }
  }
  if (metric === "review" || metric === "decision") {
    return { ...open, requestState: metric }
  }
  if (metric === "controlled") {
    return { ...open, controlled: true }
  }
  if (metric === "responseOverdue") {
    return { ...open, responseOverdue: true }
  }
  if (metric === "repeatedMoves") {
    return { ...open, repeatedMoves: true }
  }
  if (metric === "returned") {
    return { ...open, returned: true }
  }
  return { ...open, unclaimed: true }
}

const readContext = async (
  tx: DatabaseClient,
  principal: TaskPrincipal,
  asOf: Date,
) => {
  const workspace = await taskRepository.findWorkspace({
    workspaceId: principal.workspaceId,
    tx,
  })
  if (!workspace) {
    throw taskForbiddenException()
  }
  const identity = await resolveControlIdentity(
    tx,
    principal,
    workspace.ownerId,
    false,
    false,
  )
  if (!identity.manage) {
    throw taskForbiddenException()
  }
  return {
    workspaceId: principal.workspaceId,
    timezone: workspace.timezone,
    asOf,
    accessScope: identity.accessScope,
    day: localDayWindow(asOf, workspace.timezone),
  }
}

export const taskControlQuery = {
  async summary(input: ControlRead) {
    const asOf = input.asOf ?? new Date()
    return await db.transaction(
      async (tx) => {
        const ctx = await readContext(tx, input.principal, asOf)
        const base: TaskListFilter = {
          workspaceId: ctx.workspaceId,
          statuses: openStatuses,
          asOf,
        }
        const count = (filter: TaskListFilter) =>
          taskRepository.count({ filter, tx })
        const [review, decision, executorOverdue, controlled, responseOverdue] =
          await Promise.all([
            count({ ...base, requestState: "review" }),
            count({ ...base, requestState: "decision" }),
            count({ ...base, executorOverdue: true }),
            count({ ...base, controlled: true }),
            count({ ...base, responseOverdue: true }),
          ])
        return {
          asOf,
          timezone: ctx.timezone,
          review,
          decision,
          executorOverdue,
          controlled,
          responseOverdue,
        }
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    )
  },

  async performance(input: ControlRead) {
    const asOf = input.asOf ?? new Date()
    return await db.transaction(
      async (tx) => {
        const ctx = await readContext(tx, input.principal, asOf)
        const rows = await taskControlMetricsRepository.performance({
          workspaceId: ctx.workspaceId,
          asOf,
          doneFrom: ctx.day.from,
          doneBefore: ctx.day.before,
          tx,
        })
        return { asOf, timezone: ctx.timezone, data: rows }
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    )
  },

  async items(input: ControlItemsInput) {
    const page = input.page ?? 1
    const perPage = input.perPage ?? 50
    if (page < 1 || perPage < 1) {
      throw validationException("page", "Invalid control page")
    }
    if (input.assigneeUserId && input.assigneeTeamId) {
      throw validationException(
        "assigneeUserId",
        "Select either a member or a team",
      )
    }
    const asOf = input.asOf ?? new Date()
    return await db.transaction(
      async (tx) => {
        const ctx = await readContext(tx, input.principal, asOf)
        const filter: TaskListFilter = {
          workspaceId: ctx.workspaceId,
          ...metricFilter(input.metric, asOf, ctx.day),
          ...(input.assigneeUserId && {
            assigneeUserId: input.assigneeUserId,
          }),
          ...(input.assigneeTeamId && {
            assigneeTeamId: input.assigneeTeamId,
          }),
          ...(input.repeatedMoves && { repeatedMoves: true }),
          ...(input.returned && { returned: true }),
          ...(input.unclaimed && { unclaimed: true }),
          ...(input.responseOverdue && { responseOverdue: true, asOf }),
          ...(input.withoutDue && { withoutDue: true }),
        }
        const { rows, total } = await taskRepository.list({
          filter,
          limit: perPage,
          offset: (page - 1) * perPage,
          tx,
        })
        const data = await taskService.renderViews(
          ctx.workspaceId,
          rows,
          ctx.accessScope,
          undefined,
          tx,
          asOf,
        )
        return {
          asOf,
          timezone: ctx.timezone,
          data,
          total,
          page,
          pageCount: Math.ceil(total / perPage),
        }
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    )
  },

  async activity(input: ControlRead) {
    const page = input.page ?? 1
    const perPage = input.perPage ?? 50
    if (page < 1 || perPage < 1) {
      throw validationException("page", "Invalid control page")
    }
    const asOf = input.asOf ?? new Date()
    return await db.transaction(
      async (tx) => {
        const ctx = await readContext(tx, input.principal, asOf)
        const { rows, total } = await taskControlMetricsRepository.activity({
          workspaceId: ctx.workspaceId,
          limit: perPage,
          offset: (page - 1) * perPage,
          tx,
        })
        const taskIds = [...new Set(rows.map((row) => row.taskId))]
        const tasks = await taskControlMetricsRepository.listByIds({
          workspaceId: ctx.workspaceId,
          ids: taskIds,
          tx,
        })
        const views = await taskService.renderViews(
          ctx.workspaceId,
          tasks,
          ctx.accessScope,
          undefined,
          tx,
          asOf,
        )
        const byId = new Map(views.map((view) => [view.id, view]))
        return {
          asOf,
          timezone: ctx.timezone,
          data: rows.flatMap((row) => {
            const task = byId.get(row.taskId)
            if (!task) {
              return []
            }
            return [
              {
                ...toTaskMessageView(row),
                taskId: row.taskId,
                task,
              },
            ]
          }),
          total,
          page,
          pageCount: Math.ceil(total / perPage),
        }
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    )
  },
}
