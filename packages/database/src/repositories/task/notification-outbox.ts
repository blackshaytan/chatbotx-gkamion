import {
  and,
  type DatabaseClient,
  db,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
} from "../../client"
import {
  taskNotificationOutboxModel as outbox,
  taskRequestModel as request,
  taskModel,
} from "../../schema"

export type OverdueRequestClaim = {
  id: string
  workspaceId: string
  taskId: string
  reviewerUserId: string
  title: string
}

export type PendingOutboxKey = {
  workspaceId: string
  eventKey: string
}

export type OutboxDeliveryRow = typeof outbox.$inferSelect

export const taskNotificationOutboxRepository = {
  async claimOverdueRequests(props: {
    now: Date
    limit: number
    tx?: DatabaseClient
  }): Promise<OverdueRequestClaim[]> {
    const { now, limit, tx } = props
    const run = async (client: DatabaseClient) => {
      const dueIds = client
        .select({ id: request.id })
        .from(request)
        .where(
          and(
            eq(request.phase, "waiting"),
            isNotNull(request.respondBy),
            lte(request.respondBy, now),
            isNull(request.overdueNotifiedAt),
            isNotNull(request.reviewerUserId),
          ),
        )
        .orderBy(request.respondBy)
        .limit(limit)
        .for("update", { skipLocked: true })

      const claimed = await client
        .update(request)
        .set({ overdueNotifiedAt: now })
        .where(
          and(
            inArray(request.id, dueIds),
            eq(request.phase, "waiting"),
            isNotNull(request.respondBy),
            lte(request.respondBy, now),
            isNull(request.overdueNotifiedAt),
          ),
        )
        .returning({
          id: request.id,
          workspaceId: request.workspaceId,
          taskId: request.taskId,
          reviewerUserId: request.reviewerUserId,
        })

      if (claimed.length === 0) {
        return []
      }

      const titles = await client
        .select({
          id: taskModel.id,
          workspaceId: taskModel.workspaceId,
          title: taskModel.title,
        })
        .from(taskModel)
        .where(
          and(
            inArray(
              taskModel.workspaceId,
              claimed.map((row) => row.workspaceId),
            ),
            inArray(
              taskModel.id,
              claimed.map((row) => row.taskId),
            ),
          ),
        )
      const titleById = new Map(
        titles.map((row) => [`${row.workspaceId}:${row.id}`, row.title]),
      )

      await client
        .insert(outbox)
        .values(
          claimed.map((row) => ({
            workspaceId: row.workspaceId,
            taskId: row.taskId,
            eventKey: `request:${row.id}:overdue`,
            recipientUserId: row.reviewerUserId,
            kind: "overdue",
          })),
        )
        .onConflictDoNothing()

      return claimed.map((row) => ({
        ...row,
        title: titleById.get(`${row.workspaceId}:${row.taskId}`) ?? "",
      }))
    }

    if (tx) {
      return await run(tx)
    }
    return await db.transaction(run)
  },

  async listPendingEventKeys(props: {
    limit: number
    tx?: DatabaseClient
  }): Promise<PendingOutboxKey[]> {
    const { limit, tx = db } = props
    const rows = await tx
      .select({
        workspaceId: outbox.workspaceId,
        eventKey: outbox.eventKey,
        createdAt: outbox.createdAt,
      })
      .from(outbox)
      .where(isNull(outbox.deliveredAt))
      .orderBy(outbox.createdAt)
      .limit(limit * 4)

    const seen = new Set<string>()
    const keys: PendingOutboxKey[] = []
    for (const row of rows) {
      const key = `${row.workspaceId}:${row.eventKey}`
      if (seen.has(key)) {
        continue
      }
      seen.add(key)
      keys.push({ workspaceId: row.workspaceId, eventKey: row.eventKey })
      if (keys.length >= limit) {
        break
      }
    }
    return keys
  },

  async lockPendingByEvent(props: {
    workspaceId: string
    eventKey: string
    tx: DatabaseClient
  }): Promise<OutboxDeliveryRow[]> {
    return await props.tx
      .select()
      .from(outbox)
      .where(
        and(
          eq(outbox.workspaceId, props.workspaceId),
          eq(outbox.eventKey, props.eventKey),
          isNull(outbox.deliveredAt),
        ),
      )
      .for("update")
  },

  async markDelivered(props: {
    ids: string[]
    now: Date
    tx: DatabaseClient
  }): Promise<void> {
    if (props.ids.length === 0) {
      return
    }
    await props.tx
      .update(outbox)
      .set({ deliveredAt: props.now })
      .where(inArray(outbox.id, props.ids))
  },

  async findRequest(props: {
    workspaceId: string
    requestId: string
    tx: DatabaseClient
  }) {
    const [row] = await props.tx
      .select()
      .from(request)
      .where(
        and(
          eq(request.workspaceId, props.workspaceId),
          eq(request.id, props.requestId),
        ),
      )
      .limit(1)
      .for("update")
    return row ?? null
  },

  async isExecutionNoticePaused(props: {
    workspaceId: string
    taskId: string
    tx?: DatabaseClient
  }): Promise<boolean> {
    const tx = props.tx ?? db
    const [task] = await tx
      .select({ needsNewDue: taskModel.needsNewDue })
      .from(taskModel)
      .where(
        and(
          eq(taskModel.workspaceId, props.workspaceId),
          eq(taskModel.id, props.taskId),
        ),
      )
      .limit(1)
    if (!task || task.needsNewDue) {
      return true
    }
    const [waiting] = await tx
      .select({ id: request.id })
      .from(request)
      .where(
        and(
          eq(request.workspaceId, props.workspaceId),
          eq(request.taskId, props.taskId),
          eq(request.phase, "waiting"),
        ),
      )
      .limit(1)
    return Boolean(waiting)
  },
}
