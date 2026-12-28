import {
  internalMessageKinds,
  isValidTaskBucketFilter,
  requestKinds,
  requestPhases,
  TASK_LIMITS,
  taskBuckets,
  taskControlActions,
  taskCreatedBySources,
  taskDueFilters,
  taskPriorities,
  taskRequestActions,
  taskStatuses,
  taskStatusValues,
  taskSystemEventTypes,
} from "@chatbotx.io/database/partials"
import { zodBigintAsString } from "@chatbotx.io/utils"
import z from "zod"
import { publicListResponse, withPublicPaging } from "@/lib/public-api/list"

const taskId = zodBigintAsString().describe(
  "Task id. Get it from `tasks.list` or `tasks.create`.",
)
const userId = (what: string) =>
  zodBigintAsString().describe(
    `${what} Get user ids from \`workspaceMembers.list\` (\`userId\`).`,
  )
const teamId = zodBigintAsString().describe(
  "Team id. Get it from `inboxTeams.list`.",
)

export const taskIdPathParam = z.object({ id: taskId })

const taskTargetResource = z.object({
  type: z.enum(["contact", "conversation", "message"]),
  id: z
    .string()
    .nullable()
    .describe("Linked contact, conversation or message id; null when hidden."),
  hidden: z
    .boolean()
    .describe("True when the caller may not see this contact or conversation."),
  label: z
    .string()
    .nullable()
    .describe("Contact name for a visible contact link; otherwise null."),
})

const taskCallbackResource = z.object({
  phoneNumber: z
    .string()
    .nullable()
    .describe("Request phone in E.164; null when it cannot be normalized."),
  phoneRaw: z.string().describe("Request phone as received."),
  reason: z.string(),
  requestType: z.string(),
  requestedAt: z.date(),
  attempts: z.number().int().nonnegative(),
})

export const taskPublicResource = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  status: taskStatuses,
  priority: taskPriorities,
  dueAt: z.date().nullable(),
  initialDueAt: z.date().nullable().describe("First known due date."),
  rescheduleCount: z.number().int().nonnegative(),
  commentCount: z.number().int().nonnegative(),
  channel: z
    .string()
    .nullable()
    .describe("Channel of a visible conversation, if unambiguous."),
  remindAt: z.date().nullable(),
  assigneeUserId: z.string().nullable(),
  assigneeTeamId: z.string().nullable(),
  createdByUserId: z.string().nullable(),
  createdBySource: taskCreatedBySources,
  createdByLabel: z
    .string()
    .nullable()
    .describe("API token or flow name when no person created the task."),
  watcherUserIds: z.array(z.string()),
  targets: z.array(taskTargetResource),
  callback: taskCallbackResource
    .nullable()
    .describe(
      "Callback request of this task; null for ordinary tasks. Its phone is the one from the request, not `Contact.phoneNumber`, and is visible to everyone who can see the task.",
    ),
  callbackContactsAmbiguous: z
    .boolean()
    .describe(
      "True when the callback phone is readable but no contact is linked to the task, because several contacts may share the number.",
    ),
  completedAt: z.date().nullable(),
  createdAt: z.date(),
  updatedAt: z.date(),
  url: z.string().describe("Link to the task page in the web app."),
  requiresReview: z.boolean(),
  needsNewDue: z.boolean(),
  request: z
    .object({
      id: z.string(),
      revision: z.number().int().positive(),
      kind: requestKinds,
      phase: requestPhases.exclude(["resolved"]),
      requesterUserId: z.string(),
      reviewerUserId: z.string(),
      respondBy: z.date().nullable(),
      warningAt: z.date().nullable(),
    })
    .nullable(),
  reviewerUserId: z.string().nullable(),
  respondBy: z.date().nullable(),
  risk: z.boolean(),
  needsClarification: z.boolean(),
  executorOverdue: z.boolean(),
})

