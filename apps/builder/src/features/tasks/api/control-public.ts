import {
  taskControlQuery,
  taskControlService,
  taskRequestService,
} from "@chatbotx.io/business"
import {
  possibleErrorsOnFindingResource,
  possibleErrorsOnListingResource,
  possibleErrorsOnTaskControl,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import { requirePublicTaskPrincipal } from "../lib/control-principal"
import { withTaskUrl, withTaskUrls } from "../lib/task-url"
import {
  controlActivityRequest,
  controlActivityResponse,
  controlGrantResource,
  controlItemsRequest,
  controlItemsResponse,
  controlPerformanceResponse,
  controlReadRequest,
  controlSettingsResource,
  controlSummaryResponse,
  interveneRequest,
  replyRequest,
  reviewersResponse,
  setControlGrantRequest,
  submitRequest,
  supplementRequest,
  taskRequestCurrent,
  taskRequestResult,
  updateControlSettingsRequest,
} from "../schema/control"
import { taskPublicResource } from "../schema/public"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("tasks")
const tags = ["Tasks"]
const taskIdFrom =
  "Get task ids from `tasks.list` (or the `id` returned by `tasks.create`)."
const personal =
  "Requires a named workspace token bound to a live member. An ordinary unbound token is refused."

const requestPayload = (request: {
  id: string
  revision: number
  kind: "review" | "decision"
  phase: "waiting" | "clarification" | "resolved"
  requesterUserId: string
  reviewerUserId: string
  respondBy: Date | null
  warningAt: Date | null
  outcome: "accepted" | "rework" | "approved" | "declined" | null
}) => ({
  id: request.id,
  revision: request.revision,
  kind: request.kind,
  phase: request.phase,
  requesterUserId: request.requesterUserId,
  reviewerUserId: request.reviewerUserId,
  respondBy: request.respondBy,
  warningAt: request.warningAt,
  outcome: request.outcome,
})

export const tasksControlPublicRouter = {
  reviewers: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/tasks/reviewers",
      summary: "List task reviewers",
      description: `${personal} Returns the workspace owner and members with an explicit supervision grant as \`{ userId, name }\`. Use a \`userId\` with \`tasks.submitRequest\`.`,
      tags,
    })
    .output(reviewersResponse)
    .errors(possibleErrorsOnListingResource)
    .handler(async ({ context }) => {
      const access = await requirePublicTaskPrincipal(context, false)
      return { data: await taskControlService.listReviewers(access.principal) }
    }),

  submitRequest: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/tasks/{id}/requests",
      summary: "Submit task request",
      description: `${taskIdFrom} ${personal} The assignee submits a \`review\` or a \`decision\`. \`reviewerUserId\` comes from \`tasks.reviewers\`. Only a decision may include attachments uploaded with \`tasks.attachments.upload\`. Returns the task and the new request.`,
      successStatus: 201,
      tags,
    })
    .input(submitRequest)
    .output(taskRequestResult)
    .errors(possibleErrorsOnTaskControl)
    .handler(async ({ context, input }) => {
      const access = await requirePublicTaskPrincipal(context, true)
      const result = await taskRequestService.submit({
        principal: access.principal,
        id: input.id,
        kind: input.kind,
        reviewerUserId: input.reviewerUserId,
        text: input.text,
        attachments: input.attachments,
      })
      return {
        task: await withTaskUrl(result.task),
        request: requestPayload(result.request),
      }
    }),

  claimRequest: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/tasks/{id}/requests/{requestId}/claim",
      summary: "Claim task request",
      description: `${taskIdFrom} Request id and \`revision\` come from \`tasks.get\`. ${personal} A supervisor takes over the active request without changing the assignee or clocks.`,
      tags,
    })
    .input(taskRequestCurrent)
    .output(taskRequestResult)
    .errors(possibleErrorsOnTaskControl)
    .handler(async ({ context, input }) => {
      const access = await requirePublicTaskPrincipal(context, true)
      const result = await taskRequestService.claim({
        principal: access.principal,
        ...input,
      })
      return {
        task: await withTaskUrl(result.task),
        request: requestPayload(result.request),
      }
    }),

  replyRequest: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/tasks/{id}/requests/{requestId}/reply",
      summary: "Reply to task request",
      description: `${taskIdFrom} Request id and \`revision\` come from \`tasks.get\`. ${personal} \`accepted\` completes a review. \`rework\` needs \`text\` and a future \`dueAt\`. \`approved\` or \`declined\` answers a decision and leaves the task open. \`clarify\` needs \`text\`.`,
      tags,
    })
    .input(replyRequest)
    .output(taskRequestResult)
    .errors(possibleErrorsOnTaskControl)
    .handler(async ({ context, input }) => {
      const access = await requirePublicTaskPrincipal(context, true)
      const result = await taskRequestService.reply({
        principal: access.principal,
        id: input.id,
        requestId: input.requestId,
        revision: input.revision,
        reply: input.reply,
        text: input.text,
        dueAt: "dueAt" in input ? input.dueAt : undefined,
      })
      return {
        task: await withTaskUrl(result.task),
        request: requestPayload(result.request),
      }
    }),

  supplementRequest: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/tasks/{id}/requests/{requestId}/supplement",
      summary: "Supplement task request",
      description: `${taskIdFrom} Request id and \`revision\` come from \`tasks.get\`. ${personal} The assignee answers a clarification. Attachments come from \`tasks.attachments.upload\`.`,
      tags,
    })
    .input(supplementRequest)
    .output(taskRequestResult)
    .errors(possibleErrorsOnTaskControl)
    .handler(async ({ context, input }) => {
      const access = await requirePublicTaskPrincipal(context, true)
      const result = await taskRequestService.supplement({
        principal: access.principal,
        ...input,
      })
      return {
        task: await withTaskUrl(result.task),
        request: requestPayload(result.request),
      }
    }),

  intervene: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/tasks/{id}/interventions",
      summary: "Intervene on task",
      description: `${taskIdFrom} ${personal} A supervisor may \`assign\` (\`assigneeUserId\` from \`workspaceMembers.list\` or \`assigneeTeamId\` from \`inboxTeams.list\`), change \`priority\`, \`reschedule\`, \`explain\`, toggle \`control\`, or \`reopen\` a completed task with a future \`dueAt\`.`,
      tags,
    })
    .input(interveneRequest)
    .output(taskPublicResource)
    .errors(possibleErrorsOnTaskControl)
    .handler(async ({ context, input }) => {
      const access = await requirePublicTaskPrincipal(context, true)
      const task = await taskControlService.intervene({
        ...input,
        principal: access.principal,
      })
      return await withTaskUrl(task)
    }),

  controlSummary: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/tasks/control/summary",
      summary: "Get task control summary",
      description: `${personal} Supervisor counters: \`review\`, \`decision\`, \`executorOverdue\`, \`controlled\` and \`responseOverdue\`. The counters may overlap and must not be added together.`,
      tags,
    })
    .input(controlReadRequest)
    .output(controlSummaryResponse)
    .errors(possibleErrorsOnListingResource)
    .handler(async ({ context, input }) => {
      const access = await requirePublicTaskPrincipal(context, false)
      return await taskControlQuery.summary({
        principal: access.principal,
        asOf: input.asOf ? new Date(input.asOf) : undefined,
      })
    }),

  controlPerformance: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/tasks/control/performance",
      summary: "Get task control performance",
      description: `${personal} Groups open work by the current assignee member or team. A team task is counted once on the team.`,
      tags,
    })
    .input(controlReadRequest)
    .output(controlPerformanceResponse)
    .errors(possibleErrorsOnListingResource)
    .handler(async ({ context, input }) => {
      const access = await requirePublicTaskPrincipal(context, false)
      return await taskControlQuery.performance({
        principal: access.principal,
        asOf: input.asOf ? new Date(input.asOf) : undefined,
      })
    }),

  controlItems: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/tasks/control/items",
      summary: "List task control items",
      description: `${personal} Pages the tasks behind one \`metric\`. Optional \`assigneeUserId\` from \`workspaceMembers.list\` or \`assigneeTeamId\` from \`inboxTeams.list\`. Extra flags: \`repeatedMoves\`, \`returned\`, \`unclaimed\`, \`responseOverdue\`, \`withoutDue\`.`,
      tags,
    })
    .input(controlItemsRequest)
    .output(controlItemsResponse)
    .errors(possibleErrorsOnListingResource)
    .handler(async ({ context, input }) => {
      const access = await requirePublicTaskPrincipal(context, false)
      const page = await taskControlQuery.items({
        principal: access.principal,
        metric: input.metric,
        page: input.page,
        perPage: input.perPage,
        assigneeUserId: input.assigneeUserId,
        assigneeTeamId: input.assigneeTeamId,
        repeatedMoves: input.repeatedMoves,
        returned: input.returned,
        unclaimed: input.unclaimed,
        responseOverdue: input.responseOverdue,
        withoutDue: input.withoutDue,
        asOf: input.asOf ? new Date(input.asOf) : undefined,
      })
      return {
        ...page,
        data: await withTaskUrls(context.workspace.id, page.data),
      }
    }),

  controlActivity: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/tasks/control/activity",
      summary: "List task control activity",
      description: `${personal} Recent task feed events, newest first, with the task attached. Hidden contacts and conversations stay hidden.`,
      tags,
    })
    .input(controlActivityRequest)
    .output(controlActivityResponse)
    .errors(possibleErrorsOnListingResource)
    .handler(async ({ context, input }) => {
      const access = await requirePublicTaskPrincipal(context, false)
      return await taskControlQuery.activity({
        principal: access.principal,
        page: input.page,
        perPage: input.perPage,
        asOf: input.asOf ? new Date(input.asOf) : undefined,
      })
    }),

  controlSettings: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/tasks/control/settings",
      summary: "Get task control settings",
      description: `${personal} Returns manager and supervisor weeks and the response limits. Missing settings use the defaults. Times use the workspace timezone.`,
      tags,
    })
    .output(controlSettingsResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context }) => {
      const access = await requirePublicTaskPrincipal(context, false)
      return await taskControlService.getSettings(access.principal)
    }),

  updateControlSettings: workspaceTokenAuthAPI
    .route({
      method: "PATCH",
      path: "/v1/tasks/control/settings",
      summary: "Update task control settings",
      description: `${personal} Only a token bound to the workspace owner may change the weeks and response limits. \`warningMinutes\` must be less than \`responseMinutes\`.`,
      tags,
    })
    .input(updateControlSettingsRequest)
    .output(controlSettingsResource)
    .errors(possibleErrorsOnTaskControl)
    .handler(async ({ context, input }) => {
      const access = await requirePublicTaskPrincipal(context, true)
      return await taskControlService.updateSettings(access.principal, input)
    }),

  setControlGrant: workspaceTokenAuthAPI
    .route({
      method: "PUT",
      path: "/v1/tasks/control/grants/{userId}",
      summary: "Set task control grant",
      description: `${personal} Only a token bound to the workspace owner may grant or revoke supervision. \`userId\` comes from \`workspaceMembers.list\`. Member permission updates cannot transfer this right.`,
      tags,
    })
    .input(setControlGrantRequest)
    .output(controlGrantResource)
    .errors(possibleErrorsOnTaskControl)
    .handler(async ({ context, input }) => {
      const access = await requirePublicTaskPrincipal(context, true)
      return await taskControlService.setGrant({
        principal: access.principal,
        userId: input.userId,
        enabled: input.enabled,
      })
    }),
}
