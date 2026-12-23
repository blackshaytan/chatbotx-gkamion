import type { WorkspaceApiTokenPermission } from "@chatbotx.io/database/partials"
import type { TaskPrincipal } from "./actor"

type ControlIdentity = Pick<TaskPrincipal, "userId" | "support"> & {
  ownerId: string
  active: boolean
  granted: boolean
}

export const canGrantTaskControl = (identity: ControlIdentity) =>
  identity.active && !identity.support && identity.userId === identity.ownerId

export const canManageTasks = (identity: ControlIdentity) =>
  canGrantTaskControl(identity) ||
  (identity.active && !identity.support && identity.granted)

type ControlToken = {
  id: string
  workspaceId: string
  isDefault: boolean
  scopes: readonly string[] | null
  permission: WorkspaceApiTokenPermission
}

/** Both records and the membership check must come from the current workspace transaction. */
export const delegatedTaskPrincipal = (input: {
  workspaceId: string
  token: ControlToken | null
  delegation:
    | (Pick<TaskPrincipal, "workspaceId" | "userId"> & { tokenId: string })
    | null
  active: boolean
  write: boolean
}): TaskPrincipal | null => {
  const { workspaceId, token, delegation } = input
  if (
    !(input.active && token && delegation) ||
    token.workspaceId !== workspaceId ||
    delegation.workspaceId !== workspaceId ||
    token.id !== delegation.tokenId ||
    token.isDefault ||
    token.scopes?.length !== 1 ||
    token.scopes[0] !== "tasks" ||
    (input.write && token.permission !== "full")
  ) {
    return null
  }
  return {
    workspaceId,
    userId: delegation.userId,
    tokenId: token.id,
    support: false,
  }
}