const assigneeFields = {
  assigneeUserId: userId(
    "Responsible member. Set exactly one of `assigneeUserId` / `assigneeTeamId`.",
  ).optional(),
  assigneeTeamId: teamId
    .describe(
      "Responsible team. Get it from `inboxTeams.list`. Set exactly one of `assigneeUserId` / `assigneeTeamId`.",
    )
    .optional(),
}

const editableFields = {
  title: z
    .string()
    .trim()
    .min(1)
    .max(TASK_LIMITS.maxTitleLength)
    .describe("Short task title shown in lists and notifications."),
  description: z
    .string()
    .max(TASK_LIMITS.maxDescriptionLength)
    .nullish()
    .describe("Optional details; null clears it on update."),
  priority: taskPriorities
    .optional()
    .describe("Importance. Defaults to `normal` on create."),
  dueAt: z.coerce
    .date()
    .nullish()
    .describe("Due date-time, ISO 8601. Null clears it."),
  remindAt: z.coerce
    .date()
    .nullish()
    .describe("Reminder date-time, ISO 8601, not later than `dueAt`."),
}

export const createTaskPublicRequest = z.object({
  ...editableFields,
  ...assigneeFields,
  watcherUserIds: z
    .array(userId("Watcher."))
    .max(TASK_LIMITS.maxWatchers)
    .optional()
    .describe(
      "Extra watchers. The assignee is added automatically. Get user ids from `workspaceMembers.list`.",
    ),
  contactId: zodBigintAsString()
    .optional()
    .describe("Link a contact. Get it from `contacts.list`."),
  conversationId: zodBigintAsString()
    .optional()
    .describe(
      "Link a conversation (its contact is linked too). Get it from `conversations.list`.",
    ),
  messageId: zodBigintAsString()
    .optional()
    .describe(
      "Link a client message; requires `conversationId`. Get it from `messages.list`.",
    ),
})

const CALLBACK_LIMITS = {
  maxExternalRequestIdLength: 255,
  maxPhoneLength: 100,
  maxReasonLength: 500,
  /** Largest value of the integer column. */
  maxAttempts: 2_147_483_647,
} as const

export const createCallbackTaskPublicRequest = z.object({
  externalRequestId: z
    .string()
    .trim()
    .min(1)
    .max(CALLBACK_LIMITS.maxExternalRequestIdLength)
    .describe(
      "Your unique key of the callback request. One task exists per key; a repeat returns it.",
    ),
  phone: z
    .string()
    .trim()
    .min(1)
    .max(CALLBACK_LIMITS.maxPhoneLength)
    .describe(
      "Phone to call back, as received. A number that cannot be read still creates the task, without a contact.",
    ),
  assigneeUserId: userId("Responsible member."),
  reason: z
    .string()
    .trim()
    .min(1)
    .max(CALLBACK_LIMITS.maxReasonLength)
    .describe("Why the callback was not completed, as reported by the queue."),
  requestType: z
    .enum(["operators_no_answer", "after_hours", "client_chat_request"])
    .describe("How the client asked for the callback."),
  requestedAt: z.coerce
    .date()
    .describe("When the callback was requested, ISO 8601."),
  attempts: z
    .number()
    .int()
    .nonnegative()
    .max(CALLBACK_LIMITS.maxAttempts)
    .describe("Call attempts made so far."),
  contactId: zodBigintAsString()
    .optional()
    .describe(
      "Known contact of the client. Get it from `contacts.list`. An id that no longer exists is ignored and the phone is searched.",
    ),
  conversationId: zodBigintAsString()
    .optional()
    .describe(
      "Conversation of the client. Get it from `conversations.list`. It must belong to `contactId` when both are given.",
    ),
})

export const relinkCallbackContactsPublicRequest = z.object({
  dryRun: z
    .boolean()
    .describe(
      "True only reports what would happen and writes nothing. Run it first.",
    ),
})

const callbackRelinkOutcomes = z.enum([
  "provided",
  "matched",
  "created",
  "ambiguous",
  "unreadable",
  "missing_phone",
  "skipped",
  "failed",
])

