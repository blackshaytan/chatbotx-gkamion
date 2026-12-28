import type { TaskPriority, TaskStatus } from "../../partials/task"
import { likeContains } from "../../utils"
import {
  applyTaskControlWhere,
  type TaskControlListFilter,
} from "./control-where"

export type { TaskRequestState } from "./control-where"

export type TaskListFilter = TaskControlListFilter & {
  workspaceId: string
  q?: string
  hideTargets?: boolean
  restrictToAssignedUserId?: string
  statuses?: TaskStatus[]
  priority?: TaskPriority
  assigneeUserId?: string
  assigneeTeamId?: string
  assigneeTeamIds?: string[]
  createdByUserId?: string
  watcherUserId?: string
  contactId?: string
  conversationId?: string
  dueFrom?: Date
  dueBefore?: Date
  withoutDue?: boolean
  orderByLastAction?: boolean
}

type TaskWhere = Record<string, unknown>

const buildSearchWhere = (filter: TaskListFilter, query: string): TaskWhere => {
  const pattern = { ilike: likeContains(query) }
  const { workspaceId, restrictToAssignedUserId: assignedUserId } = filter
  // The request phone is visible to everyone who sees the task, so it is
  // searchable even when contacts are hidden. Contact.phoneNumber never is.
  const matches: TaskWhere[] = [
    { title: pattern },
    {
      callback: {
        workspaceId,
        OR: [{ phoneNumber: pattern }, { phoneRaw: pattern }],
      },
    },
  ]
  if (!filter.hideTargets) {
    const contact = {
      workspaceId,
      fullName: pattern,
      ...(assignedUserId && { conversation: { workspaceId, assignedUserId } }),
    }
    matches.push({ targets: { contact } })
  }
  return { OR: matches }
}

// Postgres sorts NULLs last on ASC, so tasks without a due date come last;
// priority DESC follows the enum declaration order (urgent first).
export const TASK_LIST_ORDER_BY = {
  dueAt: "asc",
  priority: "desc",
  createdAt: "desc",
  id: "desc",
} as const

const buildDueWhere = (filter: TaskListFilter): TaskWhere | undefined => {
  if (filter.withoutDue) {
    return { isNull: true }
  }
  const dueAt: TaskWhere = {}
  if (filter.dueFrom) {
    dueAt.gte = filter.dueFrom
  }
  if (filter.dueBefore) {
    dueAt.lt = filter.dueBefore
  }
  return Object.keys(dueAt).length > 0 ? dueAt : undefined
}

/** Pure where-builder for the task list and its count. No I/O. */
export function buildTaskListWhere(filter: TaskListFilter): TaskWhere {
  const where: TaskWhere = { workspaceId: filter.workspaceId }

  if (filter.q) {
    Object.assign(where, buildSearchWhere(filter, filter.q))
  }
  if (filter.statuses?.length) {
    where.status = { in: filter.statuses }
  }
  if (filter.priority) {
    where.priority = filter.priority
  }
  if (filter.assigneeUserId) {
    where.assigneeUserId = filter.assigneeUserId
  }
  if (filter.assigneeTeamId) {
    where.assigneeTeamId = filter.assigneeTeamId
  } else if (filter.assigneeTeamIds) {
    where.assigneeTeamId = { in: filter.assigneeTeamIds }
  }
  if (filter.createdByUserId) {
    where.createdByUserId = filter.createdByUserId
  }
  if (filter.watcherUserId) {
    where.watchers = { userId: filter.watcherUserId }
  }

  const targetFilters: TaskWhere[] = []
  const assigned = filter.restrictToAssignedUserId
    ? {
        workspaceId: filter.workspaceId,
        assignedUserId: filter.restrictToAssignedUserId,
      }
    : undefined
  if (filter.contactId) {
    targetFilters.push({
      targets: {
        contactId: filter.contactId,
        ...(assigned && {
          contact: { workspaceId: filter.workspaceId, conversation: assigned },
        }),
      },
    })
  }
  if (filter.conversationId) {
    targetFilters.push({
      targets: {
        conversationId: filter.conversationId,
        ...(assigned && { conversation: assigned }),
      },
    })
  }
  if (targetFilters.length === 1) {
    Object.assign(where, targetFilters[0])
  } else if (targetFilters.length > 1) {
    where.AND = targetFilters
  }

  const dueAt = buildDueWhere(filter)
  if (dueAt) {
    where.dueAt = dueAt
  }

  applyTaskControlWhere(where, filter)

  return where
}
