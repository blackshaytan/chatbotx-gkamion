import { and, type DatabaseClient, eq, inArray } from "../../client"
import {
  taskNotificationOutboxModel as outbox,
  taskRequestModel as request,
  taskModel,
} from "../../schema"

type Current = typeof request.$inferSelect
type RequestChange = Partial<
  Pick<
    Current,
    | "phase"
    | "reviewerUserId"
    | "waitingSince"
    | "elapsedMs"
    | "warningAt"
    | "respondBy"
    | "resolvedAt"
    | "outcome"
  >
>

export const taskRequestRepository = {
  async waitingByTask(tx: DatabaseClient, workspaceId: string, ids: string[]) {
    const rows = await tx
      .select({ id: request.taskId, since: request.waitingSince })
      .from(request)
      .where(
        and(
          eq(request.workspaceId, workspaceId),
          inArray(request.taskId, ids),
          eq(request.phase, "waiting"),
        ),
      )
      .orderBy(request.taskId)
      .for("update")
    return new Map(rows.map((row) => [row.id, row.since]))
  },
  async listReviewerTasks(
    tx: DatabaseClient,
    workspaceId: string,
    userId: string,
  ) {
    return await tx
      .select({
        taskId: request.taskId,
        threadId: taskModel.threadId,
        assigneeUserId: taskModel.assigneeUserId,
      })
      .from(request)
      .innerJoin(
        taskModel,
        and(
          eq(taskModel.workspaceId, request.workspaceId),
          eq(taskModel.id, request.taskId),
        ),
      )
      .where(
        and(
          eq(request.workspaceId, workspaceId),
          eq(request.reviewerUserId, userId),
          inArray(request.phase, ["waiting", "clarification"]),
        ),
      )
      .orderBy(taskModel.id)
      .for("update", { of: taskModel })
  },
  async listActiveByTaskIds(
    tx: DatabaseClient,
    workspaceId: string,
    ids: string[],
  ) {
    if (!ids.length) {
      return []
    }
    return await tx
      .select()
      .from(request)
      .where(
        and(
          eq(request.workspaceId, workspaceId),
          inArray(request.taskId, ids),
          inArray(request.phase, ["waiting", "clarification"]),
        ),
      )
  },
  async lockActive(tx: DatabaseClient, workspaceId: string, taskId: string) {
    const [row] = await tx
      .select()
      .from(request)
      .where(
        and(
          eq(request.workspaceId, workspaceId),
          eq(request.taskId, taskId),
          inArray(request.phase, ["waiting", "clarification"]),
        ),
      )
      .for("update")
    return row ?? null
  },
  async insert(tx: DatabaseClient, values: typeof request.$inferInsert) {
    const [row] = await tx.insert(request).values(values).returning()
    return row
  },
  async advance(tx: DatabaseClient, current: Current, change: RequestChange) {
    const [updated] = await tx
      .update(request)
      .set({ ...change, revision: current.revision + 1 })
      .where(
        and(
          eq(request.workspaceId, current.workspaceId),
          eq(request.taskId, current.taskId),
          eq(request.id, current.id),
          eq(request.revision, current.revision),
          eq(request.phase, current.phase),
        ),
      )
      .returning()
    return updated
  },
  async enqueue(tx: DatabaseClient, values: typeof outbox.$inferInsert) {
    await tx.insert(outbox).values(values).onConflictDoNothing()
  },
  async enqueueMany(tx: DatabaseClient, rows: (typeof outbox.$inferInsert)[]) {
    if (rows.length) {
      await tx.insert(outbox).values(rows).onConflictDoNothing()
    }
  },
}
