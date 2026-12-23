import { type DatabaseClient, db } from "@chatbotx.io/database/client"
import {
  type TaskPriority,
  type TaskSystemEvent,
  type WorkspaceApiTokenPermission,
  workspaceApiTokenPermissions,
} from "@chatbotx.io/database/partials"
import {
  taskControlRepository as control,
  inboxTeamMemberRepository,
  internalThreadRepository,
  taskRequestRepository as requests,
  type TaskWithRelations,
  taskRepository,
  workspaceApiTokenRepository,
} from "@chatbotx.io/database/repositories"
import { RealtimeEventType } from "@chatbotx.io/partysocket-config"
import { invalidateCacheByTags } from "@chatbotx.io/redis"
import {
  ChatbotXException,
  notFoundException,
  validationException,
} from "../errors"
import { systemMessageRow } from "../internal-thread/message-rows"
import { publishToWorkspaceParty } from "../platform/realtime-broadcast"
import { workspaceApiTokenCacheTag } from "../workspace-api-token/cache-tag"
import type { TaskActor, TaskPrincipal } from "./actor"
import {
  buildTaskChangeEvents,
  buildTaskUpdateSet,
  prepareTaskPatch,
  requireTaskText,
} from "./changes"
import { canGrantTaskControl, delegatedTaskPrincipal } from "./control-access"
import { resolveControlIdentity } from "./control-identity"
import { closeExecutionInterval } from "./execution"
import { taskForbiddenException } from "./permissions"
import { handOffReviews } from "./reviewer-handoff"
import { taskService } from "./service"
import type { TaskPatch } from "./types"
import type { TaskView } from "./view"
import { defaultTaskSchedule, taskScheduleSchema } from "./work-calendar"

type Intervention = { principal: TaskPrincipal; id: string } & (
  | { action: "assign"; assigneeUserId?: string; assigneeTeamId?: string }
  | { action: "priority"; priority: TaskPriority }
  | { action: "control"; enabled: boolean }
  | { action: "explain"; text: string }
  | {
      action: "reschedule"
      dueAt: Date
      reason?: string
      remindAt?: Date | null
    }
  | { action: "reopen"; dueAt: Date; text: string }
)

const broadcast = (workspaceId: string, taskId: string) => {
  publishToWorkspaceParty(workspaceId, {
    eventType: RealtimeEventType.taskChanged,
    data: { taskId },
  })
  publishToWorkspaceParty(workspaceId, {
    eventType: RealtimeEventType.taskCommentsChanged,
    data: { taskId },
  })
}

const setGrant = async ({
  principal,
  userId,
  enabled,
}: {
  principal: TaskPrincipal
  userId: string
  enabled: boolean
}) => {
  const { workspaceId } = principal
  const changed = await db.transaction(async (tx) => {
    const workspace = await control.lockWorkspace(tx, workspaceId, true)
    if (
      !workspace ||
      workspace.ownerId !== principal.userId ||
      userId === workspace.ownerId
    ) {
      throw taskForbiddenException()
    }
    await resolveControlIdentity(tx, principal, workspace.ownerId)
    const member = await control.lockMember(tx, workspaceId, userId)
    if (!member) {
      throw notFoundException("Workspace member not found")
    }
    const row = enabled
      ? await control.grant(tx, {
          workspaceId,
          userId,
          memberId: member.id,
          grantedByUserId: principal.userId,
        })
      : await control.revoke(tx, workspaceId, userId)
    if (!row) {
      return []
    }
    await control.audit(tx, {
      workspaceId,
      userId: principal.userId,
      action: enabled ? "task.control.grant" : "task.control.revoke",
      detail: JSON.stringify({
        userId,
        memberId: member.id,
        tokenId: principal.tokenId,
      }),
      source: principal.tokenId ? "api" : "session",
    })
    return enabled
      ? []
      : await handOffReviews(
          tx,
          workspaceId,
          userId,
          workspace.ownerId,
          principal.userId,
        )
  })
  for (const id of changed) {
    broadcast(workspaceId, id)
  }
  return { userId, enabled }
}

