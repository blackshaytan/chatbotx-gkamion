import "@/features/notifications/lib/notification-realtime"
import { taskService } from "@chatbotx.io/business"
import { callbackTaskService } from "@chatbotx.io/business/task/callback"
import { mcpSpec } from "@/lib/orpc/mcp-annotations"
import {
  possibleErrorsOnDeletingResource,
  possibleErrorsOnFindingResource,
  possibleErrorsOnListingResource,
  possibleErrorsOnMutatingResource,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import { parseTaskAssignee, requireTaskAssignee } from "../lib/assignee"
import {
  withCommentAttachmentUrls,
  withSingleCommentAttachmentUrls,
} from "../lib/attachment-url"
import {
  publicTaskCaller,
  requireContactsTokenScope,
  requirePublicTaskWorkspaceToken,
} from "../lib/control-principal"
import {
  publishTaskChanged,
  publishTaskCommentsAndTaskChanged,
} from "../lib/task-realtime"
import { withQueueUrls, withTaskUrl, withTaskUrls } from "../lib/task-url"
import {
  completeTaskPublicRequest,
  correctTaskResultRequest,
  countTasksPublicRequest,
  countTasksResponse,
  createCallbackTaskPublicRequest,
  createTaskCommentPublicRequest,
  createTaskPublicRequest,
  listTaskCommentsPublicRequest,
  listTaskCommentsPublicResponse,
  listTasksPublicRequest,
  listTasksPublicResponse,
  queueTasksPublicRequest,
  queueTasksPublicResponse,
  relinkCallbackContactsPublicRequest,
  relinkCallbackContactsPublicResponse,
  takeTaskPublicRequest,
  taskCommentIdPathParam,
  taskCommentPublicResource,
  taskIdPathParam,
  taskPublicResource,
  taskWatcherPublicRequest,
  updateTaskCommentPublicRequest,
  updateTaskPublicRequest,
  uploadTaskAttachmentRequest,
  uploadTaskAttachmentResponse,
} from "../schema/public"
import { tasksControlPublicRouter } from "./control-public"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("tasks")
const defaultTool = mcpSpec({ visibility: "default" })
const tags = ["Tasks"]

const taskIdFrom =
  "Get task ids from `tasks.list` (or the `id` returned by `tasks.create`)."

const taskCommentsPublicRouter = {
  list: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/tasks/{id}/comments",
      summary: "List task comments",
      description: `${taskIdFrom} Returns the task's feed, newest first: comments and \`system\` events (created, status, result, due date, assignee, priority, request, control). Request events include \`systemEvent.requestId\`, \`revision\` and \`requestAction\`. Control events include \`systemEvent.controlAction\` (enabled, disabled, explain or reopen). Result text and deadline reasons are in \`text\`; corrections reference the original result in \`systemEvent.correctionOf\`. Returns \`{ data, pageCount }\`; page with \`page\`/\`perPage\`.`,
      tags,
    })
    .input(listTaskCommentsPublicRequest)
    .output(listTaskCommentsPublicResponse)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) => {
      await publicTaskCaller(context, false)
      const page = await taskService.listComments({
        workspaceId: context.workspace.id,
        id: input.id,
        page: input.page,
        perPage: input.perPage,
      })
      return {
        ...page,
        data: await withCommentAttachmentUrls(context.workspace.id, page.data),
      }
    }),

  create: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/tasks/{id}/comments",
      summary: "Comment on task",
      description: `${taskIdFrom} Adds a comment to the task's feed on behalf of the API token (its name is shown as the author). Optional attachments: upload each file with \`tasks.attachments.upload\`, then pass \`key\` and \`name\` here.`,
      successStatus: 201,
      tags,
    })
    .input(createTaskCommentPublicRequest)
    .output(taskCommentPublicResource)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const caller = await publicTaskCaller(context, true)
      const comment = await taskService.addComment({
        workspaceId: context.workspace.id,
        id: input.id,
        text: input.text ?? "",
        attachments: input.attachments,
        actor: caller.actor,
      })
      publishTaskCommentsAndTaskChanged(context.workspace.id, input.id)
      return await withSingleCommentAttachmentUrls(
        context.workspace.id,
        comment,
      )
    }),

  update: workspaceTokenAuthAPI
    .route({
      method: "PATCH",
      path: "/v1/tasks/{id}/comments/{commentId}",
      summary: "Update task comment",
      description: `${taskIdFrom} \`commentId\` from \`tasks.comments.list\`. Edits the comment text (mention format same as create). API tokens may edit their own comments.`,
      tags,
    })
    .input(updateTaskCommentPublicRequest)
    .output(taskCommentPublicResource)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const caller = await publicTaskCaller(context, true)
      const comment = await taskService.updateComment({
        workspaceId: context.workspace.id,
        id: input.id,
        commentId: input.commentId,
        text: input.text ?? "",
        actor: caller.actor,
      })
      publishTaskCommentsAndTaskChanged(context.workspace.id, input.id)
      return await withSingleCommentAttachmentUrls(
        context.workspace.id,
        comment,
      )
    }),

  delete: workspaceTokenAuthAPI
    .route({
      method: "DELETE",
      path: "/v1/tasks/{id}/comments/{commentId}",
      summary: "Delete task comment",
      description: `${taskIdFrom} \`commentId\` from \`tasks.comments.list\`. Soft-deletes the comment.`,
      successStatus: 204,
      tags,
    })
    .input(taskCommentIdPathParam)
    .errors(possibleErrorsOnDeletingResource)
    .handler(async ({ context, input }) => {
      const caller = await publicTaskCaller(context, true)
      await taskService.deleteComment({
        workspaceId: context.workspace.id,
        id: input.id,
        commentId: input.commentId,
        actor: caller.actor,
      })
      publishTaskCommentsAndTaskChanged(context.workspace.id, input.id)
    }),
}

