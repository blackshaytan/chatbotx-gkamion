import type { DatabaseClient } from "@chatbotx.io/database/client"
import { workspaceApiTokenPermissions } from "@chatbotx.io/database/partials"
import { taskControlRepository as control } from "@chatbotx.io/database/repositories"
import { hasContactsAccess } from "../workspace-member/permissions"
import type { TaskPrincipal } from "./actor"
import { canManageTasks, delegatedTaskPrincipal } from "./control-access"
import { taskForbiddenException } from "./permissions"

export const resolveControlIdentity = async (
  tx: DatabaseClient,
  principal: TaskPrincipal,
  ownerId: string,
  lock = true,
  write = true,
) => {
  const { workspaceId, userId, tokenId, support } = principal
  if (support !== false) {
    throw taskForbiddenException()
  }
  const member = await control.lockMember(tx, workspaceId, userId, lock)
  const active = userId === ownerId || Boolean(member)
  if (!active) {
    throw taskForbiddenException()
  }
  if (tokenId !== null) {
    const token = await control.lockToken(tx, workspaceId, tokenId, lock)
    if (!token) {
      throw taskForbiddenException()
    }
    const binding = await control.findDelegation(tx, workspaceId, tokenId, lock)
    const delegated = delegatedTaskPrincipal({
      workspaceId,
      token: {
        ...token,
        permission: workspaceApiTokenPermissions.parse(token.permission),
      },
      delegation: binding?.binding ?? null,
      active: Boolean(member && binding?.activeMemberId === member.id),
      write,
    })
    if (delegated?.userId !== userId) {
      throw taskForbiddenException()
    }
  }
  const granted = Boolean(
    await control.findGrant(tx, workspaceId, userId, lock),
  )
  const permissions = member?.permissions
  const unrestricted = ownerId === userId || permissions?.superAdmin === true
  return {
    manage: canManageTasks({ userId, ownerId, active, support, granted }),
    isOwner: userId === ownerId,
    isWorkspaceAdmin: member?.permissions?.superAdmin === true,
    accessScope: {
      hideTargets: !(
        unrestricted ||
        (permissions && hasContactsAccess(permissions))
      ),
      restrictToAssignedUserId:
        !unrestricted && permissions?.onlyAssignedContacts ? userId : undefined,
    },
  }
}
