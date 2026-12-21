import { and, type DatabaseClient, eq, inArray } from "../../client"
import { taskRequestModel as request } from "../../schema"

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
}
