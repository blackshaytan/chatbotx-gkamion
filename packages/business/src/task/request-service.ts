import { type DatabaseClient, db } from "@chatbotx.io/database/client"
import type {
  InternalMessageAttachment,
  TaskSystemEvent,
} from "@chatbotx.io/database/partials"
import {
  taskControlRepository as control,
  type InternalMessageInsert,
  internalThreadRepository,
  taskRequestRepository as requests,
  type TaskWithRelations,
  taskRepository,
} from "@chatbotx.io/database/repositories"
import type { TaskRequestModel } from "@chatbotx.io/database/types"
import { RealtimeEventType } from "@chatbotx.io/partysocket-config"
import {
  ChatbotXException,
  notFoundException,
  validationException,
} from "../errors"
import { resolveTaskAttachments } from "../internal-thread/attachments"
import { systemMessageRow } from "../internal-thread/message-rows"
import { publishToWorkspaceParty } from "../platform/realtime-broadcast"
import type { TaskPrincipal } from "./actor"
import {
  buildTaskChangeEvents,
  buildTaskUpdateSet,
  prepareTaskPatch,
  requireTaskText,
} from "./changes"
import { resolveControlIdentity } from "./control-identity"
import { closeExecutionInterval } from "./execution"
import { taskForbiddenException } from "./permissions"
import {
  replyState,
  resumeWaiting,
  stopWaiting,
  type TaskReply,
} from "./request-state"
import { taskService } from "./service"
import type { TaskPatch } from "./types"
import { defaultTaskSchedule, taskScheduleSchema } from "./work-calendar"

type Base = { principal: TaskPrincipal; id: string }
type Current = Base & { requestId: string; revision: number }
type Content = { text: string; attachments?: { key: string; name: string }[] }
type Submit = Base &
  Content & { kind: TaskRequestModel["kind"]; reviewerUserId: string }
type Reply = Current & { reply: TaskReply; text?: string; dueAt?: Date }
type Command =
  | (Submit & { action: "submit" })
  | (Current & { action: "claim" })
  | (Reply & { action: "reply" })
  | (Current & Content & { action: "supplement" })
type Context = {
  tx: DatabaseClient
  task: TaskWithRelations
  ownerId: string
  timezone: string
  manage: boolean
  now: Date
}
type Change = {
  request: TaskRequestModel
  action: NonNullable<TaskSystemEvent["requestAction"]>
  recipient: string
  text?: string
  patch?: TaskPatch
}

const conflict = () =>
  new ChatbotXException("Task request has changed", "CONFLICT", 409)

const submit = async (ctx: Context, input: Submit): Promise<Change> => {
  const { tx, task, ownerId, timezone, now } = ctx
  const { userId, workspaceId } = input.principal
  const { reviewerUserId, kind } = input
  if (userId !== task.assigneeUserId || reviewerUserId === userId) {
    throw taskForbiddenException()
  }
  const reviewer = await resolveControlIdentity(
    tx,
    { workspaceId, userId: reviewerUserId, tokenId: null, support: false },
    ownerId,
  )
  if (!reviewer.manage) {
    throw taskForbiddenException()
  }
  const text = requireTaskText("text", input.text)
  const schedule = taskScheduleSchema.parse(
    (await control.getSettings(tx, workspaceId)) ?? defaultTaskSchedule(),
  )
  const calendarSnapshot = {
    timezone,
    week: schedule.supervisorWeek,
    warningMinutes: schedule.warningMinutes,
    responseMinutes: schedule.responseMinutes,
  }
  const request = await requests.insert(tx, {
    workspaceId,
    taskId: task.id,
    kind,
    requesterUserId: userId,
    reviewerUserId,
    calendarSnapshot,
    ...resumeWaiting({ calendarSnapshot, elapsedMs: 0 }, now),
  })
  return {
    request,
    action: kind,
    text,
    recipient: reviewerUserId,
  }
}

const advance = async (
  tx: DatabaseClient,
  current: TaskRequestModel,
  change: Parameters<typeof requests.advance>[2],
) => {
  const updated = await requests.advance(tx, current, change)
  if (!updated) {
    throw conflict()
  }
  return updated
}

const reply = async (
  ctx: Context,
  current: TaskRequestModel,
  input: Reply,
): Promise<Change> => {
  const { tx, now, task } = ctx
  if (current.reviewerUserId !== input.principal.userId) {
    throw taskForbiddenException()
  }
  if (current.phase !== "waiting") {
    throw conflict()
  }
  const action = input.reply
  const next = replyState(current.kind, action)
  if (!next) {
    throw validationException("reply", "Invalid answer for this request")
  }
  const text =
    action === "clarify" || action === "rework" || input.text !== undefined
      ? requireTaskText("text", input.text)
      : undefined
  const patch: TaskPatch = { status: next.status }
  if (action === "rework") {
    if (!(input.dueAt && input.dueAt > now)) {
      throw validationException("dueAt", "A future deadline is required")
    }
    patch.dueAt = input.dueAt
  }
  const request = await advance(tx, current, {
    ...stopWaiting(current, now),
    phase: next.phase,
    resolvedAt: action === "clarify" ? null : now,
    outcome: action === "clarify" ? null : action,
  })
  return {
    request,
    action,
    text,
    recipient: task.assigneeUserId ?? current.requesterUserId,
    patch,
  }
}

