import {
  taskAllowedActions,
  taskControlQuery,
  taskControlService,
  taskRequestService,
} from "@chatbotx.io/business"
import { zodBigintAsString } from "@chatbotx.io/utils"
import z from "zod"
import { withWorkspaceIdSchema } from "@/features/workspaces/schema/resource"
import { workspaceAuthorizedMidddleware } from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import { sessionTaskPrincipal } from "../lib/session"
import { withTaskUrl, withTaskUrls } from "../lib/task-url"
import {
  bindTaskTokenRequest,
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
  taskTokenBindingResource,
  updateControlSettingsRequest,
} from "../schema/control"
import { taskPublicResource } from "../schema/public"

const tags = ["Tasks"]
const workspaceId = withWorkspaceIdSchema.shape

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

const noTaskActions = {
  submitReview: false,
  submitDecision: false,
  claim: false,
  reply: false,
  supplement: false,
  intervene: false,
}

type SessionActionContext = {
  user: { id: string }
  workspace: { id: string }
  isSupportSession?: boolean
}

export const sessionTaskActionsForMany = async (
  context: SessionActionContext,
  tasks: Parameters<typeof taskAllowedActions>[0]["task"][],
) => {
  const principal = sessionTaskPrincipal({
    ...context,
    isSupportSession: context.isSupportSession === true,
  })
  if (principal.support) {
    return tasks.map(() => noTaskActions)
  }
  try {
    const identity = await taskControlService.requirePrincipal(principal, false)
    return tasks.map((task) =>
      taskAllowedActions({
        principal,
        manage: identity.manage,
        task,
      }),
    )
  } catch (error) {
    if (
      error instanceof Error &&
      "httpStatusCode" in error &&
      error.httpStatusCode === 403
    ) {
      return tasks.map(() => noTaskActions)
    }
    throw error
  }
}

export const sessionTaskActions = async (
  context: SessionActionContext,
  task: Parameters<typeof taskAllowedActions>[0]["task"],
) => {
  const [actions] = await sessionTaskActionsForMany(context, [task])
  return actions ?? noTaskActions
}

