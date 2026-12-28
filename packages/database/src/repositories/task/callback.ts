import {
  and,
  type DatabaseClient,
  db,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  notExists,
  or,
  sql,
} from "../../client"
import { OPEN_TASK_STATUSES } from "../../partials/task"
import {
  contactModel,
  conversationModel,
  taskCallbackModel,
  taskModel,
  taskTargetModel,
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

  async findByTaskId(props: {
    workspaceId: string
    taskId: string
    tx?: DatabaseClient
  }): Promise<TaskCallbackModel | undefined> {
    const { workspaceId, taskId, tx = db } = props
    const [row] = await tx
      .select()
      .from(taskCallbackModel)
      .where(
        and(
          eq(taskCallbackModel.workspaceId, workspaceId),
          eq(taskCallbackModel.taskId, taskId),
        ),
      )
      .limit(1)
    return row
  },

  /**
   * Open tasks with this exact title that lack the callback row or a contact
   * target, oldest first.
   */
  async listOpenUnlinkedTaskIds(props: {
    workspaceId: string
    title: string
    tx?: DatabaseClient
  }): Promise<string[]> {
    const { workspaceId, title, tx = db } = props
    const contactTarget = tx
      .select({ id: taskTargetModel.id })
      .from(taskTargetModel)
      .where(
        and(
          eq(taskTargetModel.taskId, taskModel.id),
          isNotNull(taskTargetModel.contactId),
        ),
      )
    const rows = await tx
      .select({ id: taskModel.id })
      .from(taskModel)
      .leftJoin(taskCallbackModel, eq(taskCallbackModel.taskId, taskModel.id))
      .where(
        and(
          eq(taskModel.workspaceId, workspaceId),
          eq(taskModel.title, title),
          inArray(taskModel.status, [...OPEN_TASK_STATUSES]),
          or(isNull(taskCallbackModel.id), notExists(contactTarget)),
        ),
      )
      .orderBy(taskModel.id)
    return rows.map((row) => row.id)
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
