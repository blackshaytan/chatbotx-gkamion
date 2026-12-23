import {
  and,
  countWithRelationsFilter,
  type DatabaseClient,
  db,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  notExists,
  sql,
} from "../../client"
import { OPEN_TASK_STATUSES } from "../../partials/task"
import {
  contactModel,
  conversationModel,
  inboxTeamMemberModel,
  inboxTeamModel,
  internalThreadModel,
  taskModel,
  taskRequestModel,
  taskTargetModel,
  taskWatcherModel,
  workspaceMemberModel,
  workspaceModel,
} from "../../schema"
import type { TaskModel, TaskTargetModel } from "../../types"
import { getCardContext } from "./card-context"
import {
  buildTaskListWhere,
  TASK_LIST_ORDER_BY,
  type TaskListFilter,
} from "./list-where"

export type TaskInsert = typeof taskModel.$inferInsert
export type TaskTargetInsert = typeof taskTargetModel.$inferInsert
export type TaskUpdate = Partial<
  Omit<TaskInsert, "id" | "workspaceId" | "threadId" | "createdAt">
>
export type TaskTargetWithContact = TaskTargetModel & {
  contact?: { fullName: string | null } | null
}

export type TaskWithRelations = TaskModel & {
  watchers: { userId: string }[]
  targets: TaskTargetWithContact[]
}
export type TaskAssignmentRow = Pick<TaskModel, keyof typeof assignmentColumns>

/** Fields required by task reminder/overdue notification delivery. */
export type TaskDueNotificationRow = {
  id: string
  workspaceId: string
  title: string
  assigneeUserId: string | null
  assigneeTeamId: string | null
  createdByUserId: string | null
}

const taskDueNotificationColumns = {
  id: taskModel.id,
  workspaceId: taskModel.workspaceId,
  title: taskModel.title,
  assigneeUserId: taskModel.assigneeUserId,
  assigneeTeamId: taskModel.assigneeTeamId,
  createdByUserId: taskModel.createdByUserId,
} as const

const withRelations = {
  watchers: { columns: { userId: true }, orderBy: { id: "asc" } },
  targets: {
    orderBy: { id: "asc" },
    with: { contact: { columns: { fullName: true } } },
  },
} as const

const assignmentColumns = {
  id: taskModel.id,
  workspaceId: taskModel.workspaceId,
  status: taskModel.status,
  dueAt: taskModel.dueAt,
  executionAccountedAt: taskModel.executionAccountedAt,
  executionOverdueMs: taskModel.executionOverdueMs,
  needsNewDue: taskModel.needsNewDue,
  threadId: taskModel.threadId,
  assigneeUserId: taskModel.assigneeUserId,
  assigneeTeamId: taskModel.assigneeTeamId,
}

const notWaiting = (tx: DatabaseClient) =>
  notExists(
    tx
      .select({ id: taskRequestModel.id })
      .from(taskRequestModel)
      .where(
        and(
          eq(taskRequestModel.workspaceId, taskModel.workspaceId),
          eq(taskRequestModel.taskId, taskModel.id),
          eq(taskRequestModel.phase, "waiting"),
        ),
      ),
  )

class TaskRepository {
  readonly getCardContext = getCardContext

  async findWorkspace(props: {
    workspaceId: string
    tx?: DatabaseClient
  }): Promise<{ ownerId: string; timezone: string } | undefined> {
    const { workspaceId, tx = db } = props
    const [row] = await tx
      .select({
        ownerId: workspaceModel.ownerId,
        timezone: workspaceModel.timezone,
      })
      .from(workspaceModel)
      .where(eq(workspaceModel.id, workspaceId))
      .limit(1)
    return row
  }

  /** The ids among `userIds` that are real members of the workspace. */
  async listMemberUserIds(props: {
    workspaceId: string
    userIds: string[]
    tx?: DatabaseClient
  }): Promise<string[]> {
    const { workspaceId, userIds, tx = db } = props
    if (userIds.length === 0) {
      return []
    }
    const rows = await tx
      .select({ userId: workspaceMemberModel.userId })
      .from(workspaceMemberModel)
      .where(
        and(
          eq(workspaceMemberModel.workspaceId, workspaceId),
          inArray(workspaceMemberModel.userId, userIds),
        ),
      )
    return rows.map((row) => row.userId)
  }

