import { and, type DatabaseClient, eq } from "../../client"
import type { TaskWeek } from "../../partials/task-control"
import {
  userModel as account,
  auditLogModel,
  taskTokenDelegationModel as delegation,
  taskControlGrantModel as grant,
  workspaceMemberModel as member,
  taskControlSettingsModel as settings,
  workspaceApiTokenModel as token,
  workspaceModel as workspace,
} from "../../schema"

export const taskControlRepository = {
  async lockWorkspace(
    tx: DatabaseClient,
    workspaceId: string,
    exclusive = false,
  ) {
    const [row] = await tx
      .select({ ownerId: workspace.ownerId, timezone: workspace.timezone })
      .from(workspace)
      .where(eq(workspace.id, workspaceId))
      .for(exclusive ? "no key update" : "share")
    return row
  },
  async grant(tx: DatabaseClient, values: typeof grant.$inferInsert) {
    const [created] = await tx
      .insert(grant)
      .values(values)
      .onConflictDoNothing()
      .returning({ id: grant.id })
    return created
  },
  async revoke(tx: DatabaseClient, workspaceId: string, userId: string) {
    const [removed] = await tx
      .delete(grant)
      .where(and(eq(grant.workspaceId, workspaceId), eq(grant.userId, userId)))
      .returning({ id: grant.id })
    return removed
  },
  async audit(tx: DatabaseClient, values: typeof auditLogModel.$inferInsert) {
    await tx.insert(auditLogModel).values(values)
  },
  async lockMember(
    tx: DatabaseClient,
    workspaceId: string,
    userId: string,
    lock = true,
  ) {
    const query = tx
      .select({ id: member.id, permissions: member.permissions })
      .from(member)
      .where(
        and(eq(member.workspaceId, workspaceId), eq(member.userId, userId)),
      )
    const [row] = lock ? await query.for("share") : await query
    return row
  },
  async lockToken(
    tx: DatabaseClient,
    workspaceId: string,
    tokenId: string,
    lock = true,
  ) {
    const query = tx
      .select({
        id: token.id,
        workspaceId: token.workspaceId,
        permission: token.permission,
        scopes: token.scopes,
        isDefault: token.isDefault,
      })
      .from(token)
      .where(and(eq(token.workspaceId, workspaceId), eq(token.id, tokenId)))
    const [row] = lock ? await query.for("share") : await query
    return row
  },
  async getSettings(tx: DatabaseClient, workspaceId: string) {
    const [row] = await tx
      .select()
      .from(settings)
      .where(eq(settings.workspaceId, workspaceId))
    return row ?? null
  },
  async saveSettings(
    tx: DatabaseClient,
    values: {
      workspaceId: string
      managerWeek: TaskWeek
      supervisorWeek: TaskWeek
      warningMinutes: number
      responseMinutes: number
    },
  ) {
    const [row] = await tx
      .insert(settings)
      .values(values)
      .onConflictDoUpdate({
        target: settings.workspaceId,
        set: {
          managerWeek: values.managerWeek,
          supervisorWeek: values.supervisorWeek,
          warningMinutes: values.warningMinutes,
          responseMinutes: values.responseMinutes,
        },
      })
      .returning()
    return row
  },
  async listReviewers(
    tx: DatabaseClient,
    workspaceId: string,
    ownerId: string,
  ) {
    const owner = await tx
      .select({ userId: account.id, name: account.name })
      .from(account)
      .where(eq(account.id, ownerId))
    const granted = await tx
      .select({ userId: grant.userId, name: account.name })
      .from(grant)
      .innerJoin(
        member,
        and(
          eq(member.id, grant.memberId),
          eq(member.workspaceId, grant.workspaceId),
          eq(member.userId, grant.userId),
        ),
      )
      .innerJoin(account, eq(account.id, grant.userId))
      .where(eq(grant.workspaceId, workspaceId))
    const reviewers = [...owner, ...granted]
    return reviewers.filter(
      (row, index) =>
        reviewers.findIndex((item) => item.userId === row.userId) === index,
    )
  },
  async bindDelegation(
    tx: DatabaseClient,
    values: typeof delegation.$inferInsert,
  ) {
    const [row] = await tx
      .insert(delegation)
      .values(values)
      .onConflictDoNothing()
      .returning()
    return row ?? null
  },
  async listDelegations(tx: DatabaseClient, workspaceId: string) {
    return await tx
      .select({
        tokenId: delegation.tokenId,
        userId: delegation.userId,
        memberId: delegation.memberId,
        tokenName: token.name,
      })
      .from(delegation)
      .innerJoin(
        token,
        and(
          eq(token.workspaceId, delegation.workspaceId),
          eq(token.id, delegation.tokenId),
        ),
      )
      .where(eq(delegation.workspaceId, workspaceId))
  },
  async listDelegationsForUser(
    tx: DatabaseClient,
    workspaceId: string,
    userId: string,
  ) {
    return await tx
      .select({ tokenId: delegation.tokenId })
      .from(delegation)
      .where(
        and(
          eq(delegation.workspaceId, workspaceId),
          eq(delegation.userId, userId),
        ),
      )
  },
  async findGrant(
    tx: DatabaseClient,
    workspaceId: string,
    userId: string,
    lock = true,
  ) {
    const query = tx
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
    const [row] = lock ? await query.for("share") : await query
    return row ?? null
  },
  async findDelegation(
    tx: DatabaseClient,
    workspaceId: string,
    tokenId: string,
    lock = true,
  ) {
    // A missing member must not make a delegated token look unbound.
    const query = tx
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
    const [row] = lock
      ? await query.for("share", { of: delegation })
      : await query
    return row ?? null
  },
}