const prepareIntervention = (
  task: TaskWithRelations,
  input: Intervention,
  now: Date,
) => {
  const userId = input.principal.userId
  const patch: TaskPatch = {}
  let text: string | undefined
  let controlAction: TaskSystemEvent["controlAction"]
  if (input.action === "reopen") {
    if (task.status !== "done" || !(input.dueAt > now)) {
      throw validationException(
        "dueAt",
        "Reopening requires a completed task and a future deadline",
      )
    }
    text = requireTaskText("reason", input.text)
    patch.status = "in_progress"
    patch.dueAt = input.dueAt
    controlAction = "reopen"
  } else if (task.status === "done" || task.status === "canceled") {
    throw new ChatbotXException("Task is closed", "CONFLICT", 409)
  }
  switch (input.action) {
    case "assign":
      if (Boolean(input.assigneeUserId) === Boolean(input.assigneeTeamId)) {
        throw validationException("assignee", "Specify one assignee")
      }
      if (input.assigneeUserId) {
        patch.assignee = { type: "user", userId: input.assigneeUserId }
      } else if (input.assigneeTeamId) {
        patch.assignee = { type: "team", teamId: input.assigneeTeamId }
      }
      break
    case "priority":
      patch.priority = input.priority
      break
    case "reschedule":
      if (!(input.dueAt > now)) {
        throw validationException("dueAt", "Choose a future deadline")
      }
      patch.dueAt = input.dueAt
      patch.remindAt = input.remindAt
      text =
        input.reason === undefined
          ? undefined
          : requireTaskText("reason", input.reason)
      break
    case "explain":
      text = requireTaskText("text", input.text)
      controlAction = "explain"
      break
    case "control":
      if (!input.enabled && task.assigneeUserId === userId) {
        throw taskForbiddenException()
      }
      if (input.enabled !== task.requiresReview) {
        controlAction = input.enabled ? "enabled" : "disabled"
      }
      break
    default:
      break
  }
  const prepared = prepareTaskPatch(task, patch, now, text)
  const set = buildTaskUpdateSet(task, prepared, now)
  const events = buildTaskChangeEvents(task, prepared, userId)
  if (controlAction) {
    if (input.action === "control") {
      set.requiresReview = input.enabled
    }
    events.unshift({
      type: "control",
      controlAction,
      byUserId: userId,
      from:
        input.action === "control" ? String(task.requiresReview) : task.status,
      to:
        input.action === "control"
          ? String(input.enabled)
          : (prepared.status ?? task.status),
    })
  }
  return { set, events, text, assignee: prepared.assignee }
}

const apply = async (
  tx: DatabaseClient,
  task: TaskWithRelations,
  input: Intervention,
  waitingSince: Date | null,
) => {
  const { workspaceId, id, threadId } = task
  const now = new Date()
  const { set, events, text, assignee } = prepareIntervention(task, input, now)
  if (assignee) {
    await taskService.assertAssignable(workspaceId, assignee, tx)
  }
  if (!events.length) {
    return false
  }
  if (assignee || set.dueAt !== undefined || set.status) {
    Object.assign(
      events[0],
      await closeExecutionInterval(tx, task, now, waitingSince, set),
    )
  }
  if (Object.keys(set).length) {
    await taskRepository.update({ tx, workspaceId, id, set })
  }
  if (set.assigneeUserId) {
    await taskService.addWatcherRows({
      taskId: id,
      threadId,
      userIds: [set.assigneeUserId],
      tx,
    })
  }
  const [first] = await internalThreadRepository.insertMessages({
    tx,
    rows: events.map((event, index) =>
      systemMessageRow({
        workspaceId,
        threadId,
        event,
        authorLabel: null,
        byTokenId: input.principal.tokenId ?? undefined,
        text: index === 0 ? text : null,
      }),
    ),
  })
  const user = assignee ? set.assigneeUserId : task.assigneeUserId
  const team = assignee ? set.assigneeTeamId : task.assigneeTeamId
  const recipients = new Set<string>()
  if (user) {
    recipients.add(user)
  } else if (team) {
    const members = await inboxTeamMemberRepository.listUserIdsByTeamId({
      workspaceId,
      inboxTeamId: team,
      tx,
    })
    for (const member of members) {
      recipients.add(member)
    }
  }
  for (const recipientUserId of recipients) {
    await requests.enqueue(tx, {
      workspaceId,
      taskId: id,
      eventKey: `intervene:${first.id}`,
      recipientUserId,
      kind: input.action,
    })
  }
  return true
}

const intervene = async (input: Intervention) => {
  const { id, principal } = input
  const { workspaceId } = principal
  const result = await db.transaction(async (tx) => {
    const workspace = await control.lockWorkspace(tx, workspaceId)
    if (!workspace) {
      throw taskForbiddenException()
    }
    const { manage, accessScope } = await resolveControlIdentity(
      tx,
      principal,
      workspace.ownerId,
    )
    if (!manage) {
      throw taskForbiddenException()
    }
    const task = await taskRepository.findById({
      tx,
      workspaceId,
      id,
      forUpdate: true,
    })
    if (!task) {
      throw notFoundException("Task not found")
    }
    const active = await requests.lockActive(tx, workspaceId, id)
    const changed = await apply(tx, task, input, active?.waitingSince ?? null)
    const view = await taskService.get({ workspaceId, id, accessScope }, tx)
    const requiresReview =
      input.action === "control" ? input.enabled : task.requiresReview
    return { changed, task: { ...view, requiresReview } }
  })
  if (result.changed) {
    broadcast(workspaceId, id)
  }
  return result.task
}

