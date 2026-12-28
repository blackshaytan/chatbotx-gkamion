import type { TaskWithRelations } from "@chatbotx.io/database/repositories"
import type { TaskModel, TaskRequestModel } from "@chatbotx.io/database/types"

export type TaskTargetView = {
  type: "contact" | "conversation" | "message"
  id: string | null
  hidden: boolean
  label: string | null
}

export type TaskRequestView = {
  id: string
  revision: number
  kind: TaskRequestModel["kind"]
  phase: "waiting" | "clarification"
  requesterUserId: string
  reviewerUserId: string
  respondBy: Date | null
  warningAt: Date | null
}

export type TaskView = Omit<
  TaskModel,
  | "remindedAt"
  | "overdueNotifiedAt"
  | "executionOverdueMs"
  | "executionAccountedAt"
  | "executionHistoryIncomplete"
> & {
  watcherUserIds: string[]
  targets: TaskTargetView[]
  unreadCount?: number
  viewerInTeam?: boolean
  commentCount: number
  rescheduleCount: number
  initialDueAt: Date | null
  channel: string | null
  request: TaskRequestView | null
  reviewerUserId: string | null
  respondBy: Date | null
  risk: boolean
  needsClarification: boolean
  executorOverdue: boolean
  /** The callback request; its phone is not `Contact.phoneNumber`. */
  callback: TaskWithRelations["callback"]
  /** A readable callback phone that could not be tied to one contact. */
  callbackContactsAmbiguous: boolean
}

/** Ids a member restricted to assigned contacts may see; `null` = unrestricted. */
export type TaskTargetVisibility = {
  contactIds: ReadonlySet<string>
  conversationIds: ReadonlySet<string>
} | null

type TaskTargetRow = TaskWithRelations["targets"][number]

const targetType = (target: TaskTargetRow): TaskTargetView["type"] => {
  if (target.contactId) {
    return "contact"
  }
  return target.conversationId ? "conversation" : "message"
}

const contactLabel = (target: TaskTargetRow): string | null =>
  target.contactId ? (target.contact?.fullName ?? null) : null

const visibleView = (target: TaskTargetRow): TaskTargetView => ({
  type: targetType(target),
  id: target.contactId ?? target.conversationId ?? target.messageId,
  hidden: false,
  label: contactLabel(target),
})

const toTargetViews = (
  targets: TaskTargetRow[],
  visibility: TaskTargetVisibility,
): TaskTargetView[] => {
  if (!visibility) {
    return targets.map(visibleView)
  }
  // A message is reachable only through its conversation, whose target row
  // disappears when the conversation is deleted.
  const conversationIds = targets.flatMap((target) =>
    target.conversationId ? [target.conversationId] : [],
  )
  const conversationsVisible =
    conversationIds.length > 0 &&
    conversationIds.every((id) => visibility.conversationIds.has(id))
  const isVisible = (target: TaskTargetRow): boolean => {
    if (target.contactId) {
      return visibility.contactIds.has(target.contactId)
    }
    if (target.conversationId) {
      return visibility.conversationIds.has(target.conversationId)
    }
    return conversationsVisible
  }
  return targets.map((target) =>
    isVisible(target)
      ? visibleView(target)
      : { type: targetType(target), id: null, hidden: true, label: null },
  )
}

const isOpen = (status: TaskModel["status"]) =>
  status === "todo" || status === "in_progress"

const taskControlIndicators = (task: {
  open: boolean
  controlled: boolean
  waiting: boolean
  pastDue: boolean
  needsNewDue: boolean
}) => ({
  controlled: task.open && task.controlled,
  risk: task.open && task.waiting && task.pastDue,
  executorOverdue:
    task.open && !task.waiting && task.pastDue && !task.needsNewDue,
})

export const toTaskRequestView = (
  request: TaskRequestModel | undefined,
): TaskRequestView | null => {
  if (!request || request.phase === "resolved") {
    return null
  }
  return {
    id: request.id,
    revision: request.revision,
    kind: request.kind,
    phase: request.phase,
    requesterUserId: request.requesterUserId,
    reviewerUserId: request.reviewerUserId,
    respondBy: request.respondBy,
    warningAt: request.warningAt,
  }
}

export const toTaskView = (
  task: TaskWithRelations,
  visibility: TaskTargetVisibility,
  request?: TaskRequestModel,
  asOf: Date = new Date(),
): TaskView => {
  const {
    watchers,
    targets,
    callback,
    remindedAt: _remindedAt,
    overdueNotifiedAt: _overdueNotifiedAt,
    executionOverdueMs: _executionOverdueMs,
    executionAccountedAt: _executionAccountedAt,
    executionHistoryIncomplete: _executionHistoryIncomplete,
    ...fields
  } = task
  const current = toTaskRequestView(request)
  const waiting = current?.phase === "waiting"
  const pastDue = Boolean(task.dueAt && task.dueAt < asOf)
  const indicators = taskControlIndicators({
    open: isOpen(task.status),
    controlled: task.requiresReview,
    waiting,
    pastDue,
    needsNewDue: task.needsNewDue,
  })
  return {
    ...fields,
    commentCount: 0,
    rescheduleCount: 0,
    initialDueAt: task.dueAt,
    channel: null,
    watcherUserIds: watchers.map((watcher) => watcher.userId),
    targets: toTargetViews(targets, visibility),
    // Deliberately independent of target visibility.
    callback: callback ?? null,
    // Stored targets, not the caller's view: a hidden contact is still linked.
    callbackContactsAmbiguous:
      Boolean(callback) &&
      callback?.phoneNumber !== null &&
      !targets.some((target) => target.contactId),
    request: current,
    reviewerUserId: current?.reviewerUserId ?? null,
    respondBy: current?.respondBy ?? null,
    risk: indicators.risk,
    needsClarification: current?.phase === "clarification",
    executorOverdue: indicators.executorOverdue,
  }
}
