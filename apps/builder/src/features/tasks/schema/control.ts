import {
  requestKinds,
  requestOutcomes,
  requestPhases,
  TASK_LIMITS,
  taskPriorities,
} from "@chatbotx.io/database/partials"
import { zodBigintAsString } from "@chatbotx.io/utils"
import z from "zod"
import { publicListResponse, withPublicPaging } from "@/lib/public-api/list"
import { taskPublicResource } from "./public"

const text = z
  .string()
  .trim()
  .min(1)
  .max(TASK_LIMITS.maxCommentLength)
  .describe("Non-empty text, 1–10,000 characters after trimming.")
const taskId = zodBigintAsString().describe(
  "Task id. Get it from `tasks.list` or `tasks.get`.",
)
const requestId = zodBigintAsString().describe(
  "Active request id. Get it from `tasks.get` (`request.id`) or `tasks.submitRequest`.",
)
const userId = (what: string) =>
  zodBigintAsString().describe(
    `${what} Get user ids from \`workspaceMembers.list\` (\`userId\`).`,
  )
const revision = z
  .number()
  .int()
  .positive()
  .describe(
    "Current request revision from `tasks.get` (`request.revision`). A stale value returns `409`.",
  )

export const taskRequestCurrent = z.object({
  id: taskId,
  requestId,
  revision,
})

export const replyRequest = z.discriminatedUnion("reply", [
  taskRequestCurrent.extend({
    reply: z
      .literal("accepted")
      .describe(
        "`accepted` completes a review. Other replies are listed below.",
      ),
    text: text.optional(),
  }),
  taskRequestCurrent.extend({
    reply: z.literal("rework").describe("Return a review for rework."),
    text,
    dueAt: z.coerce
      .date()
      .describe("New future deadline required when `reply` is `rework`."),
  }),
  taskRequestCurrent.extend({
    reply: z
      .literal("clarify")
      .describe("Ask the assignee to clarify a decision."),
    text,
  }),
  taskRequestCurrent.extend({
    reply: z
      .enum(["approved", "declined"])
      .describe(
        "`approved` or `declined` answers a decision and leaves the task open.",
      ),
    text: text.optional(),
  }),
])