export const relinkCallbackContactsPublicResponse = z.object({
  dryRun: z.boolean(),
  total: z.number().int().nonnegative(),
  counters: z
    .record(callbackRelinkOutcomes, z.number().int().nonnegative())
    .describe("Number of tasks per outcome."),
  items: z.array(
    z.object({
      taskId: z.string(),
      outcome: callbackRelinkOutcomes.describe(
        "`provided`, `matched` or `created`: a contact is linked. `ambiguous`, `unreadable` or `missing_phone`: no contact. `skipped`: the task changed meanwhile. `failed`: run again.",
      ),
    }),
  ),
})

const resultText = z.string().trim().min(1).max(TASK_LIMITS.maxCommentLength)

export const completeTaskPublicRequest = taskIdPathParam.extend({
  result: resultText.optional().describe("Outcome to record in the task feed."),
})

export const completeTaskSessionRequest = taskIdPathParam.extend({
  workspaceId: zodBigintAsString(),
  result: resultText,
})

export const correctTaskResultRequest = taskIdPathParam.extend({
  messageId: zodBigintAsString().describe(
    "Result event id from `tasks.comments.list`.",
  ),
  result: resultText.describe(
    "Corrected outcome. The original entry is retained.",
  ),
})

export const updateTaskPublicRequest = taskIdPathParam.extend({
  title: editableFields.title.optional(),
  description: editableFields.description,
  status: taskStatuses
    .optional()
    .describe("`todo`, `in_progress`, `done`, or `canceled`."),
  priority: taskPriorities
    .optional()
    .describe("Importance: `low`, `normal`, `high`, or `urgent`."),
  dueAt: editableFields.dueAt,
  remindAt: editableFields.remindAt,
  reason: resultText
    .optional()
    .describe(
      "Required when removing the deadline or changing an overdue deadline.",
    ),
  ...assigneeFields,
})

export const updateTaskSessionRequest = updateTaskPublicRequest
  .extend({ workspaceId: zodBigintAsString() })
  .refine(({ status }) => status !== "done", {
    path: ["status"],
    message: "Use complete with a result to finish the task.",
  })

export const taskFilterFields = {
  q: z
    .string()
    .trim()
    .min(1)
    .max(TASK_LIMITS.maxTitleLength)
    .optional()
    .describe(
      "Search task titles, visible contact names and callback request phones by literal substring.",
    ),
  status: z
    .enum([...taskStatusValues, "open"])
    .optional()
    .describe("One status, or `open` for `todo` + `in_progress`."),
  priority: taskPriorities
    .optional()
    .describe("Filter by importance: `low`, `normal`, `high`, or `urgent`."),
  due: taskDueFilters
    .optional()
    .describe(
      "`overdue` (open and past due), `today` or `tomorrow` (full calendar day), `week` (7 days starting today), or `none` (no due date). Uses the workspace time zone.",
    ),
  bucket: taskBuckets
    .optional()
    .describe(
      "Open tasks only: `overdue` (before now), `today` (now until local midnight), `tomorrow` (next calendar day) or `none` (no due date). Cannot combine with `due`, `done` or `canceled`.",
    ),
  assigneeUserId: userId("Only tasks assigned to this member.").optional(),
  assigneeTeamId: teamId.optional(),
  createdByUserId: userId("Only tasks this member created.").optional(),
  watcherUserId: userId("Only tasks this member watches.").optional(),
  teamMemberUserId: userId(
    "Only tasks assigned to a team this member belongs to.",
  ).optional(),
  contactId: zodBigintAsString()
    .optional()
    .describe(
      "Only tasks linked to this contact. Get it from `contacts.list`.",
    ),
  conversationId: zodBigintAsString()
    .optional()
    .describe(
      "Only tasks linked to this conversation. Get it from `conversations.list`.",
    ),
  requestState: z
    .enum(["review", "decision", "clarification", "none"])
    .optional()
    .describe(
      "`review` or `decision` selects waiting requests of that kind. `clarification` selects a paused decision. `none` selects tasks with no active request.",
    ),
  waiting: z
    .union([z.boolean(), z.stringbool()])
    .optional()
    .describe(
      "Open tasks waiting for a supervisor. Cannot combine with `bucket`. Further waiting pages use `tasks.list`.",
    ),
}

