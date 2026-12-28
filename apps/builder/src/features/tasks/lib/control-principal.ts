import {
  type TaskApiAccess,
  taskControlService,
  taskForbiddenException,
} from "@chatbotx.io/business"
import { ORPCError } from "@orpc/server"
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

/** For operations on the whole workspace: a member-bound token is refused. */
export const requirePublicTaskWorkspaceToken = async (
  context: {
    workspace: { id: string }
    apiToken?: RequestApiToken
  },
  write: boolean,
): Promise<void> => {
  const access = await publicTaskAccess(context, write)
  if (access.personal) {
    throw taskForbiddenException()
  }
}

/**
 * The second scope of an operation that needs both `tasks` and `contacts`: a
 * scope array on the route middleware means "any of", so it cannot express it.
 * `null` scopes means unrestricted, as in `requireTokenScope`.
 */
export const requireContactsTokenScope = (apiToken?: RequestApiToken): void => {
  const scopes = apiToken?.scopes
  if (scopes && !scopes.includes("contacts")) {
    throw new ORPCError("FORBIDDEN", {
      message: "Token is not authorized for the 'contacts' scope",
    })
  }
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
