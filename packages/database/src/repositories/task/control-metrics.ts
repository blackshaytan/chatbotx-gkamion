import { sql } from "drizzle-orm"
import { and, type DatabaseClient, db, desc, eq, isNull } from "../../client"
import { internalMessageModel, taskModel, taskRequestModel } from "../../schema"
import type { InternalMessageModel } from "../../types"

const open = sql`${taskModel.status} in ('todo', 'in_progress')`
const waiting = sql`exists (
  select 1 from ${taskRequestModel} as r
  where r."workspaceId" = ${taskModel.workspaceId}
    and r."taskId" = ${taskModel.id}
    and r."phase" = 'waiting'
)`

export type TaskPerformanceRow = {
  assigneeUserId: string | null
  assigneeTeamId: string | null
  open: number
  inProgress: number
  executorOverdue: number
  withoutDue: number
  waiting: number
  doneToday: number
  lastActionAt: Date | null
  lastActionTaskId: string | null
}

export type TaskActivityRow = InternalMessageModel & { taskId: string }

const dayDone = (from: Date, before: Date) =>
  sql`${taskModel.status} = 'done' and ${taskModel.completedAt} >= ${from} and ${taskModel.completedAt} < ${before}`

export const taskControlMetricsRepository = {
  async performance(props: {
    workspaceId: string
    asOf: Date
    doneFrom: Date
    doneBefore: Date
    tx?: DatabaseClient
  }): Promise<TaskPerformanceRow[]> {
    const { workspaceId, asOf, doneFrom, doneBefore, tx = db } = props
    const overdue = sql`${open} and not ${waiting} and ${taskModel.dueAt} < ${asOf} and ${taskModel.needsNewDue} = false`
    const rows = await tx
      .select({
        assigneeUserId: taskModel.assigneeUserId,
        assigneeTeamId: taskModel.assigneeTeamId,
        open: sql<number>`(count(*) filter (where ${open}))::int`,
        inProgress: sql<number>`(count(*) filter (where ${taskModel.status} = 'in_progress'))::int`,
        executorOverdue: sql<number>`(count(*) filter (where ${overdue}))::int`,
        withoutDue: sql<number>`(count(*) filter (where ${open} and ${taskModel.dueAt} is null))::int`,
        waiting: sql<number>`(count(*) filter (where ${open} and ${waiting}))::int`,
        doneToday: sql<number>`(count(*) filter (where ${dayDone(doneFrom, doneBefore)}))::int`,
      })
      .from(taskModel)
      .where(eq(taskModel.workspaceId, workspaceId))
      .groupBy(taskModel.assigneeUserId, taskModel.assigneeTeamId)

    const actions = await tx
      .select({
        assigneeUserId: taskModel.assigneeUserId,
        assigneeTeamId: taskModel.assigneeTeamId,
        lastActionAt: sql<Date | null>`max(${internalMessageModel.createdAt})`,
        lastActionTaskId: sql<
          string | null
        >`(array_agg(${taskModel.id} order by ${internalMessageModel.createdAt} desc, ${internalMessageModel.id} desc))[1]`,
      })
      .from(taskModel)
      .innerJoin(
        internalMessageModel,
        and(
          eq(internalMessageModel.threadId, taskModel.threadId),
          eq(internalMessageModel.workspaceId, taskModel.workspaceId),
          isNull(internalMessageModel.deletedAt),
        ),
      )
      .where(eq(taskModel.workspaceId, workspaceId))
      .groupBy(taskModel.assigneeUserId, taskModel.assigneeTeamId)

    const actionByGroup = new Map(
      actions.map((row) => [
        `${row.assigneeUserId ?? ""}:${row.assigneeTeamId ?? ""}`,
        row,
      ]),
    )
    return rows
      .map((row) => {
        const action = actionByGroup.get(
          `${row.assigneeUserId ?? ""}:${row.assigneeTeamId ?? ""}`,
        )
        return {
          ...row,
          lastActionAt: action?.lastActionAt
            ? new Date(action.lastActionAt)
            : null,
          lastActionTaskId: action?.lastActionTaskId ?? null,
        }
      })
      .filter(
        (row) => row.open + row.doneToday > 0 || row.lastActionAt !== null,
      )
  },

  async activity(props: {
    workspaceId: string
    limit: number
    offset: number
    tx?: DatabaseClient
  }): Promise<{ rows: TaskActivityRow[]; total: number }> {
    const { workspaceId, limit, offset, tx = db } = props
    const scope = and(
      eq(taskModel.workspaceId, workspaceId),
      eq(internalMessageModel.workspaceId, workspaceId),
      isNull(internalMessageModel.deletedAt),
    )
    const joined = and(
      eq(taskModel.threadId, internalMessageModel.threadId),
      eq(taskModel.workspaceId, internalMessageModel.workspaceId),
    )
    const [rows, counted] = await Promise.all([
      tx
        .select({
          message: internalMessageModel,
          taskId: taskModel.id,
        })
        .from(internalMessageModel)
        .innerJoin(taskModel, joined)
        .where(scope)
        .orderBy(
          desc(internalMessageModel.createdAt),
          desc(internalMessageModel.id),
        )
        .limit(limit)
        .offset(offset),
      tx
        .select({ total: sql<number>`count(*)::int` })
        .from(internalMessageModel)
        .innerJoin(taskModel, joined)
        .where(scope),
    ])
    return {
      rows: rows.map(({ message, taskId }) => ({ ...message, taskId })),
      total: counted[0]?.total ?? 0,
    }
  },

  async listByIds(props: {
    workspaceId: string
    ids: string[]
    tx?: DatabaseClient
  }) {
    const { workspaceId, ids, tx = db } = props
    if (!ids.length) {
      return []
    }
    const rows = await tx.query.taskModel.findMany({
      where: { workspaceId, id: { in: ids } },
      with: {
        watchers: { columns: { userId: true }, orderBy: { id: "asc" } },
        targets: {
          orderBy: { id: "asc" },
          with: { contact: { columns: { fullName: true } } },
        },
      },
    })
    const byId = new Map(rows.map((row) => [row.id, row]))
    return ids.flatMap((id) => {
      const row = byId.get(id)
      return row ? [row] : []
    })
  },
}