const bucketError = {
  path: ["bucket"],
  message:
    "A queue bucket cannot be combined with a due filter or closed status.",
}

const waitingBucketError = {
  path: ["waiting"],
  message: "Waiting tasks are listed separately from a queue bucket.",
}

export const listTasksPublicRequest = withPublicPaging(
  z.object(taskFilterFields),
)
  .refine(isValidTaskBucketFilter, bucketError)
  .refine((input) => !(input.waiting && input.bucket), waitingBucketError)

export const countTasksPublicRequest = z
  .object(taskFilterFields)
  .refine(isValidTaskBucketFilter, bucketError)
  .refine((input) => !(input.waiting && input.bucket), waitingBucketError)

export const queueTasksPublicRequest = withPublicPaging(
  z
    .object(taskFilterFields)
    .omit({
      q: true,
      due: true,
      status: true,
      priority: true,
      requestState: true,
    })
    .extend({
      asOf: z.iso
        .datetime({ offset: true })
        .optional()
        .describe(
          "For pages after the first, reuse the ISO timestamp from `tasks.queue` to keep deadline boundaries fixed.",
        ),
    }),
)
  .refine(({ page, bucket }) => page === 1 || Boolean(bucket), {
    path: ["page"],
    message: "Select a queue bucket before paging.",
  })
  .refine(({ page, asOf }) => !asOf || page > 1, {
    path: ["asOf"],
    message: "Only subsequent pages can specify the deadline reference time.",
  })
  .refine(({ waiting }) => !waiting, {
    path: ["waiting"],
    message: "Page waiting tasks with `tasks.list` and `waiting=true`.",
  })

export const countTasksResponse = z.object({ total: z.number().int() })

export const takeTaskPublicRequest = taskIdPathParam.extend({
  userId: userId("Member of the assignee team who takes the task."),
})

export const taskTabs = z.enum([
  "mine",
  "createdByMe",
  "watching",
  "myTeams",
  "all",
])
export type TaskTab = z.infer<typeof taskTabs>

export const listTasksPublicResponse = publicListResponse(taskPublicResource)

export const taskWatcherPublicRequest = taskIdPathParam.extend({
  userId: userId("Member to add or remove."),
})

const taskSystemEventResource = z.object({
  type: taskSystemEventTypes,
  requestId: zodBigintAsString().optional(),
  revision: z.number().int().positive().optional(),
  requestAction: taskRequestActions.optional(),
  controlAction: taskControlActions.optional(),
  from: z.string().nullable(),
  to: z
    .string()
    .nullable()
    .describe("Status/priority value, ISO date, or `user:<id>` / `team:<id>`."),
  byUserId: z.string().nullable(),
  correctionOf: z
    .string()
    .optional()
    .describe("Original result message id for a correction."),
})

const taskCommentMentionsResource = z.object({
  userIds: z.array(z.string()),
  teamIds: z.array(z.string()),
})

const taskCommentAttachmentResource = z.object({
  index: z.number().int(),
  name: z.string(),
  size: z.number().int(),
  mimeType: z.string(),
  url: z
    .string()
    .describe("Signed download URL (about one hour). Use as a link or href."),
})

export const taskCommentPublicResource = z.object({
  id: z.string(),
  kind: internalMessageKinds.describe(
    "`comment` from a person or token, `system` for a change event.",
  ),
  authorUserId: z.string().nullable(),
  authorLabel: z.string().nullable(),
  text: z.string().nullable(),
  mentions: taskCommentMentionsResource.describe(
    "Parsed @mentions from the comment text.",
  ),
  attachments: z.array(taskCommentAttachmentResource),
  systemEvent: taskSystemEventResource.nullable(),
  deleted: z.boolean(),
  editedAt: z.date().nullable(),
  createdAt: z.date(),
})