const attachmentInput = z.object({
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

export const submitRequest = z
  .object({
    id: taskId,
    kind: requestKinds.describe(
      "`review` asks a supervisor to accept the result. `decision` asks a question and may include attachments.",
    ),
    reviewerUserId: userId(
      "Supervisor who receives the request. Get ids from `tasks.reviewers`.",
    ),
    text,
    attachments: z
      .array(attachmentInput)
      .max(10)
      .optional()
      .describe(
        "Decision attachments only. Upload each file with `tasks.attachments.upload`.",
      ),
  })
  .superRefine((value, ctx) => {
    if (value.kind !== "decision" && value.attachments?.length) {
      ctx.addIssue({
        code: "custom",
        message: "Only a decision question accepts attachments.",
        path: ["attachments"],
      })
    }
  })

export const supplementRequest = taskRequestCurrent.extend({
  text,
  attachments: z
    .array(attachmentInput)
    .max(10)
    .optional()
    .describe(
      "Optional files for the clarification answer. Upload each with `tasks.attachments.upload`.",
    ),
})

export const interveneRequest = z.discriminatedUnion("action", [
  z
    .object({
      id: taskId,
      action: z.literal("assign").describe("Reassign the task."),
      assigneeUserId: userId("New responsible member.").optional(),
      assigneeTeamId: zodBigintAsString()
        .describe("New responsible team. Get it from `inboxTeams.list`.")
        .optional(),
    })
    .refine(
      (value) =>
        Boolean(value.assigneeUserId) !== Boolean(value.assigneeTeamId),
      { message: "Specify one assignee", path: ["assigneeUserId"] },
    ),
  z.object({
    id: taskId,
    action: z.literal("priority").describe("Change task priority."),
    priority: taskPriorities.describe(
      "Importance: `low`, `normal`, `high`, or `urgent`.",
    ),
  }),
  z.object({
    id: taskId,
    action: z.literal("reschedule").describe("Change the deadline."),
    dueAt: z.coerce.date().describe("New future deadline, ISO 8601."),
    reason: text.optional(),
    remindAt: z.coerce
      .date()
      .nullable()
      .optional()
      .describe("Reminder time, or null to disable the reminder."),
  }),
  z.object({
    id: taskId,
    action: z
      .literal("explain")
      .describe("Ask the assignee for an explanation."),
    text,
  }),
  z.object({
    id: taskId,
    action: z.literal("control").describe("Turn mandatory review on or off."),
    enabled: z
      .boolean()
      .describe("True requires an accepted review before the task can close."),
  }),
  z.object({
    id: taskId,
    action: z.literal("reopen").describe("Reopen a completed task."),
    text,
    dueAt: z.coerce.date().describe("Future deadline for the reopened task."),
  }),
])

export const taskRequestResource = z.object({
  id: z.string(),
  revision: z.number().int().positive(),
  kind: requestKinds,
  phase: requestPhases,
  requesterUserId: z.string(),
  reviewerUserId: z.string(),
  respondBy: z.date().nullable(),
  warningAt: z.date().nullable(),
  outcome: requestOutcomes.nullable(),
})

export const taskRequestResult = z.object({
  task: taskPublicResource,
  request: taskRequestResource,
})

export const reviewersResponse = z.object({
  data: z.array(z.object({ userId: z.string(), name: z.string() })),
})

const weekShift = z.tuple([
  z.number().int().min(0).max(1440),
  z.number().int().min(0).max(1440),
])
const week = z.array(weekShift.nullable()).length(7)

export const controlSettingsResource = z.object({
  timezone: z.string(),
  managerWeek: week,
  supervisorWeek: week,
  warningMinutes: z.number().int().positive(),
  responseMinutes: z.number().int().positive(),
})

export const updateControlSettingsRequest = z.object({
  managerWeek: week.describe(
    "Manager working week, Sunday first. Each day is `[startMinute, endMinute]` or null.",
  ),
  supervisorWeek: week.describe(
    "Supervisor working week, Sunday first. Each day is `[startMinute, endMinute]` or null.",
  ),
  warningMinutes: z
    .number()
    .int()
    .positive()
    .describe("Working minutes before a waiting request is marked at risk."),
  responseMinutes: z
    .number()
    .int()
    .positive()
    .describe(
      "Working minutes allowed for a supervisor reply. Must exceed `warningMinutes`.",
    ),
})

export const setControlGrantRequest = z.object({
  userId: userId("Member whose supervision right changes."),
  enabled: z
    .boolean()
    .describe(
      "True grants supervision. False revokes it and hands pending requests to the owner.",
    ),
})

export const controlGrantResource = z.object({
  userId: z.string(),
  enabled: z.boolean(),
})

export const controlSummaryResponse = z.object({
  asOf: z.date(),
  timezone: z.string(),
  review: z.number().int().nonnegative(),
  decision: z.number().int().nonnegative(),
  executorOverdue: z.number().int().nonnegative(),
  controlled: z.number().int().nonnegative(),
  responseOverdue: z.number().int().nonnegative(),
})

export const controlPerformanceResponse = z.object({
  asOf: z.date(),
  timezone: z.string(),
  data: z.array(
    z.object({
      assigneeUserId: z.string().nullable(),
      assigneeTeamId: z.string().nullable(),
      open: z.number().int().nonnegative(),
      inProgress: z.number().int().nonnegative(),
      executorOverdue: z.number().int().nonnegative(),
      withoutDue: z.number().int().nonnegative(),
      waiting: z.number().int().nonnegative(),
      doneToday: z.number().int().nonnegative(),
      lastActionAt: z.date().nullable(),
      lastActionTaskId: z.string().nullable(),
    }),
  ),
})

const flag = (what: string) =>
  z.union([z.boolean(), z.stringbool()]).optional().describe(what)

export const controlMetrics = z.enum([
  "open",
  "inProgress",
  "executorOverdue",
  "withoutDue",
  "waiting",
  "doneToday",
  "review",
  "decision",
  "controlled",
  "responseOverdue",
  "lastAction",
  "repeatedMoves",
  "returned",
  "unclaimed",
])
export type ControlMetric = z.infer<typeof controlMetrics>

const asOf = z.iso
  .datetime({ offset: true })
  .optional()
  .describe(
    "ISO timestamp that freezes deadline and counter calculations. Omit to use the current time.",
  )

export const controlItemsRequest = withPublicPaging(
  z.object({
    metric: controlMetrics.describe(
      "Counter or performance bucket whose tasks to list.",
    ),
    assigneeUserId: userId("Only this member's tasks.").optional(),
    assigneeTeamId: zodBigintAsString()
      .describe("Only this team's tasks. Get it from `inboxTeams.list`.")
      .optional(),
    repeatedMoves: flag("When true, only tasks moved more than once."),
    returned: flag("When true, only tasks returned after review."),
    unclaimed: flag("When true, only waiting requests nobody has claimed."),
    responseOverdue: flag("When true, only waiting requests past `respondBy`."),
    withoutDue: flag("When true, only open tasks with no deadline."),
    asOf,
  }),
)

export const controlItemsResponse = publicListResponse(
  taskPublicResource,
).extend({
  asOf: z.date(),
  timezone: z.string(),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
})

export const controlActivityRequest = withPublicPaging(
  z.object({
    asOf,
  }),
)

export const controlActivityResponse = z.object({
  asOf: z.date(),
  timezone: z.string(),
  data: z.array(z.record(z.string(), z.unknown())),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  pageCount: z.number().int().nonnegative(),
})

export const controlReadRequest = z.object({
  asOf,
})

export const allowedTaskActions = z.object({
  submitReview: z.boolean(),
  submitDecision: z.boolean(),
  claim: z.boolean(),
  reply: z.boolean(),
  supplement: z.boolean(),
  intervene: z.boolean(),
})

export const bindTaskTokenRequest = z.object({
  tokenId: zodBigintAsString().describe(
    "Named non-default workspace token whose only scope is `tasks`.",
  ),
  userId: userId("Member this token represents."),
})

export const taskTokenBindingResource = z.object({
  tokenId: z.string(),
  userId: z.string(),
  memberId: z.string().optional(),
  tokenName: z.string().optional(),
})
