// @vitest-environment node

import { and, db, eq, inArray } from "@chatbotx.io/database/client"
import {
  notificationRepository,
  taskNotificationOutboxRepository,
} from "@chatbotx.io/database/repositories"
import {
  internalThreadModel,
  notificationModel,
  taskModel,
  taskNotificationOutboxModel,
  taskRequestModel,
  userModel,
  workspaceMemberModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { createId } from "@chatbotx.io/utils"
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest"
import { notificationService } from "../../src/notification/service"

const ALLOWED_TEST_HOSTNAMES = new Set([
  "localhost",
  "127.0.0.1",
  "postgres",
  "db",
  "test-db",
])

const canRun = (): boolean => {
  if (process.env.RUN_TASK_TRANSITION_DB_TESTS !== "1") {
    return false
  }
  const url = process.env.DATABASE_URL
  if (!url) {
    return false
  }
  try {
    const parsed = new URL(url)
    if (parsed.port === "1") {
      return false
    }
    if (!ALLOWED_TEST_HOSTNAMES.has(parsed.hostname.toLowerCase())) {
      return false
    }
    return parsed.pathname === "/chatbotx_task_test" && !parsed.search
  } catch {
    return false
  }
}

vi.mock("../../src/platform/realtime-broadcast", () => ({
  publishToWorkspaceParty: vi.fn(),
}))
vi.mock("../../src/audit/dispatcher", () => ({
  dispatchAuditRecord: vi.fn().mockResolvedValue(undefined),
}))
vi.mock("@chatbotx.io/redis", () => ({
  invalidateCacheByTags: vi.fn().mockResolvedValue(undefined),
}))

const ownerId = createId()
const reviewerId = createId()
const managerId = createId()
const userIds = [ownerId, reviewerId, managerId]
const workspaceId = createId()
const calendarSnapshot = {
  timezone: "UTC",
  week: [
    null,
    [540, 1080] as [number, number],
    [540, 1080] as [number, number],
    [540, 1080] as [number, number],
    [540, 1080] as [number, number],
    [540, 1080] as [number, number],
    null,
  ],
  warningMinutes: 60,
  responseMinutes: 120,
}
const memberDefaults = {
  role: "agent" as const,
  permissions: {
    superAdmin: false,
    analytics: false,
    flows: false,
    contacts: false,
    onlyAssignedContacts: false,
    emailAndPhone: false,
    broadcast: false,
    ecommerce: false,
  },
  notificationChannels: {
    messenger: false,
    email: false,
    telegram: false,
    browser: false,
  },
  notificationTypes: {
    notifyAdmin: false,
    newMessageToHuman: false,
    newOrder: false,
  },
}

const runGuard = async (_workspaceId: string, fn: () => Promise<void>) => {
  await fn()
}

const scan = (
  now: Date,
  guard: (
    workspaceId: string,
    fn: () => Promise<void>,
  ) => Promise<void> = runGuard,
) =>
  notificationService.processDueTaskNotifications({
    now,
    batchSize: 200,
    maxBatches: 10,
    guard,
  })

const createWaitingFixture = async (input: {
  reviewerUserId: string
  respondBy: Date
  warningAt: Date
  waitingSince: Date
}) => {
  const threadId = createId()
  const taskId = createId()
  const requestId = createId()
  await db.insert(internalThreadModel).values({
    id: threadId,
    workspaceId,
    type: "task",
  })
  await db.insert(taskModel).values({
    id: taskId,
    workspaceId,
    title: `Request task ${taskId}`,
    status: "in_progress",
    priority: "normal",
    createdBySource: "user",
    createdByUserId: managerId,
    threadId,
    assigneeUserId: managerId,
  })
  await db.insert(taskRequestModel).values({
    id: requestId,
    workspaceId,
    taskId,
    kind: "review",
    phase: "waiting",
    requesterUserId: managerId,
    reviewerUserId: input.reviewerUserId,
    revision: 1,
    waitingSince: input.waitingSince,
    elapsedMs: 0,
    warningAt: input.warningAt,
    respondBy: input.respondBy,
    calendarSnapshot,
  })
  return { taskId, requestId }
}

const listTaskNotifications = async (taskId: string) =>
  await db
    .select()
    .from(notificationModel)
    .where(
      and(
        eq(notificationModel.workspaceId, workspaceId),
        eq(notificationModel.entityId, taskId),
      ),
    )

describe.skipIf(!canRun())(
  "task notification delivery (real PostgreSQL)",
  () => {
    beforeAll(async () => {
      await db.insert(userModel).values(
        userIds.map((id, index) => ({
          id,
          email: `task-notify-${index}-${id}@example.test`,
          name: `Task Notify ${index}`,
        })),
      )
      await db.insert(workspaceModel).values({
        id: workspaceId,
        name: `Task Notify WS ${workspaceId}`,
        ownerId,
      })
      await db.insert(workspaceMemberModel).values(
        userIds.map((userId) => ({
          workspaceId,
          userId,
          ...memberDefaults,
          role: userId === ownerId ? ("owner" as const) : ("agent" as const),
        })),
      )
    })

    afterAll(async () => {
      if (!canRun()) {
        return
      }
      await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
      await db.delete(userModel).where(inArray(userModel.id, userIds))
    })

    test("two parallel scans claim each overdue request once", async () => {
      const now = new Date("2026-12-21T13:00:00.000Z")
      const first = await createWaitingFixture({
        reviewerUserId: reviewerId,
        waitingSince: new Date("2026-12-21T11:00:00.000Z"),
        warningAt: new Date("2026-12-21T12:00:00.000Z"),
        respondBy: now,
      })
      const second = await createWaitingFixture({
        reviewerUserId: reviewerId,
        waitingSince: new Date("2026-12-21T11:00:00.000Z"),
        warningAt: new Date("2026-12-21T12:00:00.000Z"),
        respondBy: now,
      })

      const [left, right] = await Promise.all([
        taskNotificationOutboxRepository.claimOverdueRequests({
          now,
          limit: 200,
        }),
        taskNotificationOutboxRepository.claimOverdueRequests({
          now,
          limit: 200,
        }),
      ])
      const claimedIds = [...left, ...right].map((row) => row.id)
      expect(new Set(claimedIds).size).toBe(claimedIds.length)
      expect(claimedIds.sort()).toEqual(
        [first.requestId, second.requestId].sort(),
      )

      await scan(now)
      await scan(now)

      expect(await listTaskNotifications(first.taskId)).toHaveLength(1)
      expect(await listTaskNotifications(second.taskId)).toHaveLength(1)
    })

    test("retries delivery after a failed insert and then sends once", async () => {
      const now = new Date("2026-12-21T13:00:00.000Z")
      const fixture = await createWaitingFixture({
        reviewerUserId: reviewerId,
        waitingSince: new Date("2026-12-21T11:00:00.000Z"),
        warningAt: new Date("2026-12-21T12:00:00.000Z"),
        respondBy: now,
      })
      const insert = vi
        .spyOn(notificationRepository, "insertMany")
        .mockRejectedValueOnce(new Error("insert failed"))

      await scan(now)
      insert.mockRestore()

      const [pending] = await db
        .select()
        .from(taskNotificationOutboxModel)
        .where(eq(taskNotificationOutboxModel.taskId, fixture.taskId))
      expect(pending?.deliveredAt).toBeNull()
      expect(await listTaskNotifications(fixture.taskId)).toHaveLength(0)

      await scan(now)
      expect(await listTaskNotifications(fixture.taskId)).toHaveLength(1)
      await scan(now)
      expect(await listTaskNotifications(fixture.taskId)).toHaveLength(1)
    })

    test("notifies the reviewer current at minute 119", async () => {
      const respondBy = new Date("2026-12-21T13:00:00.000Z")
      const fixture = await createWaitingFixture({
        reviewerUserId: reviewerId,
        waitingSince: new Date("2026-12-21T11:00:00.000Z"),
        warningAt: new Date("2026-12-21T12:00:00.000Z"),
        respondBy,
      })
      await db
        .update(taskRequestModel)
        .set({ reviewerUserId: ownerId })
        .where(eq(taskRequestModel.id, fixture.requestId))

      await scan(respondBy)

      const rows = await listTaskNotifications(fixture.taskId)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        userId: ownerId,
        type: "taskRequestOverdue",
      })
    })

    test("honours a disabled overdue preference without retrying forever", async () => {
      const now = new Date("2026-12-21T13:00:00.000Z")
      await db
        .update(workspaceMemberModel)
        .set({
          notificationTypes: {
            ...memberDefaults.notificationTypes,
            taskRequestOverdue: false,
          },
        })
        .where(
          and(
            eq(workspaceMemberModel.workspaceId, workspaceId),
            eq(workspaceMemberModel.userId, reviewerId),
          ),
        )
      try {
        const fixture = await createWaitingFixture({
          reviewerUserId: reviewerId,
          waitingSince: new Date("2026-12-21T11:00:00.000Z"),
          warningAt: new Date("2026-12-21T12:00:00.000Z"),
          respondBy: now,
        })

        await scan(now)

        expect(await listTaskNotifications(fixture.taskId)).toHaveLength(0)
        const [row] = await db
          .select()
          .from(taskNotificationOutboxModel)
          .where(eq(taskNotificationOutboxModel.taskId, fixture.taskId))
        expect(row?.deliveredAt).toBeInstanceOf(Date)
      } finally {
        await db
          .update(workspaceMemberModel)
          .set({ notificationTypes: memberDefaults.notificationTypes })
          .where(
            and(
              eq(workspaceMemberModel.workspaceId, workspaceId),
              eq(workspaceMemberModel.userId, reviewerId),
            ),
          )
      }
    })

    test("keeps outbox rows pending while the owner is blocked", async () => {
      const now = new Date("2026-12-21T13:00:00.000Z")
      const fixture = await createWaitingFixture({
        reviewerUserId: reviewerId,
        waitingSince: new Date("2026-12-21T11:00:00.000Z"),
        warningAt: new Date("2026-12-21T12:00:00.000Z"),
        respondBy: now,
      })

      await scan(now, async () => undefined)
      expect(await listTaskNotifications(fixture.taskId)).toHaveLength(0)
      const [pending] = await db
        .select()
        .from(taskNotificationOutboxModel)
        .where(eq(taskNotificationOutboxModel.taskId, fixture.taskId))
      expect(pending?.deliveredAt).toBeNull()

      await scan(now)
      expect(await listTaskNotifications(fixture.taskId)).toHaveLength(1)
    })

    test("extinguishes an overdue reminder when the request is resolved during the scan", async () => {
      const now = new Date("2026-12-21T13:00:00.000Z")
      const fixture = await createWaitingFixture({
        reviewerUserId: reviewerId,
        waitingSince: new Date("2026-12-21T11:00:00.000Z"),
        warningAt: new Date("2026-12-21T12:00:00.000Z"),
        respondBy: now,
      })
      await taskNotificationOutboxRepository.claimOverdueRequests({
        now,
        limit: 200,
      })
      await db
        .update(taskRequestModel)
        .set({
          phase: "resolved",
          waitingSince: null,
          warningAt: null,
          respondBy: null,
          resolvedAt: now,
          outcome: "accepted",
        })
        .where(eq(taskRequestModel.id, fixture.requestId))

      await scan(now)

      expect(await listTaskNotifications(fixture.taskId)).toHaveLength(0)
      const [row] = await db
        .select()
        .from(taskNotificationOutboxModel)
        .where(eq(taskNotificationOutboxModel.taskId, fixture.taskId))
      expect(row?.deliveredAt).toBeInstanceOf(Date)
    })

    test("does not enqueue an overdue notice at the 60-minute warning", async () => {
      const now = new Date("2026-12-21T12:00:00.000Z")
      const fixture = await createWaitingFixture({
        reviewerUserId: reviewerId,
        waitingSince: new Date("2026-12-21T11:00:00.000Z"),
        warningAt: now,
        respondBy: new Date("2026-12-21T13:00:00.000Z"),
      })

      await scan(now)

      const [request] = await db
        .select()
        .from(taskRequestModel)
        .where(eq(taskRequestModel.id, fixture.requestId))
      expect(request?.overdueNotifiedAt).toBeNull()
      const outbox = await db
        .select()
        .from(taskNotificationOutboxModel)
        .where(eq(taskNotificationOutboxModel.taskId, fixture.taskId))
      expect(outbox).toHaveLength(0)
      expect(await listTaskNotifications(fixture.taskId)).toHaveLength(0)
    })
  },
)