type ApiToken = {
  id: string
  workspaceId: string
  isDefault: boolean
  scopes: readonly string[] | null
  permission: WorkspaceApiTokenPermission | string
}

export type TaskApiAccess =
  | { personal: false }
  | {
      personal: true
      principal: TaskPrincipal
      actor: TaskActor
      accessScope: {
        hideTargets: boolean
        restrictToAssignedUserId?: string
      }
      manage: boolean
    }

const requireOwner = async (tx: DatabaseClient, principal: TaskPrincipal) => {
  const workspace = await control.lockWorkspace(tx, principal.workspaceId, true)
  if (!workspace) {
    throw taskForbiddenException()
  }
  const identity = await resolveControlIdentity(
    tx,
    principal,
    workspace.ownerId,
  )
  if (
    !(
      canGrantTaskControl({
        userId: principal.userId,
        ownerId: workspace.ownerId,
        active: true,
        support: principal.support,
        granted: false,
      }) && identity.isOwner
    )
  ) {
    throw taskForbiddenException()
  }
  return workspace
}

const resolveApiAccess = async (input: {
  workspaceId: string
  token: ApiToken
  write: boolean
}): Promise<TaskApiAccess> => {
  const { workspaceId, token, write } = input
  const load = async (tx: DatabaseClient): Promise<TaskApiAccess> => {
    const binding = await control.findDelegation(
      tx,
      workspaceId,
      token.id,
      write,
    )
    if (!binding) {
      return { personal: false }
    }
    const workspace = await taskRepository.findWorkspace({ workspaceId, tx })
    const principal = delegatedTaskPrincipal({
      workspaceId,
      token: {
        ...token,
        permission: workspaceApiTokenPermissions.parse(token.permission),
      },
      delegation: binding.binding,
      active: Boolean(binding.activeMemberId),
      write,
    })
    if (!(principal && workspace)) {
      throw taskForbiddenException()
    }
    const identity = await resolveControlIdentity(
      tx,
      principal,
      workspace.ownerId,
      write,
      write,
    )
    return {
      personal: true,
      principal,
      actor: {
        kind: "user",
        userId: principal.userId,
        isOwner: identity.isOwner,
        isWorkspaceAdmin: identity.isWorkspaceAdmin,
        tokenId: principal.tokenId ?? undefined,
      },
      accessScope: identity.accessScope,
      manage: identity.manage,
    }
  }
  if (write) {
    return await db.transaction(load)
  }
  return await db.transaction(load, {
    isolationLevel: "repeatable read",
    accessMode: "read only",
  })
}

const requirePrincipal = async (principal: TaskPrincipal, write: boolean) => {
  const workspace = await taskRepository.findWorkspace({
    workspaceId: principal.workspaceId,
  })
  if (!workspace) {
    throw taskForbiddenException()
  }
  return await db.transaction(
    async (tx) =>
      await resolveControlIdentity(
        tx,
        principal,
        workspace.ownerId,
        write,
        write,
      ),
    write
      ? undefined
      : { isolationLevel: "repeatable read", accessMode: "read only" },
  )
}

const listReviewers = async (principal: TaskPrincipal) => {
  await requirePrincipal(principal, false)
  const workspace = await taskRepository.findWorkspace({
    workspaceId: principal.workspaceId,
  })
  if (!workspace) {
    throw taskForbiddenException()
  }
  const rows = await db.transaction(
    async (tx) =>
      await control.listReviewers(tx, principal.workspaceId, workspace.ownerId),
    { isolationLevel: "repeatable read", accessMode: "read only" },
  )
  return rows.map((row) => ({ userId: row.userId, name: row.name ?? "" }))
}

const getSettings = async (principal: TaskPrincipal) => {
  await requirePrincipal(principal, false)
  const workspace = await taskRepository.findWorkspace({
    workspaceId: principal.workspaceId,
  })
  const stored = await db.transaction(
    async (tx) => await control.getSettings(tx, principal.workspaceId),
    { isolationLevel: "repeatable read", accessMode: "read only" },
  )
  return {
    timezone: workspace?.timezone ?? "UTC",
    ...taskScheduleSchema.parse(stored ?? defaultTaskSchedule()),
  }
}

const updateSettings = async (
  principal: TaskPrincipal,
  input: {
    managerWeek: unknown
    supervisorWeek: unknown
    warningMinutes: number
    responseMinutes: number
  },
) => {
  const schedule = taskScheduleSchema.parse(input)
  const saved = await db.transaction(async (tx) => {
    const workspace = await requireOwner(tx, principal)
    const row = await control.saveSettings(tx, {
      workspaceId: principal.workspaceId,
      ...schedule,
    })
    await control.audit(tx, {
      workspaceId: principal.workspaceId,
      userId: principal.userId,
      action: "task.control.settings",
      detail: JSON.stringify({ tokenId: principal.tokenId }),
      source: principal.tokenId ? "api" : "session",
    })
    return { timezone: workspace.timezone, ...schedule, row }
  })
  return {
    timezone: saved.timezone,
    managerWeek: saved.managerWeek,
    supervisorWeek: saved.supervisorWeek,
    warningMinutes: saved.warningMinutes,
    responseMinutes: saved.responseMinutes,
  }
}

