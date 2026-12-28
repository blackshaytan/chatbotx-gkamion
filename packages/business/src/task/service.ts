import { type DatabaseClient, db } from "@chatbotx.io/database/client"
import {
  isValidTaskBucketFilter,
  OPEN_TASK_STATUSES,
  TASK_LIMITS,
  type TaskBucket,
  type TaskDueFilter,
  type TaskPriority,
  type TaskStatus,
  type TaskSystemEvent,
} from "@chatbotx.io/database/partials"
import {
  createMessageRepository,
  getSafeSinceTime,
  inboxTeamMemberRepository,
  internalThreadRepository,
  type TaskAssignmentRow,
  type TaskCallbackInsert,
  type TaskListFilter,
  type TaskRequestState,
  type TaskTargetInsert,
  type TaskWithRelations,
  taskCallbackRepository,
  taskControlRepository,
  taskRepository,
  taskRequestRepository,
  workspaceApiTokenRepository,
} from "@chatbotx.io/database/repositories"
import { BaseService } from "../base.service"
import type { ContactAccessScope } from "../contact/service"
import {
  ChatbotXException,
  notFoundException,
  validationException,
} from "../errors"
import {
  resolveTaskAttachments,
  uploadTaskAttachment,
} from "../internal-thread/attachments"
import { systemMessageRow } from "../internal-thread/message-rows"
import { internalThreadService } from "../internal-thread/service"
import {
  type TaskMessageView,
  toTaskMessageView,
} from "../internal-thread/view"
import { formatCommentExcerpt } from "../notification/excerpt"
import {
  notificationService,
  notifyTaskSafeLazy,
} from "../notification/service"
import { actorLabel, actorTokenId, actorUserId, type TaskActor } from "./actor"
import {
  assertRemindBeforeDue,
  buildTaskChangeEvents,
  buildTaskUpdateSet,
  encodeAssignee,
  prepareTaskPatch,
  requireTaskText,
} from "./changes"
import { queueWindow, resolveTaskDueWindow } from "./due-window"
import { accountExecution, closeExecutionInterval } from "./execution"
import {
  buildNotifyEventsFromChanges,
  expandMentionUserIds,
  listAssigneeUserIds,
  pickDueChangeBounds,
  pickStatusChangeBounds,
} from "./notifications"
import {
  canDeleteTask,
  canModifyTask,
  taskForbiddenException,
} from "./permissions"
import { loadTaskQueue, type QueuePage, type TaskQueueInput } from "./queue"
import { handOffReviews } from "./reviewer-handoff"
import type { TaskAssignee, TaskPatch } from "./types"
import { type TaskTargetVisibility, type TaskView, toTaskView } from "./view"
import { taskCalendar, taskScheduleSchema } from "./work-calendar"

export type TaskTargetsInput = {
  contactId?: string
  conversationId?: string
  messageId?: string
}

export type CreateTaskCallbackInput = Pick<
  TaskCallbackInsert,
  | "externalRequestId"
  | "phoneRaw"
  | "phoneNumber"
  | "reason"
  | "requestType"
  | "requestedAt"
  | "attempts"
>

export type CreateTaskInput = {
  workspaceId: string
  actor: TaskActor
  title: string
  description?: string | null
  priority?: TaskPriority
  dueAt?: Date | null
  remindAt?: Date | null
  assignee: TaskAssignee
  watcherUserIds?: string[]
  targets?: TaskTargetsInput
  accessScope?: TaskAccessScope
  /**
   * Internal: set only by `callbackTaskService`, which handles the unique
   * violation raised when the request already has a task.
   */
  callback?: CreateTaskCallbackInput
}

export type TaskAccessScope = ContactAccessScope & { hideTargets?: boolean }

type TaskWrite = {
  workspaceId: string
  id: string
  actor: TaskActor
  accessScope?: TaskAccessScope
}

type TaskEdit = TaskWrite & { patch: TaskPatch; reason?: string }

export type ListTasksInput = {
  workspaceId: string
  page: number
  perPage: number
  status?: TaskStatus | "open"
  priority?: TaskPriority
  due?: TaskDueFilter
  bucket?: TaskBucket
  q?: string
  assigneeUserId?: string
  assigneeTeamId?: string
  teamMemberUserId?: string
  createdByUserId?: string
  watcherUserId?: string
  contactId?: string
  conversationId?: string
  accessScope?: TaskAccessScope
  now?: Date
  requestState?: TaskRequestState
  waiting?: boolean
}

export type TaskFilterInput = Omit<ListTasksInput, "page" | "perPage">

type Paged<T> = { data: T[]; pageCount: number }

const unique = (ids: string[]): string[] => [...new Set(ids)]

const toStatuses = (
  status: ListTasksInput["status"],
): TaskStatus[] | undefined => {
  if (!status) {
    return
  }
  return status === "open" ? [...OPEN_TASK_STATUSES] : [status]
}

const isOpenStatus = (status: TaskStatus): boolean =>
  (OPEN_TASK_STATUSES as readonly TaskStatus[]).includes(status)