const transition = async (
  ctx: Context,
  current: TaskRequestModel | null,
  input: Command,
): Promise<Change> => {
  const { tx, task, now, manage } = ctx
  const { userId } = input.principal
  if (input.action === "submit") {
    if (current) {
      throw conflict()
    }
    return await submit(ctx, input)
  }
  if (
    !current ||
    current.id !== input.requestId ||
    current.revision !== input.revision
  ) {
    throw conflict()
  }
  if (input.action === "supplement") {
    if (userId !== task.assigneeUserId) {
      throw taskForbiddenException()
    }
    if (current.phase !== "clarification" || current.kind !== "decision") {
      throw conflict()
    }
    const text = requireTaskText("text", input.text)
    const request = await advance(tx, current, {
      phase: "waiting",
      ...resumeWaiting(current, now),
    })
    return {
      request,
      action: "supplement",
      text,
      recipient: current.reviewerUserId,
    }
  }
  if (
    !manage ||
    current.requesterUserId === userId ||
    task.assigneeUserId === userId
  ) {
    throw taskForbiddenException()
  }
  if (input.action === "claim") {
    if (current.reviewerUserId === userId) {
      throw conflict()
    }
    const request = await advance(tx, current, { reviewerUserId: userId })
    return { request, action: "claim", recipient: current.requesterUserId }
  }
  return await reply(ctx, current, input)
}

const persist = async (
  ctx: Context,
  change: Change,
  current: TaskRequestModel | null,
  principal: TaskPrincipal,
  attachments: InternalMessageAttachment[],
) => {
  const { tx, task, now } = ctx
  const { request, action, recipient, text, patch } = change
  const { workspaceId, userId, tokenId } = principal
  const eventKey = `${request.id}:${request.revision}:${action}`
  const dueEvents: InternalMessageInsert[] = []
  const set: ReturnType<typeof buildTaskUpdateSet> = {}
  if (patch) {
    const prepared = prepareTaskPatch(
      task,
      patch,
      now,
      action === "rework" ? text : undefined,
    )
    Object.assign(set, buildTaskUpdateSet(task, prepared, now))
    if (action === "rework") {
      set.needsNewDue = false
      // The queue derives the original deadline and reschedule count from due events.
      for (const event of buildTaskChangeEvents(task, prepared, userId)) {
        if (event.type === "due") {
          dueEvents.push({
            ...systemMessageRow({
              workspaceId,
              threadId: task.threadId,
              authorLabel: null,
              event,
            }),
            dedupeKey: `${eventKey}:due`,
          })
        }
      }
    }
  }
  const attribution =
    action === "claim"
      ? {}
      : await closeExecutionInterval(
          tx,
          task,
          now,
          current?.waitingSince ?? null,
          set,
        )
  if (Object.keys(set).length) {
    await taskRepository.update({ tx, workspaceId, id: task.id, set })
  }
  const row = systemMessageRow({
    workspaceId,
    threadId: task.threadId,
    authorLabel: null,
    text,
    byTokenId: tokenId ?? undefined,
    event: {
      type: "request",
      ...attribution,
      requestId: request.id,
      revision: request.revision,
      requestAction: action,
      byUserId: userId,
      from: task.status,
      to: patch?.status ?? task.status,
    },
  })
  await internalThreadRepository.insertMessages({
    tx,
    rows: [...dueEvents, { ...row, dedupeKey: eventKey, attachments }],
  })
  await requests.enqueue(tx, {
    workspaceId,
    taskId: task.id,
    eventKey,
    recipientUserId: recipient,
    kind: action,
  })
}

const execute = async (input: Command) => {
  const { principal, id } = input
  const { workspaceId } = principal
  let attachments: InternalMessageAttachment[] = []
  if ("attachments" in input && input.attachments?.length) {
    if (input.action === "submit" && input.kind !== "decision") {
      throw validationException(
        "attachments",
        "Only questions support attachments",
      )
    }
    attachments = await resolveTaskAttachments({
      workspaceId,
      taskId: id,
      items: input.attachments,
    })
  }
  const result = await db.transaction(async (tx) => {
    const workspace = await control.lockWorkspace(tx, workspaceId)
    if (!workspace) {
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
    const current = await requests.lockActive(tx, workspaceId, id)
    const { manage, accessScope } = await resolveControlIdentity(
      tx,
      principal,
      workspace.ownerId,
    )
    if (task.status !== "todo" && task.status !== "in_progress") {
      throw conflict()
    }
    const ctx = { tx, task, manage, ...workspace, now: new Date() }
    const change = await transition(ctx, current, input)
    await persist(ctx, change, current, principal, attachments)
    const view = await taskService.get({ workspaceId, id, accessScope }, tx)
    return { task: view, request: change.request }
  })
  publishToWorkspaceParty(workspaceId, {
    eventType: RealtimeEventType.taskCommentsChanged,
    data: { taskId: id },
  })
  publishToWorkspaceParty(workspaceId, {
    eventType: RealtimeEventType.taskChanged,
    data: { taskId: id },
  })
  return result
}

export const taskRequestService = {
  submit: (input: Submit) => execute({ ...input, action: "submit" }),
  claim: (input: Current) => execute({ ...input, action: "claim" }),
  reply: (input: Reply) => execute({ ...input, action: "reply" }),
  supplement: (input: Current & Content) =>
    execute({ ...input, action: "supplement" }),
}