export const taskPrivateResource = taskPublicResource.extend({
  canModify: z.boolean(),
  canTake: z.boolean(),
  allowedActions: z
    .object({
      submitReview: z.boolean(),
      submitDecision: z.boolean(),
      claim: z.boolean(),
      reply: z.boolean(),
      supplement: z.boolean(),
      intervene: z.boolean(),
    })
    .optional(),
  unreadCount: z
    .number()
    .int()
    .default(0)
    .describe("Unread comments for the signed-in member (private API only)."),
  canDelete: z
    .boolean()
    .describe(
      "Whether this signed-in member may delete the task: its creator, the workspace owner, or a member with the superAdmin permission.",
    ),
})

export const listTasksPrivateResponse = publicListResponse(taskPrivateResource)

const queueResponse = <T extends z.ZodType>(resource: T) =>
  z.object({
    asOf: z.date(),
    timezone: z.string(),
    tomorrowStart: z.date(),
    nextDayStart: z.date(),
    groups: z.array(
      publicListResponse(resource).extend({
        bucket: taskBuckets,
        total: z.number().int().nonnegative(),
        page: z.number().int().positive(),
      }),
    ),
    waiting: publicListResponse(resource).extend({
      total: z.number().int().nonnegative(),
      page: z.number().int().positive(),
    }),
  })

export const queueTasksPublicResponse = queueResponse(taskPublicResource)
export const queueTasksPrivateResponse = queueResponse(taskPrivateResource)

export const listTaskCommentsPublicRequest = withPublicPaging(taskIdPathParam)

export const listTaskCommentsPublicResponse = publicListResponse(
  taskCommentPublicResource,
)

const taskCommentAttachmentInput = z.object({
  key: z
    .string()
    .min(1)
    .describe("Object key returned by `tasks.attachments.upload`."),
  name: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .describe("Original file name from the upload step."),
})

const mentionFormatDescription =
  "Optional comment text. Mention people or teams with `@[Name](user:<userId>)` or `@[Team](team:<teamId>)` — get ids from `workspaceMembers.list` (`userId`) and `inboxTeams.list` (`id`)."

export const taskCommentIdPathParam = taskIdPathParam.extend({
  commentId: zodBigintAsString().describe(
    "Comment id. Get it from `tasks.comments.list`.",
  ),
})

export const createTaskCommentPublicRequest = taskIdPathParam
  .extend({
    text: z
      .string()
      .trim()
      .max(TASK_LIMITS.maxCommentLength)
      .optional()
      .describe(mentionFormatDescription),
    attachments: z
      .array(taskCommentAttachmentInput)
      .max(10)
      .optional()
      .describe(
        "Files uploaded via `tasks.attachments.upload` (at most 10 per comment).",
      ),
  })
  .superRefine((value, ctx) => {
    const hasText = (value.text?.length ?? 0) > 0
    const hasAttachments = (value.attachments?.length ?? 0) > 0
    if (!(hasText || hasAttachments)) {
      ctx.addIssue({
        code: "custom",
        message: "Provide comment text and/or attachments.",
        path: ["text"],
      })
    }
  })

export const updateTaskCommentPublicRequest = taskCommentIdPathParam
  .extend({
    text: z
      .string()
      .trim()
      .min(1)
      .max(TASK_LIMITS.maxCommentLength)
      .optional()
      .describe(mentionFormatDescription),
  })
  .superRefine((value, ctx) => {
    if (value.text === undefined) {
      ctx.addIssue({
        code: "custom",
        message: "Comment text is required.",
        path: ["text"],
      })
    }
  })

const TASK_ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024

export const uploadTaskAttachmentRequest = taskIdPathParam.extend({
  file: z
    .file()
    .refine((file) => file.size <= TASK_ATTACHMENT_MAX_BYTES, {
      message: "Max file size is 25MB.",
    })
    .describe(
      "Multipart file body (one file, up to 25MB). Pass the returned `key`/`name` into `tasks.comments.create`.",
    ),
})

export const uploadTaskAttachmentResponse = z.object({
  key: z.string(),
  name: z.string(),
  size: z.number().int(),
  mimeType: z.string(),
})
