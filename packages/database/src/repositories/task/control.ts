import { and, type DatabaseClient, eq } from "../../client"
import {
  taskTokenDelegationModel as delegation,
  taskControlGrantModel as grant,
  workspaceMemberModel as member,
  taskControlSettingsModel as settings,
  workspaceApiTokenModel as token,
  workspaceModel as workspace,
} from "../../schema"

export const taskControlRepository = {
  async lockWorkspace(tx: DatabaseClient, workspaceId: string) {
    const [row] = await tx
      .select({ ownerId: workspace.ownerId, timezone: workspace.timezone })
      .from(workspace)
      .where(eq(workspace.id, workspaceId))
      .for("share")
    return row
  },
  async lockMember(tx: DatabaseClient, workspaceId: string, userId: string) {
    const [row] = await tx
      .select({ id: member.id, permissions: member.permissions })
      .from(member)
      .where(
        and(eq(member.workspaceId, workspaceId), eq(member.userId, userId)),
      )
      .for("share")
    return row
  },
  async lockToken(tx: DatabaseClient, workspaceId: string, tokenId: string) {
    const [row] = await tx
      .select({
        id: token.id,
        workspaceId: token.workspaceId,
        permission: token.permission,
        scopes: token.scopes,
        isDefault: token.isDefault,
      })
      .from(token)
      .where(and(eq(token.workspaceId, workspaceId), eq(token.id, tokenId)))
      .for("share")
    return row
  },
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
      .for("share")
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
      .for("share", { of: delegation })
    return row ?? null
  },
}