class TaskService extends BaseService {
  async create(input: CreateTaskInput): Promise<TaskView> {
    const { workspaceId, actor, assignee } = input
    const dueAt = input.dueAt ?? null
    const remindAt = input.remindAt ?? null
    assertRemindBeforeDue(remindAt, dueAt)

    const watcherUserIds = await this.resolveWatchers({
      workspaceId,
      explicit: input.watcherUserIds ?? [],
      implicit: [
        ...(actor.kind === "user" ? [actor.userId] : []),
        ...(assignee.type === "user" ? [assignee.userId] : []),
      ],
    })
    const targets = await this.resolveTargets(workspaceId, input.targets)
    const event: TaskSystemEvent = {
      type: "created",
      from: null,
      to: null,
      byUserId: actorUserId(actor),
    }

    const taskId = await db.transaction(async (tx) => {
      await taskControlRepository.lockWorkspace(tx, workspaceId)
      await this.assertAssignable(workspaceId, assignee, tx)
      const thread = await internalThreadRepository.insertThread({
        workspaceId,
        tx,
      })
      const task = await taskRepository.insertTask({
        values: {
          workspaceId,
          threadId: thread.id,
          title: input.title,
          executionHistoryIncomplete: false,
          executionAccountedAt: new Date(),
          description: input.description ?? null,
          priority: input.priority ?? "normal",
          dueAt,
          remindAt,
          assigneeUserId: assignee.type === "user" ? assignee.userId : null,
          assigneeTeamId: assignee.type === "team" ? assignee.teamId : null,
          createdByUserId: actorUserId(actor),
          createdBySource: actor.kind,
          createdByLabel: actorLabel(actor),
        },
        tx,
      })
      if (input.callback) {
        await taskCallbackRepository.insert({
          values: { ...input.callback, workspaceId, taskId: task.id },
          tx,
        })
      }
      await this.addWatcherRows({
        taskId: task.id,
        threadId: thread.id,
        userIds: watcherUserIds,
        tx,
      })
      await taskRepository.insertTargets({
        rows: targets.map((target) => ({ taskId: task.id, ...target })),
        tx,
      })
      await internalThreadRepository.insertMessages({
        rows: [
          systemMessageRow({
            workspaceId,
            threadId: thread.id,
            event,
            authorLabel: actorLabel(actor),
            byTokenId: actorTokenId(actor),
          }),
        ],
        tx,
      })
      return task.id
    })

    await this.audit("create", `created a task (#${taskId})`)
    await notifyTaskSafeLazy(async () => {
      const assigneeUserIds = await listAssigneeUserIds({
        workspaceId,
        assigneeUserId: assignee.type === "user" ? assignee.userId : null,
        assigneeTeamId: assignee.type === "team" ? assignee.teamId : null,
      })
      if (assigneeUserIds.length === 0) {
        return null
      }
      return {
        workspaceId,
        task: {
          id: taskId,
          title: input.title,
          assigneeUserId: assignee.type === "user" ? assignee.userId : null,
          assigneeTeamId: assignee.type === "team" ? assignee.teamId : null,
          createdByUserId: actorUserId(actor),
        },
        actor,
        events: [{ kind: "assigned", userIds: assigneeUserIds }],
      }
    })
    return await this.get({
      workspaceId,
      id: taskId,
      accessScope: input.accessScope,
    })
  }

  async get(
    input: {
      workspaceId: string
      id: string
      accessScope?: TaskAccessScope
      viewerUserId?: string
    },
    tx?: DatabaseClient,
  ): Promise<TaskView> {
    const task = await this.findOrFail(input, tx)
    const [view] = await this.toViews(
      input.workspaceId,
      [task],
      input.accessScope,
      input.viewerUserId,
      tx,
    )
    return view
  }

