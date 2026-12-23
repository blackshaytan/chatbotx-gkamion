import {
  type TaskBucket,
  taskPriorityValues,
} from "@chatbotx.io/database/partials"
import type { TaskTab } from "../schema/public"
import type { SessionTask } from "./task-actions"

type Target = Pick<SessionTask["targets"][number], "type" | "hidden" | "id">

export const visibleConversation = (targets: Target[]) =>
  targets.find(
    (target) => target.type === "conversation" && !target.hidden && target.id,
  )?.id

export const inboxHref = (
  workspaceId: string,
  taskId: string,
  targets: Target[],
) => {
  const id = visibleConversation(targets)
  return id
    ? `/space/${workspaceId}/inbox?conversationId=${id}&task=${taskId}`
    : null
}

export const bucketList = (tab: TaskTab, bucket: TaskBucket) => ({
  view: "list" as const,
  tab,
  bucket,
  status: "open" as const,
  page: 1,
  due: null,
  priority: null,
  q: null,
  assigneeTeamId: null,
  assigneeUserId: null,
  requestState: null,
  task: null,
})

export const changeConversation = (query: string, next: string | null) => {
  const params = new URLSearchParams(query)
  if (!next || params.get("conversationId") !== next) {
    params.delete("task")
  }
  if (next) {
    params.set("conversationId", next)
  } else {
    params.delete("conversationId")
  }
  return params.toString()
}

export const isOpenConversationTask = (
  task: SessionTask,
  conversationId: string,
) =>
  (task.status === "todo" || task.status === "in_progress") &&
  visibleConversation(task.targets) === conversationId

// Compare only the first result from each server-sorted list (mine and my teams).
export const compareTasks = (a: SessionTask, b: SessionTask) =>
  (a.dueAt?.getTime() ?? Number.POSITIVE_INFINITY) -
    (b.dueAt?.getTime() ?? Number.POSITIVE_INFINITY) ||
  taskPriorityValues.indexOf(b.priority) -
    taskPriorityValues.indexOf(a.priority) ||
  b.createdAt.getTime() - a.createdAt.getTime() ||
  b.id.length - a.id.length ||
  b.id.localeCompare(a.id)

export type QueuePages = Partial<Record<TaskBucket, number>>
export type TaskPosition = {
  userId: string
  workspaceId: string
  taskId: string
  pages?: QueuePages
  active?: TaskBucket
}

// Never read a return URL from the query. The browser owns the original list
// entry, including its filters. Hand the marker to just the next matching chat.
let pending: { href: string; position: TaskPosition } | undefined

export const saveTaskPosition = (href: string, position: TaskPosition) => {
  window.history.replaceState(
    { ...window.history.state, taskPosition: position },
    "",
    window.location.href,
  )
  pending = { href, position }
}

export const takeInboxOrigin = (workspaceId: string, userId: string) => {
  const entry = pending
  pending = undefined
  if (
    entry &&
    entry.href === window.location.pathname + window.location.search &&
    entry.position.workspaceId === workspaceId &&
    entry.position.userId === userId
  ) {
    window.history.replaceState(
      { ...window.history.state, taskOrigin: entry.position },
      "",
      window.location.href,
    )
  }
  const origin: TaskPosition | undefined = window.history.state?.taskOrigin
  return origin?.workspaceId === workspaceId && origin.userId === userId
}
