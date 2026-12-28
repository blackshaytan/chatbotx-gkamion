import {
  and,
  type DatabaseClient,
  db,
  desc,
  eq,
  inArray,
  sql,
} from "../../client"
import {
  contactModel,
  conversationModel,
  taskCallbackModel,
} from "../../schema"
import type { TaskCallbackModel } from "../../types"

/** Unique index that makes a callback request create at most one task. */
export const TASK_CALLBACK_REQUEST_KEY =
  "TaskCallback_workspaceId_externalRequestId_key"

export type TaskCallbackInsert = typeof taskCallbackModel.$inferInsert

export const taskCallbackRepository = {
  async insert(props: {
    values: TaskCallbackInsert
    tx?: DatabaseClient
  }): Promise<void> {
    const { values, tx = db } = props
    await tx.insert(taskCallbackModel).values(values)
  },

  async findByRequestId(props: {
    workspaceId: string
    externalRequestId: string
    tx?: DatabaseClient
  }): Promise<TaskCallbackModel | undefined> {
    const { workspaceId, externalRequestId, tx = db } = props
    const [row] = await tx
      .select()
      .from(taskCallbackModel)
      .where(
        and(
          eq(taskCallbackModel.workspaceId, workspaceId),
          eq(taskCallbackModel.externalRequestId, externalRequestId),
        ),
      )
      .limit(1)
    return row
  },

  async updateByTaskId(props: {
    workspaceId: string
    taskId: string
    set: Pick<TaskCallbackInsert, "reason" | "attempts">
    tx?: DatabaseClient
  }): Promise<void> {
    const { workspaceId, taskId, set, tx = db } = props
    await tx
      .update(taskCallbackModel)
      .set(set)
      .where(
        and(
          eq(taskCallbackModel.workspaceId, workspaceId),
          eq(taskCallbackModel.taskId, taskId),
        ),
      )
  },

  /**
   * Contacts stored under any of the exact phone forms, served by
   * `idx_contact_workspace_phone_number`. Two rows already mean "ambiguous".
   */
  async listContactIdsByPhones(props: {
    workspaceId: string
    phoneNumbers: string[]
    limit: number
    tx?: DatabaseClient
  }): Promise<string[]> {
    const { workspaceId, phoneNumbers, limit, tx = db } = props
    if (phoneNumbers.length === 0) {
      return []
    }
    const rows = await tx
      .select({ id: contactModel.id })
      .from(contactModel)
      .where(
        and(
          eq(contactModel.workspaceId, workspaceId),
          inArray(contactModel.phoneNumber, phoneNumbers),
        ),
      )
      .limit(limit)
    return rows.map((row) => row.id)
  },

  /** The contact's most recently active conversation; the larger id wins a tie. */
  async findLatestConversationId(props: {
    workspaceId: string
    contactId: string
    tx?: DatabaseClient
  }): Promise<string | undefined> {
    const { workspaceId, contactId, tx = db } = props
    const [row] = await tx
      .select({ id: conversationModel.id })
      .from(conversationModel)
      .where(
        and(
          eq(conversationModel.workspaceId, workspaceId),
          eq(conversationModel.contactId, contactId),
        ),
      )
      .orderBy(
        desc(
          sql`coalesce(${conversationModel.lastActivityAt}, ${conversationModel.createdAt})`,
        ),
        desc(conversationModel.id),
      )
      .limit(1)
    return row?.id
  },
}
