import type { DatabaseClient } from "@chatbotx.io/database/client"
import type {
  TaskNotificationType,
  TaskSystemEvent,
} from "@chatbotx.io/database/partials"
import { inboxTeamMemberRepository } from "@chatbotx.io/database/repositories"
import type { TaskNotificationActionEvent } from "../notification/recipients"
import type { TaskAssignee } from "./types"

export { isResponseDue } from "./response-due"

const unique = (ids: string[]): string[] => [...new Set(ids)]

export const listAssigneeUserIds = async (input: {
  workspaceId: string
  assigneeUserId: string | null
  assigneeTeamId: string | null
  tx?: DatabaseClient
}): Promise<string[]> => {
  if (input.assigneeUserId) {
    return [input.assigneeUserId]
  }
  if (!input.assigneeTeamId) {
    return []
  }
  return await inboxTeamMemberRepository.listUserIdsByTeamId({
    workspaceId: input.workspaceId,
    inboxTeamId: input.assigneeTeamId,
    tx: input.tx,
  })
}

export const expandMentionUserIds = async (input: {
  workspaceId: string
  userIds: string[]
  teamIds: string[]
}): Promise<string[]> => {
  const ids = [...input.userIds]
  for (const teamId of input.teamIds) {
    const teamUserIds = await inboxTeamMemberRepository.listUserIdsByTeamId({
      workspaceId: input.workspaceId,
      inboxTeamId: teamId,
    })
    ids.push(...teamUserIds)
  }
  return unique(ids)
}

const parseAssigneeToken = (token: string): TaskAssignee | null => {
  if (token.startsWith("user:")) {
    return { type: "user", userId: token.slice("user:".length) }
  }
  if (token.startsWith("team:")) {
    return { type: "team", teamId: token.slice("team:".length) }
  }
  return null
}

export const buildNotifyEventsFromChanges = async (input: {
  workspaceId: string
  events: TaskSystemEvent[]
}): Promise<TaskNotificationActionEvent[]> => {
  const { workspaceId, events } = input
  const notifyEvents: TaskNotificationActionEvent[] = []

  for (const event of events) {
    if (event.type === "assignee" && event.to) {
      const assignee = parseAssigneeToken(event.to)
      if (assignee) {
        const userIds =
          assignee.type === "user"
            ? [assignee.userId]
            : await inboxTeamMemberRepository.listUserIdsByTeamId({
                workspaceId,
                inboxTeamId: assignee.teamId,
              })
        if (userIds.length > 0) {
          notifyEvents.push({ kind: "assigned", userIds })
        }
      }
      continue
    }
    if (event.type === "status") {
      notifyEvents.push({ kind: "statusChanged" })
      continue
    }
    if (event.type === "due") {
      notifyEvents.push({ kind: "dueChanged" })
    }
  }

  return notifyEvents
}

export const pickStatusChangeBounds = (
  events: TaskSystemEvent[],
): { from: string | null; to: string | null } | null => {
  const statusEvent = events.find((event) => event.type === "status")
  if (statusEvent?.type !== "status") {
    return null
  }
  return { from: statusEvent.from, to: statusEvent.to }
}

export const pickDueChangeBounds = (
  events: TaskSystemEvent[],
): { from: string | null; to: string | null } | null => {
  const dueEvent = events.find((event) => event.type === "due")
  if (dueEvent?.type !== "due") {
    return null
  }
  return { from: dueEvent.from, to: dueEvent.to }
}

const OUTBOX_KIND_TO_TYPE: Record<string, TaskNotificationType> = {
  review: "taskRequestAssigned",
  decision: "taskRequestAssigned",
  claim: "taskRequestTaken",
  redirect: "taskRequestTaken",
  needsReviewer: "taskRequestTaken",
  overdue: "taskRequestOverdue",
  accepted: "taskRequestAnswered",
  approved: "taskRequestAnswered",
  declined: "taskRequestAnswered",
  rework: "taskRequestAnswered",
  clarify: "taskRequestClarification",
  supplement: "taskRequestSupplement",
  assign: "taskIntervention",
  priority: "taskIntervention",
  reschedule: "taskIntervention",
  explain: "taskIntervention",
  control: "taskIntervention",
  reopen: "taskIntervention",
  enabled: "taskIntervention",
  disabled: "taskIntervention",
}

const REVIEWER_KINDS = new Set([
  "review",
  "decision",
  "supplement",
  "redirect",
  "needsReviewer",
  "overdue",
])
const REQUESTER_KINDS = new Set(["claim"])
const ASSIGNEE_KINDS = new Set([
  "accepted",
  "approved",
  "declined",
  "rework",
  "clarify",
  "assign",
  "priority",
  "reschedule",
  "explain",
  "control",
  "reopen",
  "enabled",
  "disabled",
])

export const notificationTypeForOutboxKind = (
  kind: string,
): TaskNotificationType | null => OUTBOX_KIND_TO_TYPE[kind] ?? null

export const resolveOutboxRecipientIds = (input: {
  kind: string
  storedRecipientIds: string[]
  assigneeUserIds: string[]
  request: {
    phase: string
    reviewerUserId: string
    requesterUserId: string
  } | null
}): string[] => {
  const { kind, storedRecipientIds, assigneeUserIds, request } = input
  if (kind === "overdue") {
    if (!request || request.phase !== "waiting") {
      return []
    }
    return [request.reviewerUserId]
  }
  if (REVIEWER_KINDS.has(kind)) {
    return request ? [request.reviewerUserId] : storedRecipientIds
  }
  if (REQUESTER_KINDS.has(kind)) {
    return request ? [request.requesterUserId] : storedRecipientIds
  }
  if (ASSIGNEE_KINDS.has(kind)) {
    if (assigneeUserIds.length === 0) {
      return []
    }
    const current = storedRecipientIds.filter((id) =>
      assigneeUserIds.includes(id),
    )
    return current.length > 0 ? current : assigneeUserIds
  }
  return storedRecipientIds
}

export const requestIdFromOutboxEventKey = (
  eventKey: string,
): string | null => {
  if (eventKey.startsWith("request:") && eventKey.endsWith(":overdue")) {
    return eventKey.slice("request:".length, -":overdue".length) || null
  }
  if (eventKey.startsWith("intervene:") || eventKey.startsWith("handoff:")) {
    return null
  }
  const [requestId] = eventKey.split(":")
  return requestId || null
}