const taskAttachmentsPublicRouter = {
  upload: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/tasks/{id}/attachments",
      summary: "Upload task attachment",
      description: `${taskIdFrom} Multipart upload (one file, up to 25MB). Returns \`key\` and \`name\` to pass into \`tasks.comments.create\` \`attachments\`.`,
      successStatus: 201,
      tags,
    })
    .input(uploadTaskAttachmentRequest)
    .output(uploadTaskAttachmentResponse)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      await publicTaskCaller(context, true)
      return await taskService.uploadAttachment({
        workspaceId: context.workspace.id,
        id: input.id,
        file: input.file,
      })
    }),
}

export const tasksPublicRouter = {
  ...tasksControlPublicRouter,
  list: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/tasks",
      summary: "List tasks",
      description:
        "Finds staff tasks by status, priority, due date, assignee, creator, watcher, contact or conversation. Filter ids: `assigneeUserId`, `createdByUserId`, `watcherUserId`, and `teamMemberUserId` from `workspaceMembers.list` (`userId`); `assigneeTeamId` from `inboxTeams.list`; `contactId` from `contacts.list`; `conversationId` from `conversations.list`. `requestState` selects review, decision, clarification or tasks with no active request. `waiting=true` lists open tasks waiting for a supervisor and cannot combine with `bucket`. Sorted by due date (tasks without one last), then priority (urgent first), then newest. Returns `{ data, pageCount }`; page with `page`/`perPage`.",
      spec: defaultTool,
      tags,
    })
    .input(listTasksPublicRequest)
    .output(listTasksPublicResponse)
    .errors(possibleErrorsOnListingResource)
    .handler(async ({ context, input }) => {
      const caller = await publicTaskCaller(context, false)
      const page = await taskService.list({
        ...input,
        workspaceId: context.workspace.id,
        ...(caller.accessScope ? { accessScope: caller.accessScope } : {}),
        ...(caller.viewerUserId ? { viewerUserId: caller.viewerUserId } : {}),
      })
      return {
        ...page,
        data: await withTaskUrls(context.workspace.id, page.data),
      }
    }),

  count: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/tasks/count",
      summary: "Count tasks",
      description:
        "Counts staff tasks with the same filters as `tasks.list`, including `requestState` and `waiting`. Filter ids: `assigneeUserId`, `createdByUserId`, `watcherUserId`, and `teamMemberUserId` from `workspaceMembers.list` (`userId`); `assigneeTeamId` from `inboxTeams.list`; `contactId` from `contacts.list`; `conversationId` from `conversations.list`. Returns `{ total }`.",

      tags,
    })
    .input(countTasksPublicRequest)
    .output(countTasksResponse)
    .errors(possibleErrorsOnListingResource)
    .handler(async ({ context, input }) => {
      const caller = await publicTaskCaller(context, false)
      return await taskService.count({
        ...input,
        workspaceId: context.workspace.id,
        ...(caller.accessScope ? { accessScope: caller.accessScope } : {}),
      })
    }),

  queue: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/tasks/queue",
      summary: "List open tasks by deadline",
      description:
        "Returns open tasks grouped by deadline in workspace time: overdue, rest of today, tomorrow and no due date, plus the first `waiting` page of tasks paused for a supervisor. Later dates are available via `tasks.list`. Each group includes its full total, page and pageCount. Set `bucket` to page one group; use the same bucket with `tasks.list` or `tasks.count`. Further waiting pages use `tasks.list` with `waiting=true`. Get member ids from `workspaceMembers.list` (`userId`), team ids from `inboxTeams.list`, contact ids from `contacts.list` and conversation ids from `conversations.list`.",
      tags,
    })
    .input(queueTasksPublicRequest)
    .output(queueTasksPublicResponse)
    .errors(possibleErrorsOnListingResource)
    .handler(async ({ context, input }) => {
      const workspaceId = context.workspace.id
      const caller = await publicTaskCaller(context, false)
      const queue = await taskService.queue({
        ...input,
        workspaceId,
        ...(caller.accessScope ? { accessScope: caller.accessScope } : {}),
        ...(caller.viewerUserId ? { viewerUserId: caller.viewerUserId } : {}),
      })
      return await withQueueUrls(workspaceId, queue)
    }),

  get: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/tasks/{id}",
      summary: "Get task",
      description: `Returns one task with its watchers and linked contact, conversation and message. ${taskIdFrom}`,
      tags,
    })
    .input(taskIdPathParam)
    .output(taskPublicResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) => {
      const caller = await publicTaskCaller(context, false)
      return await withTaskUrl(
        await taskService.get({
          workspaceId: context.workspace.id,
          id: input.id,
          ...(caller.accessScope ? { accessScope: caller.accessScope } : {}),
          ...(caller.viewerUserId ? { viewerUserId: caller.viewerUserId } : {}),
        }),
      )
    }),

  create: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/tasks",
      summary: "Create task",
      description:
        "Assigns a task to a workspace member (`assigneeUserId` from `workspaceMembers.list`) or a team (`assigneeTeamId` from `inboxTeams.list`). Optional links: `contactId` from `contacts.list`, `conversationId` from `conversations.list`, `messageId` from `messages.list` (requires `conversationId`); extra `watcherUserIds` from `workspaceMembers.list`. The API token's name is recorded as the creator.",
      successStatus: 201,
      spec: defaultTool,
      tags,
    })
    .input(createTaskPublicRequest)
    .output(taskPublicResource)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const caller = await publicTaskCaller(context, true)
      const task = await taskService.create({
        workspaceId: context.workspace.id,
        actor: caller.actor,
        ...(caller.accessScope ? { accessScope: caller.accessScope } : {}),
        title: input.title,
        description: input.description,
        priority: input.priority,
        dueAt: input.dueAt,
        remindAt: input.remindAt,
        assignee: requireTaskAssignee(input),
        watcherUserIds: input.watcherUserIds,
        targets: {
          contactId: input.contactId,
          conversationId: input.conversationId,
          messageId: input.messageId,
        },
      })
      publishTaskChanged(context.workspace.id, task.id)
      return await withTaskUrl(task)
    }),

  createCallback: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/tasks/callback",
      summary: "Create callback task",
      description:
        "Creates the high-priority task to call a client back, linking the contact found by phone or creating a phone-only one. Needs both the `tasks` and `contacts` scopes. `assigneeUserId` from `workspaceMembers.list`; optional `contactId` from `contacts.list` and `conversationId` from `conversations.list`. Repeating an `externalRequestId` returns the same task without a new notification, refreshing reason and attempts while it is open. Unlike `tasks.create`, title and description are written for you.",
      successStatus: 201,
      spec: defaultTool,
      tags,
    })
    .input(createCallbackTaskPublicRequest)
    .output(taskPublicResource)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      requireContactsTokenScope(context.apiToken)
      const caller = await publicTaskCaller(context, true)
      const { created, task } = await callbackTaskService.create({
        workspaceId: context.workspace.id,
        actor: caller.actor,
        ...(caller.accessScope ? { accessScope: caller.accessScope } : {}),
        externalRequestId: input.externalRequestId,
        phone: input.phone,
        assigneeUserId: input.assigneeUserId,
        reason: input.reason,
        requestType: input.requestType,
        requestedAt: input.requestedAt,
        attempts: input.attempts,
        contactId: input.contactId,
        conversationId: input.conversationId,
      })
      if (created) {
        publishTaskChanged(context.workspace.id, task.id)
      }
      return await withTaskUrl(task)
    }),

  relinkCallbackContacts: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/tasks/callback/relink",
      summary: "Relink callback contacts",
      description:
        "Repairs open callback tasks that lack callback data or a contact, reading the phone from the task description. Use `dryRun: true` first: it writes nothing. Returns counters and one outcome per task; read a task with `tasks.get`. Closed tasks are not touched. Member-bound tokens are refused. New callback requests use `tasks.createCallback`.",
      spec: mcpSpec({ visibility: "hidden" }),
      tags,
    })
    .input(relinkCallbackContactsPublicRequest)
    .output(relinkCallbackContactsPublicResponse)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      await requirePublicTaskWorkspaceToken(context, true)
      return await callbackTaskService.relinkContacts({
        workspaceId: context.workspace.id,
        dryRun: input.dryRun,
      })
    }),

  update: workspaceTokenAuthAPI
    .route({
      method: "PATCH",
      path: "/v1/tasks/{id}",
      summary: "Update task",
      description: `${taskIdFrom} Changes only the given fields. New assignee: \`assigneeUserId\` from \`workspaceMembers.list\`, \`assigneeTeamId\` from \`inboxTeams.list\`. Each change of status, due date, assignee or priority is written to the task feed (\`tasks.comments.list\`). Supply \`reason\` when clearing or changing an overdue deadline. A linked reminder moves with the deadline unless overridden; pass \`remindAt: null\` to disable it.`,
      tags,
    })
    .input(updateTaskPublicRequest)
    .output(taskPublicResource)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const caller = await publicTaskCaller(context, true)
      const { id, assigneeUserId, assigneeTeamId, reason, ...fields } = input
      const task = await taskService.update({
        workspaceId: context.workspace.id,
        id,
        reason,
        actor: caller.actor,
        ...(caller.accessScope ? { accessScope: caller.accessScope } : {}),
        patch: {
          ...fields,
          assignee: parseTaskAssignee({ assigneeUserId, assigneeTeamId }),
        },
      })
      publishTaskCommentsAndTaskChanged(context.workspace.id, id)
      return await withTaskUrl(task)
    }),

  complete: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/tasks/{id}/complete",
      summary: "Complete task",
      description: `${taskIdFrom} Marks the task \`done\` and optionally records a non-empty \`result\` in the feed. Repeating completion does not append another result.`,
      tags,
    })
    .input(completeTaskPublicRequest)
    .output(taskPublicResource)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const caller = await publicTaskCaller(context, true)
      const task = await taskService.complete({
        workspaceId: context.workspace.id,
        id: input.id,
        result: input.result,
        actor: caller.actor,
        ...(caller.accessScope ? { accessScope: caller.accessScope } : {}),
      })
      publishTaskCommentsAndTaskChanged(context.workspace.id, input.id)
      return await withTaskUrl(task)
    }),

  correctResult: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/tasks/{id}/results/{messageId}/corrections",
      summary: "Correct task result",
      description: `${taskIdFrom} Get \`messageId\` from a result event in \`tasks.comments.list\`. Appends a correction by the same token without replacing the original result or changing the completion time. Returns the new feed event.`,
      successStatus: 201,
      tags,
    })
    .input(correctTaskResultRequest)
    .output(taskCommentPublicResource)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const workspaceId = context.workspace.id
      const caller = await publicTaskCaller(context, true)
      const event = await taskService.correctResult({
        ...input,
        workspaceId,
        actor: caller.actor,
        ...(caller.accessScope ? { accessScope: caller.accessScope } : {}),
      })
      publishTaskCommentsAndTaskChanged(workspaceId, input.id)
      return await withSingleCommentAttachmentUrls(workspaceId, event)
    }),

  take: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/tasks/{id}/take",
      summary: "Take team task",
      description: `Moves a task assigned to a team to one member of that team. \`userId\` from \`workspaceMembers.list\` (must be in the team; team members from \`inboxTeams.list\`). ${taskIdFrom}`,
      tags,
    })
    .input(takeTaskPublicRequest)
    .output(taskPublicResource)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const caller = await publicTaskCaller(context, true)
      const task = await taskService.take({
        workspaceId: context.workspace.id,
        id: input.id,
        userId: caller.viewerUserId ?? input.userId,
        actor: caller.actor,
        ...(caller.accessScope ? { accessScope: caller.accessScope } : {}),
      })
      publishTaskCommentsAndTaskChanged(context.workspace.id, input.id)
      return await withTaskUrl(task)
    }),

  delete: workspaceTokenAuthAPI
    .route({
      method: "DELETE",
      path: "/v1/tasks/{id}",
      summary: "Delete task",
      description: `${taskIdFrom} Permanently deletes the task with its feed, watchers and links. Prefer \`tasks.update\` with \`status: "canceled"\` to keep history.`,
      successStatus: 204,
      tags,
    })
    .input(taskIdPathParam)
    .errors(possibleErrorsOnDeletingResource)
    .handler(async ({ context, input }) => {
      const caller = await publicTaskCaller(context, true)
      await taskService.delete({
        workspaceId: context.workspace.id,
        id: input.id,
        actor: caller.actor,
      })
      publishTaskChanged(context.workspace.id, input.id)
    }),

  addWatcher: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/tasks/{id}/watchers",
      summary: "Add task watcher",
      description: `${taskIdFrom} Adds a workspace member (\`userId\` from \`workspaceMembers.list\`) to the task's watchers.`,
      tags,
    })
    .input(taskWatcherPublicRequest)
    .output(taskPublicResource)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const caller = await publicTaskCaller(context, true)
      const task = await taskService.addWatcher({
        workspaceId: context.workspace.id,
        id: input.id,
        userId: input.userId,
        actor: caller.actor,
        ...(caller.accessScope ? { accessScope: caller.accessScope } : {}),
      })
      publishTaskChanged(context.workspace.id, input.id)
      return await withTaskUrl(task)
    }),

  removeWatcher: workspaceTokenAuthAPI
    .route({
      method: "DELETE",
      path: "/v1/tasks/{id}/watchers/{userId}",
      summary: "Remove task watcher",
      description: `${taskIdFrom} Removes a member (\`userId\` from \`workspaceMembers.list\`, or from \`tasks.get\` \`watcherUserIds\`).`,
      successStatus: 204,
      tags,
    })
    .input(taskWatcherPublicRequest)
    .errors(possibleErrorsOnDeletingResource)
    .handler(async ({ context, input }) => {
      const caller = await publicTaskCaller(context, true)
      await taskService.removeWatcher({
        workspaceId: context.workspace.id,
        id: input.id,
        userId: input.userId,
        actor: caller.actor,
      })
      publishTaskChanged(context.workspace.id, input.id)
    }),

  comments: taskCommentsPublicRouter,
  attachments: taskAttachmentsPublicRouter,
}