  async listTeamIds(props: {
    workspaceId: string
    teamIds: string[]
    tx?: DatabaseClient
  }): Promise<string[]> {
    const { workspaceId, teamIds, tx = db } = props
    if (teamIds.length === 0) {
      return []
    }
    const rows = await tx
      .select({ id: inboxTeamModel.id })
      .from(inboxTeamModel)
      .where(
        and(
          eq(inboxTeamModel.workspaceId, workspaceId),
          inArray(inboxTeamModel.id, teamIds),
        ),
      )
    return rows.map((row) => row.id)
  }

  async findContact(props: {
    workspaceId: string
    contactId: string
    tx?: DatabaseClient
  }): Promise<{ id: string } | undefined> {
    const { workspaceId, contactId, tx = db } = props
    const [row] = await tx
      .select({ id: contactModel.id })
      .from(contactModel)
      .where(
        and(
          eq(contactModel.workspaceId, workspaceId),
          eq(contactModel.id, contactId),
        ),
      )
      .limit(1)
    return row
  }

  async findConversation(props: {
    workspaceId: string
    conversationId: string
    tx?: DatabaseClient
  }): Promise<{ id: string; contactId: string; createdAt: Date } | undefined> {
    const { workspaceId, conversationId, tx = db } = props
    const [row] = await tx
      .select({
        id: conversationModel.id,
        contactId: conversationModel.contactId,
        createdAt: conversationModel.createdAt,
      })
      .from(conversationModel)
      .where(
        and(
          eq(conversationModel.workspaceId, workspaceId),
          eq(conversationModel.id, conversationId),
        ),
      )
      .limit(1)
    return row
  }

  /**
   * Which of the given contacts and conversations a member restricted to
   * assigned contacts may see: those whose conversation is assigned to them.
   */
  async listVisibleTargetIds(props: {
    workspaceId: string
    assignedUserId: string
    contactIds: string[]
    conversationIds: string[]
    tx?: DatabaseClient
  }): Promise<{ contactIds: string[]; conversationIds: string[] }> {
    const {
      workspaceId,
      assignedUserId,
      contactIds,
      conversationIds,
      tx = db,
    } = props
    if (contactIds.length === 0 && conversationIds.length === 0) {
      return { contactIds: [], conversationIds: [] }
    }
    const scope = and(
      eq(conversationModel.workspaceId, workspaceId),
      eq(conversationModel.assignedUserId, assignedUserId),
    )
    const [contacts, conversations] = await Promise.all([
      contactIds.length === 0
        ? []
        : tx
            .select({ id: conversationModel.contactId })
            .from(conversationModel)
            .where(
              and(scope, inArray(conversationModel.contactId, contactIds)),
            ),
      conversationIds.length === 0
        ? []
        : tx
            .select({ id: conversationModel.id })
            .from(conversationModel)
            .where(and(scope, inArray(conversationModel.id, conversationIds))),
    ])
    return {
      contactIds: contacts.map((row) => row.id),
      conversationIds: conversations.map((row) => row.id),
    }
  }

  async insertTask(props: {
    values: TaskInsert
    tx?: DatabaseClient
  }): Promise<TaskModel> {
    const { values, tx = db } = props
    const [task] = await tx.insert(taskModel).values(values).returning()
    return task
  }

  async listWatcherUserIds(props: {
    taskId: string
    tx?: DatabaseClient
  }): Promise<string[]> {
    const { taskId, tx = db } = props
    const rows = await tx
      .select({ userId: taskWatcherModel.userId })
      .from(taskWatcherModel)
      .where(eq(taskWatcherModel.taskId, taskId))
    return rows.map((row) => row.userId)
  }

  async insertWatchers(props: {
    rows: { taskId: string; userId: string }[]
    tx?: DatabaseClient
  }): Promise<void> {
    const { rows, tx = db } = props
    if (rows.length === 0) {
      return
    }
    await tx.insert(taskWatcherModel).values(rows).onConflictDoNothing()
  }

  async deleteWatcher(props: {
    taskId: string
    userId: string
    tx?: DatabaseClient
  }): Promise<void> {
    const { taskId, userId, tx = db } = props
    await tx
      .delete(taskWatcherModel)
      .where(
        and(
          eq(taskWatcherModel.taskId, taskId),
          eq(taskWatcherModel.userId, userId),
        ),
      )
  }

