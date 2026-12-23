import {
  type TaskApiAccess,
  taskControlService,
  taskForbiddenException,
} from "@chatbotx.io/business"
import type { RequestApiToken } from "@/middlewares/context"
import { apiTokenActor } from "./actor"

export const publicTaskAccess = async (
  context: {
    workspace: { id: string }
    apiToken?: RequestApiToken
  },
  write: boolean,
): Promise<TaskApiAccess> => {
  if (!context.apiToken) {
    throw taskForbiddenException()
  }
  return await taskControlService.resolveApiAccess({
    workspaceId: context.workspace.id,
    token: context.apiToken,
    write,
  })
}

export const requirePublicTaskPrincipal = async (
  context: {
    workspace: { id: string }
    apiToken?: RequestApiToken
  },
  write: boolean,
) => {
  const access = await publicTaskAccess(context, write)
  if (!access.personal) {
    throw taskForbiddenException()
  }
  return access
}

export const publicTaskCaller = async (
  context: {
    workspace: { id: string }
    apiToken?: RequestApiToken
  },
  write: boolean,
) => {
  const access = await publicTaskAccess(context, write)
  if (!access.personal) {
    return {
      actor: apiTokenActor(context.apiToken),
      accessScope: undefined,
      viewerUserId: undefined,
    }
  }
  return {
    actor: access.actor,
    accessScope: access.accessScope,
    viewerUserId: access.principal.userId,
  }
}
