import { and, type DatabaseClient, eq } from "../../client"
import {
  taskTokenDelegationModel as delegation,
  taskControlGrantModel as grant,
  workspaceMemberModel as member,
  taskControlSettingsModel as settings,
} from "../../schema"

export const taskControlRepository = {
  async getSettings(tx: DatabaseClient, workspaceId: string) {
    const [row] = await tx
      .select()
      .from(settings)
      .where(eq(settings.workspaceId, workspaceId))
    return row ?? null
  },
  async findGrant(tx: DatabaseClient, workspaceId: string, userId: string) {
    const [row] = await tx
      .select({ id: grant.id })
      .from(grant)
      .innerJoin(
        member,
        and(
          eq(member.id, grant.memberId),
          eq(member.workspaceId, grant.workspaceId),
          eq(member.userId, grant.userId),
        ),
      )
      .where(and(eq(grant.workspaceId, workspaceId), eq(grant.userId, userId)))
    return row ?? null
  },
  async findDelegation(
    tx: DatabaseClient,
    workspaceId: string,
    tokenId: string,
  ) {
    // A missing member must not make a delegated token look unbound.
    const [row] = await tx
      .select({ binding: delegation, activeMemberId: member.id })
      .from(delegation)
      .leftJoin(
        member,
        and(
          eq(member.id, delegation.memberId),
          eq(member.workspaceId, delegation.workspaceId),
          eq(member.userId, delegation.userId),
        ),
      )
      .where(
        and(
          eq(delegation.workspaceId, workspaceId),
          eq(delegation.tokenId, tokenId),
        ),
      )
    return row ?? null
  },
}