  async deleteWatchersForUser(props: {
    workspaceId: string
    userId: string
    tx?: DatabaseClient
  }): Promise<void> {
    const { workspaceId, userId, tx = db } = props
    await tx
      .delete(taskWatcherModel)
      .where(
        and(
          eq(taskWatcherModel.userId, userId),
          inArray(
            taskWatcherModel.taskId,
            tx
              .select({ id: taskModel.id })
              .from(taskModel)
              .where(eq(taskModel.workspaceId, workspaceId)),
          ),
        ),
      )
  }

  async insertTargets(props: {
    rows: TaskTargetInsert[]
    tx?: DatabaseClient
  }): Promise<void> {
    const { rows, tx = db } = props
    if (rows.length === 0) {
      return
    }
    await tx.insert(taskTargetModel).values(rows)
  }

  async findById(
    props: {
      workspaceId: string
      id: string
    } & (
      | { tx: DatabaseClient; forUpdate: true }
      | { tx?: DatabaseClient; forUpdate?: false }
    ),
  ): Promise<TaskWithRelations | undefined> {
    const { workspaceId, id, tx = db } = props
    if (props.forUpdate) {
      // Lock just the parent row before loading its relations in the same transaction.
      const [locked] = await tx
        .select({ id: taskModel.id })
        .from(taskModel)
        .where(
          and(eq(taskModel.workspaceId, workspaceId), eq(taskModel.id, id)),
        )
        .for("update")
      if (!locked) {
        return
      }
    }
    return await tx.query.taskModel.findFirst({
      where: { workspaceId, id },
      with: withRelations,
    })
  }

  async list(props: {
    filter: TaskListFilter
    limit: number
    offset: number
    tx?: DatabaseClient
  }): Promise<{ rows: TaskWithRelations[]; total: number }> {
    const { filter, limit, offset, tx = db } = props
    const where = buildTaskListWhere(filter)
    const [rows, total] = await Promise.all([
      tx.query.taskModel.findMany({
        where,
        orderBy: filter.orderByLastAction
          ? (table, { desc }) => [
              sql`(
                select max(m."createdAt") from "InternalMessage" as m
                where m."threadId" = ${table.threadId}
                  and m."workspaceId" = ${table.workspaceId}
                  and m."deletedAt" is null
              ) desc nulls last`,
              desc(table.id),
            ]
          : TASK_LIST_ORDER_BY,
        limit,
        offset,
        with: withRelations,
      }),
      countWithRelationsFilter({
        client: tx,
        table: taskModel,
        tsName: "taskModel",
        where,
      }),
    ])
    return { rows, total }
  }

  async count(props: {
    filter: TaskListFilter
    tx?: DatabaseClient
  }): Promise<number> {
    const { filter, tx = db } = props
    const where = buildTaskListWhere(filter)
    return await countWithRelationsFilter({
      client: tx,
      table: taskModel,
      tsName: "taskModel",
      where,
    })
  }

  async listTeamIdsForUser(props: {
    workspaceId: string
    userId: string
    tx?: DatabaseClient
  }): Promise<string[]> {
    const { workspaceId, userId, tx = db } = props
    const rows = await tx
      .select({ id: inboxTeamModel.id })
      .from(inboxTeamMemberModel)
      .innerJoin(
        inboxTeamModel,
        eq(inboxTeamMemberModel.inboxTeamId, inboxTeamModel.id),
      )
      .where(
        and(
          eq(inboxTeamModel.workspaceId, workspaceId),
          eq(inboxTeamMemberModel.userId, userId),
        ),
      )
    return rows.map((row) => row.id)
  }

  async update(props: {
    workspaceId: string
    id: string
    set: TaskUpdate
    tx?: DatabaseClient
  }): Promise<void> {
    const { workspaceId, id, set, tx = db } = props
    await tx
      .update(taskModel)
      .set(set)
      .where(and(eq(taskModel.workspaceId, workspaceId), eq(taskModel.id, id)))
  }

  /** Deleting the thread cascades its messages and members. */
  async deleteWithThread(props: {
    workspaceId: string
    id: string
    threadId: string
    tx?: DatabaseClient
  }): Promise<void> {
    const { workspaceId, id, threadId, tx = db } = props
    await tx
      .delete(taskModel)
      .where(and(eq(taskModel.workspaceId, workspaceId), eq(taskModel.id, id)))
    await tx
      .delete(internalThreadModel)
      .where(
        and(
          eq(internalThreadModel.workspaceId, workspaceId),
          eq(internalThreadModel.id, threadId),
        ),
      )
  }