const bindToken = async (
  principal: TaskPrincipal,
  input: { tokenId: string; userId: string },
) => {
  if (principal.tokenId !== null) {
    throw taskForbiddenException()
  }
  return await db.transaction(async (tx) => {
    await requireOwner(tx, principal)
    const token = await control.lockToken(
      tx,
      principal.workspaceId,
      input.tokenId,
    )
    const member = await control.lockMember(
      tx,
      principal.workspaceId,
      input.userId,
    )
    if (
      !(
        token &&
        member &&
        !token.isDefault &&
        token.scopes?.length === 1 &&
        token.scopes[0] === "tasks"
      )
    ) {
      throw taskForbiddenException()
    }
    const bound = await control.bindDelegation(tx, {
      workspaceId: principal.workspaceId,
      tokenId: token.id,
      userId: input.userId,
      memberId: member.id,
      grantedByUserId: principal.userId,
    })
    if (!bound) {
      throw new ChatbotXException("Token is already bound", "CONFLICT", 409)
    }
    await control.audit(tx, {
      workspaceId: principal.workspaceId,
      userId: principal.userId,
      action: "task.control.bind",
      detail: JSON.stringify({ tokenId: token.id, userId: input.userId }),
      source: "session",
    })
    return { tokenId: token.id, userId: input.userId }
  })
}

const listTokenBindings = async (principal: TaskPrincipal) => {
  if (principal.tokenId !== null) {
    throw taskForbiddenException()
  }
  return await db.transaction(async (tx) => {
    await requireOwner(tx, principal)
    return await control.listDelegations(tx, principal.workspaceId)
  })
}

const revokeBoundToken = async (
  workspaceId: string,
  tokenId: string,
  tx: DatabaseClient,
) => {
  await workspaceApiTokenRepository.deleteByIdForWorkspace(
    { id: tokenId, workspaceId },
    tx,
  )
}

const unbindToken = async (principal: TaskPrincipal, tokenId: string) => {
  if (principal.tokenId !== null) {
    throw taskForbiddenException()
  }
  await db.transaction(async (tx) => {
    await requireOwner(tx, principal)
    const binding = await control.findDelegation(
      tx,
      principal.workspaceId,
      tokenId,
    )
    if (!binding) {
      throw notFoundException("Task token binding not found")
    }
    await revokeBoundToken(principal.workspaceId, tokenId, tx)
    await control.audit(tx, {
      workspaceId: principal.workspaceId,
      userId: principal.userId,
      action: "task.control.unbind",
      detail: JSON.stringify({ tokenId }),
      source: "session",
    })
  })
  try {
    await invalidateCacheByTags([
      workspaceApiTokenCacheTag(principal.workspaceId),
    ])
  } catch {
    // Cache TTL bounds a missed invalidation after the token row is gone.
  }
}

const disableDelegationsForUser = async (
  tx: DatabaseClient,
  workspaceId: string,
  userId: string,
) => {
  const rows = await control.listDelegationsForUser(tx, workspaceId, userId)
  for (const row of rows) {
    await revokeBoundToken(workspaceId, row.tokenId, tx)
  }
  return rows.map((row) => row.tokenId)
}

export const taskAllowedActions = (input: {
  principal: TaskPrincipal
  manage: boolean
  task: TaskView
}) => {
  const { principal, manage, task } = input
  const open = task.status === "todo" || task.status === "in_progress"
  const request = task.request
  const assignee = task.assigneeUserId === principal.userId
  const reviewer = request?.reviewerUserId === principal.userId
  const requester = request?.requesterUserId === principal.userId
  return {
    submitReview: open && assignee && !request,
    submitDecision: open && assignee && !request,
    claim: Boolean(
      open &&
        manage &&
        request &&
        !reviewer &&
        !requester &&
        task.assigneeUserId !== principal.userId,
    ),
    reply: Boolean(open && manage && request?.phase === "waiting" && reviewer),
    supplement: Boolean(
      open &&
        assignee &&
        request?.phase === "clarification" &&
        request.kind === "decision",
    ),
    intervene: manage && (open || task.status === "done"),
  }
}

export const taskControlService = {
  setGrant,
  intervene,
  resolveApiAccess,
  listReviewers,
  getSettings,
  updateSettings,
  bindToken,
  listTokenBindings,
  unbindToken,
  disableDelegationsForUser,
  requirePrincipal,
}
