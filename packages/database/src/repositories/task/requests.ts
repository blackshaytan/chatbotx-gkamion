import { and, type DatabaseClient, eq, inArray } from "../../client"
import {
  taskNotificationOutboxModel as outbox,
  taskRequestModel as request,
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
    await tx.insert(outbox).values(values)
  },
}