export const tasksControlAuthenticatedAPI = {
  reviewers: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/tasks/reviewers",
      summary: "List task reviewers",
      tags,
    })
    .input(z.object(workspaceId))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(reviewersResponse)
    .handler(async ({ context }) => ({
      data: await taskControlService.listReviewers(
        sessionTaskPrincipal(context),
      ),
    })),

  submitRequest: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/tasks/{id}/requests",
      summary: "Submit task request",
      successStatus: 201,
      tags,
    })
    .input(submitRequest.and(z.object(workspaceId)))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(taskRequestResult)
    .handler(async ({ context, input }) => {
      const result = await taskRequestService.submit({
        principal: sessionTaskPrincipal(context),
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

  claimRequest: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/tasks/{id}/requests/{requestId}/claim",
      summary: "Claim task request",
      tags,
    })
    .input(taskRequestCurrent.extend(workspaceId))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(taskRequestResult)
    .handler(async ({ context, input }) => {
      const result = await taskRequestService.claim({
        principal: sessionTaskPrincipal(context),
        id: input.id,
        requestId: input.requestId,
        revision: input.revision,
      })
      return {
        task: await withTaskUrl(result.task),
        request: requestPayload(result.request),
      }
    }),

  replyRequest: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/tasks/{id}/requests/{requestId}/reply",
      summary: "Reply to task request",
      tags,
    })
    .input(replyRequest.and(z.object(workspaceId)))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(taskRequestResult)
    .handler(async ({ context, input }) => {
      const result = await taskRequestService.reply({
        principal: sessionTaskPrincipal(context),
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

  supplementRequest: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/tasks/{id}/requests/{requestId}/supplement",
      summary: "Supplement task request",
      tags,
    })
    .input(supplementRequest.extend(workspaceId))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(taskRequestResult)
    .handler(async ({ context, input }) => {
      const result = await taskRequestService.supplement({
        principal: sessionTaskPrincipal(context),
        id: input.id,
        requestId: input.requestId,
        revision: input.revision,
        text: input.text,
        attachments: input.attachments,
      })
      return {
        task: await withTaskUrl(result.task),
        request: requestPayload(result.request),
      }
    }),

  intervene: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/tasks/{id}/interventions",
      summary: "Intervene on task",
      tags,
    })
    .input(interveneRequest.and(z.object(workspaceId)))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(taskPublicResource)
    .handler(async ({ context, input }) => {
      const { workspaceId: _workspaceId, ...command } = input
      return await withTaskUrl(
        await taskControlService.intervene({
          ...command,
          principal: sessionTaskPrincipal(context),
        }),
      )
    }),

  controlSummary: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/tasks/control/summary",
      summary: "Get task control summary",
      tags,
    })
    .input(controlReadRequest.extend(workspaceId))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(controlSummaryResponse)
    .handler(
      async ({ context, input }) =>
        await taskControlQuery.summary({
          principal: sessionTaskPrincipal(context),
          asOf: input.asOf ? new Date(input.asOf) : undefined,
        }),
    ),

  controlPerformance: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/tasks/control/performance",
      summary: "Get task control performance",
      tags,
    })
    .input(controlReadRequest.extend(workspaceId))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(controlPerformanceResponse)
    .handler(
      async ({ context, input }) =>
        await taskControlQuery.performance({
          principal: sessionTaskPrincipal(context),
          asOf: input.asOf ? new Date(input.asOf) : undefined,
        }),
    ),

  controlItems: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/tasks/control/items",
      summary: "List task control items",
      tags,
    })
    .input(controlItemsRequest.extend(workspaceId))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(controlItemsResponse)
    .handler(async ({ context, input }) => {
      const page = await taskControlQuery.items({
        principal: sessionTaskPrincipal(context),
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
        data: await withTaskUrls(input.workspaceId, page.data),
      }
    }),

  controlActivity: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/tasks/control/activity",
      summary: "List task control activity",
      tags,
    })
    .input(controlActivityRequest.extend(workspaceId))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(controlActivityResponse)
    .handler(
      async ({ context, input }) =>
        await taskControlQuery.activity({
          principal: sessionTaskPrincipal(context),
          page: input.page,
          perPage: input.perPage,
          asOf: input.asOf ? new Date(input.asOf) : undefined,
        }),
    ),

  controlSettings: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/tasks/control/settings",
      summary: "Get task control settings",
      tags,
    })
    .input(z.object(workspaceId))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(controlSettingsResource)
    .handler(
      async ({ context }) =>
        await taskControlService.getSettings(sessionTaskPrincipal(context)),
    ),

  updateControlSettings: authorizedAPI
    .route({
      method: "PATCH",
      path: "/workspaces/{workspaceId}/tasks/control/settings",
      summary: "Update task control settings",
      tags,
    })
    .input(updateControlSettingsRequest.extend(workspaceId))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(controlSettingsResource)
    .handler(
      async ({ context, input }) =>
        await taskControlService.updateSettings(sessionTaskPrincipal(context), {
          managerWeek: input.managerWeek,
          supervisorWeek: input.supervisorWeek,
          warningMinutes: input.warningMinutes,
          responseMinutes: input.responseMinutes,
        }),
    ),

  setControlGrant: authorizedAPI
    .route({
      method: "PUT",
      path: "/workspaces/{workspaceId}/tasks/control/grants/{userId}",
      summary: "Set task control grant",
      tags,
    })
    .input(setControlGrantRequest.extend(workspaceId))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(controlGrantResource)
    .handler(
      async ({ context, input }) =>
        await taskControlService.setGrant({
          principal: sessionTaskPrincipal(context),
          userId: input.userId,
          enabled: input.enabled,
        }),
    ),

  listTokenBindings: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/tasks/control/tokens",
      summary: "List task token bindings",
      tags,
    })
    .input(z.object(workspaceId))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(z.object({ data: z.array(taskTokenBindingResource) }))
    .handler(async ({ context }) => ({
      data: await taskControlService.listTokenBindings(
        sessionTaskPrincipal(context),
      ),
    })),

  bindToken: authorizedAPI
    .route({
      method: "PUT",
      path: "/workspaces/{workspaceId}/tasks/control/tokens/{tokenId}",
      summary: "Bind task token",
      tags,
    })
    .input(bindTaskTokenRequest.extend(workspaceId))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(taskTokenBindingResource)
    .handler(
      async ({ context, input }) =>
        await taskControlService.bindToken(sessionTaskPrincipal(context), {
          tokenId: input.tokenId,
          userId: input.userId,
        }),
    ),

  unbindToken: authorizedAPI
    .route({
      method: "DELETE",
      path: "/workspaces/{workspaceId}/tasks/control/tokens/{tokenId}",
      summary: "Unbind task token",
      successStatus: 204,
      tags,
    })
    .input(
      z.object({
        ...workspaceId,
        tokenId: zodBigintAsString(),
      }),
    )
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .handler(async ({ context, input }) => {
      await taskControlService.unbindToken(
        sessionTaskPrincipal(context),
        input.tokenId,
      )
    }),
}