  async listAssignedToUser(props: {
    workspaceId: string
    userId: string
    tx?: DatabaseClient
  }): Promise<TaskAssignmentRow[]> {
    const { workspaceId, userId, tx = db } = props
    return await tx
      .select(assignmentColumns)
      .from(taskModel)
      .where(
        and(
          eq(taskModel.workspaceId, workspaceId),
          eq(taskModel.assigneeUserId, userId),
        ),
      )
      .orderBy(taskModel.id)
      .for("update")
  }

  async listAssignedToTeams(props: {
    workspaceId: string
    teamIds: string[]
    tx?: DatabaseClient
  }): Promise<TaskAssignmentRow[]> {
    const { workspaceId, teamIds, tx = db } = props
    if (teamIds.length === 0) {
      return []
    }
    return await tx
      .select(assignmentColumns)
      .from(taskModel)
      .where(
        and(
          eq(taskModel.workspaceId, workspaceId),
          inArray(taskModel.assigneeTeamId, teamIds),
        ),
      )
      .orderBy(taskModel.id)
      .for("update")
  }

  async assignToUser(props: {
    workspaceId: string
    clocks: { id: string; executionOverdueMs: number; needsNewDue: boolean }[]
    now: Date
    userId: string
    tx?: DatabaseClient
  }): Promise<void> {
    const { workspaceId, clocks, now, userId, tx = db } = props
    if (clocks.length === 0) {
      return
    }
    // One statement for a departing member's entire queue, including history.
    await tx.execute(sql`
      UPDATE "Task" AS t
      SET "assigneeUserId" = ${userId}, "assigneeTeamId" = NULL,
          "executionOverdueMs" = c."executionOverdueMs", "needsNewDue" = c."needsNewDue",
          "executionAccountedAt" = ${now.toISOString()}, "updatedAt" = ${now.toISOString()}
      FROM jsonb_to_recordset(${JSON.stringify(clocks)}::jsonb)
        AS c(id bigint, "executionOverdueMs" bigint, "needsNewDue" boolean)
      WHERE t."workspaceId" = ${workspaceId} AND t.id = c.id
    `)
  }

  async claimDueReminders(props: {
    now: Date
    limit: number
    tx?: DatabaseClient
  }): Promise<TaskDueNotificationRow[]> {
    const { now, limit, tx = db } = props
    const dueTaskIds = tx
      .select({ id: taskModel.id })
      .from(taskModel)
      .where(
        and(
          inArray(taskModel.status, [...OPEN_TASK_STATUSES]),
          isNotNull(taskModel.remindAt),
          notWaiting(tx),
          eq(taskModel.needsNewDue, false),
          lte(taskModel.remindAt, now),
          isNull(taskModel.remindedAt),
        ),
      )
      .orderBy(taskModel.remindAt)
      .limit(limit)
      .for("update", { skipLocked: true })

    return await tx
      .update(taskModel)
      .set({ remindedAt: now })
      .where(inArray(taskModel.id, dueTaskIds))
      .returning(taskDueNotificationColumns)
  }

  async claimOverdue(props: {
    now: Date
    limit: number
    tx?: DatabaseClient
  }): Promise<TaskDueNotificationRow[]> {
    const { now, limit, tx = db } = props
    const overdueTaskIds = tx
      .select({ id: taskModel.id })
      .from(taskModel)
      .where(
        and(
          inArray(taskModel.status, [...OPEN_TASK_STATUSES]),
          isNotNull(taskModel.dueAt),
          notWaiting(tx),
          eq(taskModel.needsNewDue, false),
          lte(taskModel.dueAt, now),
          isNull(taskModel.overdueNotifiedAt),
        ),
      )
      .orderBy(taskModel.dueAt)
      .limit(limit)
      .for("update", { skipLocked: true })

    return await tx
      .update(taskModel)
      .set({ overdueNotifiedAt: now })
      .where(inArray(taskModel.id, overdueTaskIds))
      .returning(taskDueNotificationColumns)
  }
}

export const taskRepository = new TaskRepository()