  async queue(input: TaskQueueInput): Promise<QueuePage> {
    const { workspaceId, bucket, page, perPage, accessScope, viewerUserId } =
      input
    if (page !== 1 && !bucket) {
      throw validationException("page", "Select a queue bucket before paging")
    }
    const reference = input.asOf ? new Date(input.asOf) : undefined
    if (reference && (page <= 1 || Number.isNaN(reference.getTime()))) {
      throw validationException("asOf", "Invalid queue page reference time")
    }
    return await db.transaction(
      async (tx) => {
        const asOf = reference ?? input.now ?? new Date()
        const workspace = await taskRepository.findWorkspace({
          workspaceId,
          tx,
        })
        const filter = await this.resolveFilter(
          { ...input, bucket: undefined, status: "open" },
          tx,
        )
        return await loadTaskQueue({
          asOf,
          timezone: workspace?.timezone ?? "UTC",
          filter,
          bucket,
          page,
          perPage,
          tx,
          toViews: (rows) =>
            this.toViews(
              workspaceId,
              rows,
              accessScope,
              viewerUserId,
              tx,
              asOf,
            ),
        })
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    )
  }

  async list(
    input: ListTasksInput & { viewerUserId?: string },
  ): Promise<Paged<TaskView>> {
    const { workspaceId, page, perPage, accessScope } = input
    const filter = await this.resolveFilter(input)
    if (!filter) {
      return { data: [], pageCount: 0 }
    }

    const { rows, total } = await taskRepository.list({
      filter,
      limit: perPage,
      offset: (page - 1) * perPage,
    })
    return {
      data: await this.toViews(
        workspaceId,
        rows,
        accessScope,
        input.viewerUserId,
        undefined,
        input.now,
      ),
      pageCount: Math.ceil(total / perPage),
    }
  }

  async count(input: TaskFilterInput): Promise<{ total: number }> {
    const filter = await this.resolveFilter(input)
    if (!filter) {
      return { total: 0 }
    }
    const total = await taskRepository.count({ filter })
    return { total }
  }

  async take(input: TaskWrite & { userId: string }): Promise<TaskView> {
    return await this.transition(
      {
        ...input,
        patch: { assignee: { type: "user", userId: input.userId } },
      },
      { takeUserId: input.userId },
    )
  }

  private async assertCanTake(
    task: TaskWithRelations,
    actor: TaskActor,
    userId: string,
    tx: DatabaseClient,
  ) {
    if (actor.kind === "user" && actor.userId !== userId && !actor.isOwner) {
      throw taskForbiddenException()
    }
    if (!task.assigneeTeamId) {
      throw new ChatbotXException(
        "Task is not assigned to a team",
        "CONFLICT",
        409,
      )
    }
    if (!isOpenStatus(task.status)) {
      throw new ChatbotXException("Task is closed", "CONFLICT", 409)
    }
    const teamMemberIds = await inboxTeamMemberRepository.listUserIdsByTeamId({
      workspaceId: task.workspaceId,
      inboxTeamId: task.assigneeTeamId,
      tx,
    })
    if (!teamMemberIds.includes(userId)) {
      throw validationException("userId", "Member is not in the assignee team")
    }
  }

  async update(input: TaskEdit): Promise<TaskView> {
    return await this.transition(input)
  }

  async complete(input: TaskWrite & { result?: string }): Promise<TaskView> {
    return await this.transition(
      { ...input, patch: { status: "done" } },
      { result: input.result },
    )
  }

  private async transition(
    input: TaskEdit,
    options: { takeUserId?: string; result?: string } = {},
  ): Promise<TaskView> {
    const { workspaceId, id, actor } = input
    const change = await db.transaction(async (tx) => {
      if (input.patch.assignee) {
        await taskControlRepository.lockWorkspace(tx, workspaceId)
      }
      const task = await this.findOrFail({ workspaceId, id }, tx)
      if (options.takeUserId === undefined) {
        await this.assertCanModify(workspaceId, task, actor, tx)
      } else {
        await this.assertCanTake(task, actor, options.takeUserId, tx)
      }
      if (input.patch.assignee) {
        await this.assertAssignable(workspaceId, input.patch.assignee, tx)
      }
      const closing =
        input.patch.status === "done" || input.patch.status === "canceled"
      if (
        closing &&
        task.requiresReview &&
        task.status !== input.patch.status
      ) {
        throw new ChatbotXException(
          "Task requires an accepted review",
          "CONFLICT",
          409,
        )
      }
      const boundary =
        input.patch.status ||
        input.patch.assignee ||
        input.patch.dueAt !== undefined
      const active = boundary
        ? await taskRequestRepository.lockActive(tx, workspaceId, id)
        : null
      if (closing && active) {
        throw new ChatbotXException(
          "Resolve the active task request first",
          "CONFLICT",
          409,
        )
      }
      const result =
        input.patch.status === "done" &&
        (actor.kind === "user" || options.result !== undefined)
          ? requireTaskText("result", options.result)
          : null
      const now = new Date()
      const patch = prepareTaskPatch(task, input.patch, now, input.reason)
      const set = buildTaskUpdateSet(task, patch, now)
      if (Object.keys(set).length === 0) {
        return null
      }
      const byUserId = actorUserId(actor)
      const events = buildTaskChangeEvents(task, patch, byUserId)
      if (
        set.status ||
        set.dueAt !== undefined ||
        set.assigneeUserId !== undefined
      ) {
        Object.assign(
          events[0],
          await closeExecutionInterval(
            tx,
            task,
            now,
            active?.waitingSince ?? null,
            set,
          ),
        )
      }
      if (set.status === "done" && result) {
        events.push({ type: "result", from: task.status, to: "done", byUserId })
      }
      await taskRepository.update({ workspaceId, id, set, tx })
      if (set.assigneeUserId) {
        await this.addWatcherRows({
          taskId: id,
          threadId: task.threadId,
          userIds: [set.assigneeUserId],
          tx,
        })
      }
      if (events.length) {
        const text = { result, due: input.reason?.trim() }
        await internalThreadRepository.insertMessages({
          rows: events.map((event) =>
            systemMessageRow({
              workspaceId,
              threadId: task.threadId,
              event,
              byTokenId: actorTokenId(actor),
              text:
                event.type === "due" || event.type === "result"
                  ? text[event.type]
                  : null,
              authorLabel: actorLabel(actor),
            }),
          ),
          tx,
        })
      }
      return { task, set, events }
    })
    if (change) {
      const { task, set, events } = change
      await this.audit("update", `updated a task (#${id})`)
      await notifyTaskSafeLazy(async () => {
        const notifyEvents = await buildNotifyEventsFromChanges({
          workspaceId,
          events,
        })
        if (notifyEvents.length === 0) {
          return null
        }
        const statusBounds = pickStatusChangeBounds(events)
        const dueBounds = pickDueChangeBounds(events)
        return {
          workspaceId,
          task: {
            id,
            title: input.patch.title ?? task.title,
            assigneeUserId:
              set.assigneeUserId === undefined
                ? task.assigneeUserId
                : set.assigneeUserId,
            assigneeTeamId:
              set.assigneeTeamId === undefined
                ? task.assigneeTeamId
                : set.assigneeTeamId,
            createdByUserId: task.createdByUserId,
          },
          actor,
          events: notifyEvents,
          from: statusBounds?.from ?? dueBounds?.from ?? null,
          to: statusBounds?.to ?? dueBounds?.to ?? null,
        }
      })
    }
    return await this.get({ workspaceId, id, accessScope: input.accessScope })
  }

  async correctResult(
    input: TaskWrite & { messageId: string; result: string },
  ): Promise<TaskMessageView> {
    const { workspaceId, id, actor, messageId } = input
    const text = requireTaskText("result", input.result)
    const message = await db.transaction(async (tx) => {
      const task = await this.findOrFail({ workspaceId, id }, tx)
      await this.assertCanModify(workspaceId, task, actor, tx)
      const threadId = task.threadId
      const original = await internalThreadRepository.findMessage({
        workspaceId,
        threadId,
        id: messageId,
        tx,
      })
      const event = original?.systemEvent
      if (
        original?.kind !== "system" ||
        original.deletedAt ||
        event?.type !== "result" ||
        event.requestId
      ) {
        throw notFoundException("Task result not found")
      }
      const isAuthor =
        (actor.kind === "user" && actor.userId === original.authorUserId) ||
        (actorTokenId(actor) && actorTokenId(actor) === event.byTokenId)
      if (!isAuthor) {
        throw taskForbiddenException()
      }
      const [correction] = await internalThreadRepository.insertMessages({
        rows: [
          systemMessageRow({
            workspaceId,
            threadId,
            text,
            authorLabel: actorLabel(actor),
            byTokenId: actorTokenId(actor),
            event: {
              type: "result",
              byUserId: actorUserId(actor),
              correctionOf: event.correctionOf ?? original.id,
              from: null,
              to: null,
            },
          }),
        ],
        tx,
      })
      return toTaskMessageView(correction)
    })
    await this.audit("update", `corrected a task result (#${id})`)
    return message
  }

  async delete(input: {
    workspaceId: string
    id: string
    actor: TaskActor
  }): Promise<void> {
    const { workspaceId, id, actor } = input
    const task = await this.findOrFail({ workspaceId, id })
    if (!canDeleteTask({ actor, task })) {
      throw taskForbiddenException()
    }
    await db.transaction(async (tx) => {
      await notificationService.deleteForTask({
        workspaceId,
        taskId: id,
        tx,
      })
      await taskRepository.deleteWithThread({
        workspaceId,
        id,
        threadId: task.threadId,
        tx,
      })
    })
    await this.audit("delete", `deleted a task (#${id})`)
  }

  async addWatcher(input: {
    workspaceId: string
    id: string
    userId: string
    actor: TaskActor
    accessScope?: TaskAccessScope
  }): Promise<TaskView> {
    const { workspaceId, id, userId, actor } = input
    const task = await this.findOrFail({ workspaceId, id })
    if (actorUserId(actor) !== userId) {
      await this.assertCanModify(workspaceId, task, actor)
    }
    const [member] = await this.resolveWatchers({
      workspaceId,
      explicit: [userId],
      implicit: [],
    })
    await db.transaction(async (tx) => {
      await this.addWatcherRows({
        taskId: id,
        threadId: task.threadId,
        userIds: [member],
        tx,
      })
    })
    return await this.get({ workspaceId, id, accessScope: input.accessScope })
  }

  async removeWatcher(input: {
    workspaceId: string
    id: string
    userId: string
    actor: TaskActor
  }): Promise<void> {
    const { workspaceId, id, userId, actor } = input
    const task = await this.findOrFail({ workspaceId, id })
    if (actorUserId(actor) !== userId) {
      await this.assertCanModify(workspaceId, task, actor)
    }
    await db.transaction(async (tx) => {
      await taskRepository.deleteWatcher({ taskId: id, userId, tx })
      await internalThreadRepository.deleteMember({
        threadId: task.threadId,
        userId,
        tx,
      })
    })
  }

  async listComments(input: {
    workspaceId: string
    id: string
    page: number
    perPage: number
  }): Promise<Paged<TaskMessageView>> {
    const task = await this.findOrFail(input)
    return await internalThreadService.listMessages({
      workspaceId: input.workspaceId,
      threadId: task.threadId,
      page: input.page,
      perPage: input.perPage,
    })
  }

  async addComment(input: {
    workspaceId: string
    id: string
    text: string
    attachments?: { key: string; name: string }[]
    actor: TaskActor
  }): Promise<TaskMessageView> {
    const task = await this.findOrFail(input)
    const attachments = input.attachments?.length
      ? await resolveTaskAttachments({
          workspaceId: input.workspaceId,
          taskId: task.id,
          items: input.attachments,
        })
      : []
    const comment = await db.transaction(async (tx) => {
      const posted = await internalThreadService.postComment({
        workspaceId: input.workspaceId,
        threadId: task.threadId,
        text: input.text,
        attachments,
        actor: input.actor,
        tx,
      })
      await this.addMentionWatchers({
        taskId: task.id,
        threadId: task.threadId,
        userIds: posted.mentions.userIds,
        existingWatcherIds: task.watchers.map((w) => w.userId),
        tx,
      })
      return posted
    })
    await notifyTaskSafeLazy(async () => {
      const mentionUserIds = await expandMentionUserIds({
        workspaceId: input.workspaceId,
        userIds: comment.mentions.userIds,
        teamIds: comment.mentions.teamIds,
      })
      const events = [
        ...(mentionUserIds.length > 0
          ? [{ kind: "mentioned" as const, userIds: mentionUserIds }]
          : []),
        { kind: "commented" as const },
      ]
      return {
        workspaceId: input.workspaceId,
        task: {
          id: task.id,
          title: task.title,
          assigneeUserId: task.assigneeUserId,
          assigneeTeamId: task.assigneeTeamId,
          createdByUserId: task.createdByUserId,
        },
        actor: input.actor,
        events,
        excerpt: formatCommentExcerpt(input.text),
      }
    })
    return comment
  }

  async updateComment(input: {
    workspaceId: string
    id: string
    commentId: string
    text: string
    actor: TaskActor
  }): Promise<TaskMessageView> {
    const task = await this.findOrFail(input)
    const previousMessage = await internalThreadRepository.findMessage({
      workspaceId: input.workspaceId,
      threadId: task.threadId,
      id: input.commentId,
    })
    const comment = await db.transaction(async (tx) => {
      const edited = await internalThreadService.editComment({
        workspaceId: input.workspaceId,
        threadId: task.threadId,
        id: input.commentId,
        text: input.text,
        actor: input.actor,
        tx,
      })
      await this.addMentionWatchers({
        taskId: task.id,
        threadId: task.threadId,
        userIds: edited.mentions.userIds,
        existingWatcherIds: task.watchers.map((w) => w.userId),
        tx,
      })
      return edited
    })
    const previousUsers = new Set(previousMessage?.mentions.userIds ?? [])
    const previousTeams = new Set(previousMessage?.mentions.teamIds ?? [])
    const newUserIds = comment.mentions.userIds.filter(
      (userId) => !previousUsers.has(userId),
    )
    const newTeamIds = comment.mentions.teamIds.filter(
      (teamId) => !previousTeams.has(teamId),
    )
    await notifyTaskSafeLazy(async () => {
      const mentionUserIds = await expandMentionUserIds({
        workspaceId: input.workspaceId,
        userIds: newUserIds,
        teamIds: newTeamIds,
      })
      if (mentionUserIds.length === 0) {
        return null
      }
      return {
        workspaceId: input.workspaceId,
        task: {
          id: task.id,
          title: task.title,
          assigneeUserId: task.assigneeUserId,
          assigneeTeamId: task.assigneeTeamId,
          createdByUserId: task.createdByUserId,
        },
        actor: input.actor,
        events: [{ kind: "mentioned", userIds: mentionUserIds }],
        excerpt: formatCommentExcerpt(input.text),
      }
    })
    return comment
  }

  async deleteComment(input: {
    workspaceId: string
    id: string
    commentId: string
    actor: TaskActor
  }): Promise<TaskMessageView> {
    const task = await this.findOrFail(input)
    const isOwner = input.actor.kind === "user" && input.actor.isOwner
    return await internalThreadService.deleteComment({
      workspaceId: input.workspaceId,
      threadId: task.threadId,
      id: input.commentId,
      actor: input.actor,
      isOwner,
    })
  }

  async uploadAttachment(input: {
    workspaceId: string
    id: string
    file: File
  }): Promise<{ key: string; name: string; size: number; mimeType: string }> {
    const task = await this.findOrFail(input)
    return await uploadTaskAttachment({
      workspaceId: input.workspaceId,
      taskId: task.id,
      file: input.file,
    })
  }

  async markRead(input: {
    workspaceId: string
    id: string
    userId: string
  }): Promise<void> {
    const task = await this.findOrFail(input)
    await internalThreadService.markRead({
      threadId: task.threadId,
      userId: input.userId,
    })
  }

  async findAttachment(input: {
    workspaceId: string
    messageId: string
    index: number
  }): Promise<{
    key: string
    name: string
    mimeType: string
    size: number
  } | null> {
    const message = await internalThreadRepository.findMessage({
      workspaceId: input.workspaceId,
      id: input.messageId,
    })
    if (
      message?.kind !== "comment" ||
      message.deletedAt ||
      message?.workspaceId !== input.workspaceId
    ) {
      return null
    }
    const attachment = message.attachments[input.index]
    if (!attachment) {
      return null
    }
    return {
      key: attachment.key,
      name: attachment.name,
      mimeType: attachment.mimeType,
      size: attachment.size,
    }
  }

  /** A removed member's tasks go to the workspace owner (spec section 8). */
  async reassignFromMember(input: {
    workspaceId: string
    userId: string
    tx?: DatabaseClient
  }): Promise<void> {
    const { workspaceId, userId, tx = db } = input
    const workspace = await taskControlRepository.lockWorkspace(
      tx,
      workspaceId,
      true,
    )
    if (!workspace || workspace.ownerId === userId) {
      return
    }
    await handOffReviews(tx, workspaceId, userId, workspace.ownerId, null)
    const bound = await taskControlRepository.listDelegationsForUser(
      tx,
      workspaceId,
      userId,
    )
    for (const row of bound) {
      await workspaceApiTokenRepository.deleteByIdForWorkspace(
        { id: row.tokenId, workspaceId },
        tx,
      )
    }
    const tasks = await taskRepository.listAssignedToUser({
      workspaceId,
      userId,
      tx,
    })
    await this.assignToOwner({
      workspaceId,
      ownerId: workspace.ownerId,
      timezone: workspace.timezone,
      tasks,
      tx,
    })
    await taskRepository.deleteWatchersForUser({ workspaceId, userId, tx })
    await internalThreadRepository.deleteMembersForUser({
      workspaceId,
      userId,
      tx,
    })
  }

  /** Call before deleting teams: their tasks go to the workspace owner. */
  async reassignFromTeams(input: {
    workspaceId: string
    teamIds: string[]
    tx?: DatabaseClient
  }): Promise<void> {
    const { workspaceId, teamIds, tx = db } = input
    const workspace = await taskControlRepository.lockWorkspace(
      tx,
      workspaceId,
      true,
    )
    if (!workspace) {
      return
    }
    const tasks = await taskRepository.listAssignedToTeams({
      workspaceId,
      teamIds,
      tx,
    })
    await this.assignToOwner({
      workspaceId,
      ownerId: workspace.ownerId,
      timezone: workspace.timezone,
      tasks,
      tx,
    })
  }

  private async assignToOwner(input: {
    workspaceId: string
    ownerId: string
    timezone: string
    tasks: TaskAssignmentRow[]
    tx: DatabaseClient
  }): Promise<void> {
    const { workspaceId, ownerId, tasks, tx } = input
    if (tasks.length === 0) {
      return
    }
    const now = new Date()
    const settings = await taskControlRepository.getSettings(tx, workspaceId)
    const calendar = taskCalendar(
      "manager",
      input.timezone,
      settings ? taskScheduleSchema.parse(settings) : undefined,
    )
    const waiting = await taskRequestRepository.waitingByTask(
      tx,
      workspaceId,
      tasks.map((task) => task.id),
    )
    const history = new Map<string, Partial<TaskSystemEvent>>()
    const clocks = tasks.map((task) => {
      const clock = accountExecution(
        task,
        now,
        calendar,
        waiting.get(task.id) ?? null,
        {},
      )
      const delta = clock.executionOverdueMs - task.executionOverdueMs
      if (delta > 0) {
        history.set(task.id, {
          execution: { assignee: encodeAssignee(task), overdueMs: delta },
        })
      }
      return {
        id: task.id,
        executionOverdueMs: clock.executionOverdueMs,
        needsNewDue: clock.needsNewDue,
      }
    })
    await taskRepository.assignToUser({
      workspaceId,
      clocks,
      now,
      userId: ownerId,
      tx,
    })
    await taskRepository.insertWatchers({
      rows: tasks.map((task) => ({ taskId: task.id, userId: ownerId })),
      tx,
    })
    await internalThreadRepository.insertMembers({
      rows: tasks.map((task) => ({ threadId: task.threadId, userId: ownerId })),
      tx,
    })
    const messages = await internalThreadRepository.insertMessages({
      rows: tasks.map((task) =>
        systemMessageRow({
          workspaceId,
          threadId: task.threadId,
          event: {
            type: "assignee",
            ...history.get(task.id),
            from: encodeAssignee(task),
            to: `user:${ownerId}`,
            byUserId: null,
          },
          authorLabel: null,
        }),
      ),
      tx,
    })
    const messageByThread = new Map(
      messages.map((message) => [message.threadId, message.id]),
    )
    await taskRequestRepository.enqueueMany(
      tx,
      tasks
        .filter((task) => isOpenStatus(task.status))
        .map((task) => {
          const messageId = messageByThread.get(task.threadId)
          if (!messageId) {
            throw new Error("Missing handoff event")
          }
          return {
            workspaceId,
            taskId: task.id,
            recipientUserId: ownerId,
            kind: "assign",
            eventKey: `handoff:${messageId}`,
          }
        }),
    )
  }

  private async findOrFail(
    input: {
      workspaceId: string
      id: string
    },
    lockTx?: DatabaseClient,
  ): Promise<TaskWithRelations> {
    const key = { workspaceId: input.workspaceId, id: input.id }
    const task = await taskRepository.findById(
      lockTx ? { ...key, tx: lockTx, forUpdate: true } : key,
    )
    if (!task) {
      throw notFoundException("Task not found")
    }
    return task
  }

  private async resolveFilter(
    input: TaskFilterInput,
    tx?: DatabaseClient,
  ): Promise<TaskListFilter | null> {
    if (!isValidTaskBucketFilter(input)) {
      throw validationException(
        "bucket",
        "A queue bucket cannot be combined with a due filter or closed status.",
      )
    }
    if (input.waiting && input.bucket) {
      throw validationException(
        "waiting",
        "Waiting tasks are listed separately from a queue bucket.",
      )
    }
    const { workspaceId, bucket, due, now = new Date() } = input
    const q = input.q?.trim()
    const scope = input.accessScope
    if (scope?.hideTargets && (input.conversationId || input.contactId)) {
      return null
    }
    let statuses = toStatuses(input.status)
    const filter: TaskListFilter = {
      workspaceId,
      ...(q && { q, hideTargets: scope?.hideTargets }),
      restrictToAssignedUserId: scope?.restrictToAssignedUserId,
      priority: input.priority,
      assigneeUserId: input.assigneeUserId,
      assigneeTeamId: input.assigneeTeamId,
      createdByUserId: input.createdByUserId,
      watcherUserId: input.watcherUserId,
      contactId: input.contactId,
      conversationId: input.conversationId,
      ...(input.requestState && { requestState: input.requestState }),
    }

    if (input.waiting) {
      filter.waiting = true
      statuses = (statuses ?? [...OPEN_TASK_STATUSES]).filter(isOpenStatus)
      if (statuses.length === 0) {
        return null
      }
    }

    if (input.teamMemberUserId) {
      const teamIds = await taskRepository.listTeamIdsForUser({
        workspaceId,
        userId: input.teamMemberUserId,
        tx,
      })
      if (
        !teamIds.length ||
        (input.assigneeTeamId && !teamIds.includes(input.assigneeTeamId))
      ) {
        return null
      }
      filter.assigneeTeamIds = teamIds
    }

    const dueFilter = bucket ?? due
    if (dueFilter) {
      const workspace = await taskRepository.findWorkspace({ workspaceId })
      const timezone = workspace?.timezone ?? "UTC"
      const { openOnly, ...window } = bucket
        ? queueWindow(bucket, now, timezone)
        : resolveTaskDueWindow({ due: dueFilter, now, timezone })
      Object.assign(filter, window)
      if (openOnly) {
        statuses = (statuses ?? [...OPEN_TASK_STATUSES]).filter(isOpenStatus)
        if (statuses.length === 0) {
          return null
        }
      }
      if (bucket) {
        filter.excludeWaiting = true
      }
    }

    return { ...filter, statuses }
  }

  async renderViews(
    workspaceId: string,
    tasks: TaskWithRelations[],
    accessScope?: TaskAccessScope,
    viewerUserId?: string,
    tx?: DatabaseClient,
    asOf?: Date,
  ) {
    return await this.toViews(
      workspaceId,
      tasks,
      accessScope,
      viewerUserId,
      tx,
      asOf,
    )
  }

  private async toViews(
    workspaceId: string,
    tasks: TaskWithRelations[],
    accessScope?: TaskAccessScope,
    viewerUserId?: string,
    tx?: DatabaseClient,
    asOf: Date = new Date(),
  ): Promise<TaskView[]> {
    if (!tasks.length) {
      return []
    }
    const visibility = await this.targetVisibility(
      workspaceId,
      tasks,
      accessScope,
      tx,
    )
    const requests = await taskRequestRepository.listActiveByTaskIds(
      tx ?? db,
      workspaceId,
      tasks.map((task) => task.id),
    )
    const requestByTask = new Map(
      requests.map((request) => [request.taskId, request]),
    )
    const views = tasks.map((task) =>
      toTaskView(task, visibility, requestByTask.get(task.id), asOf),
    )
    const threadIds = views.map((view) => view.threadId)
    const conversationIds = unique(
      views.flatMap((view) =>
        view.targets.flatMap((t) =>
          t.type === "conversation" && t.id ? [t.id] : [],
        ),
      ),
    )
    const [{ byThread, byConversation }, unread, teamIds] = await Promise.all([
      taskRepository.getCardContext({
        workspaceId,
        threadIds,
        conversationIds,
        tx,
      }),
      viewerUserId
        ? internalThreadService.countUnread({
            workspaceId,
            threadIds,
            userId: viewerUserId,
            tx,
          })
        : null,
      viewerUserId && views.some((task) => task.assigneeTeamId)
        ? taskRepository.listTeamIdsForUser({
            workspaceId,
            userId: viewerUserId,
            tx,
          })
        : [],
    ])
    const viewerTeams = new Set(teamIds)
    return views.map((view) => {
      const stats = byThread.get(view.threadId)
      const conversationId = view.targets.find(
        (t) => t.type === "conversation",
      )?.id
      return {
        ...view,
        ...stats,
        initialDueAt: stats?.initialDueAt ?? view.dueAt,
        channel: conversationId
          ? (byConversation.get(conversationId) ?? null)
          : null,
        ...(unread && { unreadCount: unread.get(view.threadId) ?? 0 }),
        ...(viewerUserId && {
          viewerInTeam: Boolean(
            view.assigneeTeamId && viewerTeams.has(view.assigneeTeamId),
          ),
        }),
      }
    })
  }

  private async targetVisibility(
    workspaceId: string,
    tasks: TaskWithRelations[],
    accessScope?: TaskAccessScope,
    tx?: DatabaseClient,
  ): Promise<TaskTargetVisibility> {
    if (accessScope?.hideTargets) {
      return {
        contactIds: new Set<string>(),
        conversationIds: new Set<string>(),
      }
    }
    const assignedUserId = accessScope?.restrictToAssignedUserId
    if (!assignedUserId) {
      return null
    }
    const targets = tasks.flatMap((task) => task.targets)
    const visible = await taskRepository.listVisibleTargetIds({
      workspaceId,
      assignedUserId,
      tx,
      contactIds: unique(
        targets.flatMap((t) => (t.contactId ? [t.contactId] : [])),
      ),
      conversationIds: unique(
        targets.flatMap((t) => (t.conversationId ? [t.conversationId] : [])),
      ),
    })
    return {
      contactIds: new Set(visible.contactIds),
      conversationIds: new Set(visible.conversationIds),
    }
  }

  private async addMentionWatchers(input: {
    taskId: string
    threadId: string
    userIds: string[]
    existingWatcherIds: string[]
    tx: DatabaseClient
  }): Promise<void> {
    const existing = new Set(input.existingWatcherIds)
    const newIds = unique(input.userIds.filter((id) => !existing.has(id)))
    if (newIds.length === 0) {
      return
    }
    await this.addWatcherRows({
      taskId: input.taskId,
      threadId: input.threadId,
      userIds: newIds,
      tx: input.tx,
    })
  }

  private async assertCanModify(
    workspaceId: string,
    task: TaskWithRelations,
    actor: TaskActor,
    tx?: DatabaseClient,
  ): Promise<void> {
    const assigneeTeamMemberIds =
      actor.kind === "user" && task.assigneeTeamId
        ? await inboxTeamMemberRepository.listUserIdsByTeamId({
            workspaceId,
            inboxTeamId: task.assigneeTeamId,
            tx,
          })
        : []
    if (!canModifyTask({ actor, task, assigneeTeamMemberIds })) {
      throw taskForbiddenException()
    }
  }

  async assertAssignable(
    workspaceId: string,
    assignee: TaskAssignee,
    tx?: DatabaseClient,
  ): Promise<void> {
    if (assignee.type === "user") {
      const [member] = await taskRepository.listMemberUserIds({
        workspaceId,
        userIds: [assignee.userId],
        tx,
      })
      if (!member) {
        throw validationException(
          "assigneeUserId",
          "Assignee is not a member of this workspace",
        )
      }
      return
    }
    const [team] = await taskRepository.listTeamIds({
      workspaceId,
      teamIds: [assignee.teamId],
      tx,
    })
    if (!team) {
      throw validationException("assigneeTeamId", "Team not found")
    }
  }

  /**
   * Explicit watchers must be members; implicit ones (the author, the
   * assignee) are dropped silently when they are not — e.g. a support session.
   */
  private async resolveWatchers(input: {
    workspaceId: string
    explicit: string[]
    implicit: string[]
  }): Promise<string[]> {
    const requested = unique([...input.explicit, ...input.implicit])
    if (requested.length > TASK_LIMITS.maxWatchers) {
      throw validationException(
        "watcherUserIds",
        `A task can have at most ${TASK_LIMITS.maxWatchers} watchers`,
      )
    }
    const members = new Set(
      await taskRepository.listMemberUserIds({
        workspaceId: input.workspaceId,
        userIds: requested,
      }),
    )
    const missing = input.explicit.filter((id) => !members.has(id))
    if (missing.length > 0) {
      throw validationException(
        "watcherUserIds",
        `Not members of this workspace: ${missing.join(", ")}`,
      )
    }
    return requested.filter((id) => members.has(id))
  }

  private async resolveTargets(
    workspaceId: string,
    targets?: TaskTargetsInput,
  ): Promise<Omit<TaskTargetInsert, "taskId">[]> {
    if (!targets) {
      return []
    }
    const { contactId, conversationId, messageId } = targets
    if (messageId && !conversationId) {
      throw validationException(
        "messageId",
        "messageId requires conversationId",
      )
    }
    let linkedContactId = contactId
    if (conversationId) {
      const conversation = await taskRepository.findConversation({
        workspaceId,
        conversationId,
      })
      if (!conversation) {
        throw notFoundException("Conversation not found")
      }
      if (contactId && conversation.contactId !== contactId) {
        throw validationException(
          "conversationId",
          "Conversation belongs to another contact",
        )
      }
      if (messageId) {
        const repository = await createMessageRepository()
        const message = await repository.findTriggerMessage({
          id: messageId,
          conversationId,
          workspaceId,
          sinceTime:
            getSafeSinceTime(conversation.createdAt) ?? conversation.createdAt,
          requireCompleteResults: true,
        })
        if (!message) {
          throw notFoundException("Message not found")
        }
      }
      linkedContactId = conversation.contactId
    } else if (contactId) {
      const contact = await taskRepository.findContact({
        workspaceId,
        contactId,
      })
      if (!contact) {
        throw notFoundException("Contact not found")
      }
    }
    return [
      ...(linkedContactId ? [{ contactId: linkedContactId }] : []),
      ...(conversationId ? [{ conversationId }] : []),
      ...(messageId ? [{ messageId }] : []),
    ]
  }

  async addWatcherRows(input: {
    taskId: string
    threadId: string
    userIds: string[]
    tx: DatabaseClient
  }): Promise<void> {
    const { taskId, threadId, userIds, tx } = input
    await taskRepository.insertWatchers({
      rows: userIds.map((userId) => ({ taskId, userId })),
      tx,
    })
    await internalThreadRepository.insertMembers({
      rows: userIds.map((userId) => ({ threadId, userId })),
      tx,
    })
  }
}

export const taskService = new TaskService()
