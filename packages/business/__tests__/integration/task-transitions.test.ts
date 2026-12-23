// @vitest-environment node

import { and, db, eq, inArray } from "@chatbotx.io/database/client"
import {
  internalThreadRepository,
  taskRepository,
  taskRequestRepository,
} from "@chatbotx.io/database/repositories"
import {
  contactModel,
  conversationModel,
  inboxTeamMemberModel,
  inboxTeamModel,
  internalMessageModel,
  internalThreadModel,
  taskControlGrantModel,
  taskModel,
  taskNotificationOutboxModel,
  taskRequestModel,
  taskTargetModel,
  userModel,
  workspaceMemberModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { createId } from "@chatbotx.io/utils"
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest"
import { publishToWorkspaceParty } from "../../src/platform/realtime-broadcast"
import { taskControlService } from "../../src/task/control-service"
import { taskRequestService } from "../../src/task/request-service"
import { taskService } from "../../src/task/service"

const ALLOWED_TEST_HOSTNAMES = new Set([
  "localhost",
  "127.0.0.1",
  "postgres",
  "db",
  "test-db",
])

const canRunTaskTransitionDbTests = (): boolean => {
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
vi.mock("../../src/notification/service", () => ({
  notificationService: {
    deleteForTask: vi.fn().mockResolvedValue(undefined),
    notifyTask: vi.fn().mockResolvedValue(undefined),
  },
  notifyTaskSafeLazy: vi.fn(),
  formatCommentExcerpt: (text: string) => text,
}))
vi.mock("@chatbotx.io/redis", () => ({
  invalidateCacheByTags: vi.fn().mockResolvedValue(undefined),
}))

const ownerId = createId()
const member1Id = createId()
const member2Id = createId()
const userIds = [ownerId, member1Id, member2Id]
const workspaceId = createId()
const teamId = createId()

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

const principal = (userId: string, support = false) => ({
  workspaceId,
  userId,
  tokenId: null,
  support,
})

const createTaskFixture = async () => {
  const threadId = createId()
  const taskId = createId()

  await db.insert(internalThreadModel).values({
    id: threadId,
    workspaceId,
    type: "task",
  })

  await db.insert(taskModel).values({
    id: taskId,
    workspaceId,
    title: `Task ${taskId}`,
    status: "todo",
    priority: "normal",
    createdBySource: "user",
    createdByUserId: ownerId,
    threadId,
    assigneeTeamId: teamId,
  })

  return { taskId, threadId }
}

describe.skipIf(!canRunTaskTransitionDbTests())(
  "task transitions integration (real PostgreSQL)",
  () => {
    beforeAll(async () => {
      await db.insert(userModel).values([
        {
          id: ownerId,
          email: `task-test-owner-${ownerId}@example.test`,
          name: "Task Test Owner",
        },
        {
          id: member1Id,
          email: `task-test-m1-${member1Id}@example.test`,
          name: "Task Member 1",
        },
        {
          id: member2Id,
          email: `task-test-m2-${member2Id}@example.test`,
          name: "Task Member 2",
        },
      ])

      await db.insert(workspaceModel).values({
        id: workspaceId,
        name: `Task Test WS ${workspaceId}`,
        ownerId,
      })

      await db.insert(inboxTeamModel).values({
        id: teamId,
        workspaceId,
        name: `Task Team ${teamId}`,
      })

      await db.insert(workspaceMemberModel).values(
        [member1Id, member2Id].map((userId) => ({
          workspaceId,
          userId,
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
        })),
      )
      await db.insert(inboxTeamMemberModel).values([
        { inboxTeamId: teamId, userId: member1Id },
        { inboxTeamId: teamId, userId: member2Id },
      ])
    })

    afterAll(async () => {
      if (!canRunTaskTransitionDbTests()) {
        return
      }
      // The workspace FK cascades only to the isolated fixtures above.
      await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
      await db.delete(userModel).where(inArray(userModel.id, userIds))
    })

    test("parallel taskService.complete persists exactly 1 result message and stamps status=done", async () => {
      const { taskId, threadId } = await createTaskFixture()

      await Promise.all([
        taskService.complete({
          workspaceId,
          id: taskId,
          actor: { kind: "user", userId: member1Id, isOwner: false },
          result: "First concurrent completion",
        }),
        taskService.complete({
          workspaceId,
          id: taskId,
          actor: { kind: "user", userId: member2Id, isOwner: false },
          result: "Second concurrent completion",
        }),
      ])

      const [updatedTask] = await db
        .select()
        .from(taskModel)
        .where(eq(taskModel.id, taskId))
      expect(updatedTask?.status).toBe("done")
      expect(updatedTask?.completedAt).toBeInstanceOf(Date)

      const messages = await db
        .select()
        .from(internalMessageModel)
        .where(eq(internalMessageModel.threadId, threadId))

      const resultEvents = messages.filter(
        (m) => m.kind === "system" && m.systemEvent?.type === "result",
      )
      expect(resultEvents).toHaveLength(1)
      expect(
        messages.filter((m) => m.systemEvent?.type === "status"),
      ).toHaveLength(1)
    })

    test("parallel taskService.take assigns task to exactly one member", async () => {
      const { taskId, threadId } = await createTaskFixture()

      const attempts = await Promise.allSettled([
        taskService.take({
          workspaceId,
          id: taskId,
          userId: member1Id,
          actor: { kind: "user", userId: member1Id, isOwner: false },
        }),
        taskService.take({
          workspaceId,
          id: taskId,
          userId: member2Id,
          actor: { kind: "user", userId: member2Id, isOwner: false },
        }),
      ])

      expect(
        attempts.filter((entry) => entry.status === "fulfilled"),
      ).toHaveLength(1)
      expect(
        attempts.find((entry) => entry.status === "rejected"),
      ).toMatchObject({
        reason: { httpStatusCode: 409 },
      })
      const [assignedTask] = await db
        .select()
        .from(taskModel)
        .where(eq(taskModel.id, taskId))

      expect([member1Id, member2Id]).toContain(assignedTask?.assigneeUserId)
      const history = await db
        .select()
        .from(internalMessageModel)
        .where(eq(internalMessageModel.threadId, threadId))
      expect(history).toHaveLength(1)
      expect(history[0].systemEvent).toMatchObject({
        type: "assignee",
        to: `user:${assignedTask?.assigneeUserId}`,
      })
    })

    test("rolls back task update if insertMessages throws inside transaction", async () => {
      const { taskId } = await createTaskFixture()

      const insertSpy = vi
        .spyOn(internalThreadRepository, "insertMessages")
        .mockRejectedValueOnce(new Error("Simulated insertMessages failure"))

      await expect(
        taskService.complete({
          workspaceId,
          id: taskId,
          actor: { kind: "user", userId: member1Id, isOwner: false },
          result: "Rollback test",
        }),
      ).rejects.toThrow("Simulated insertMessages failure")

      insertSpy.mockRestore()

      const [unchangedTask] = await db
        .select()
        .from(taskModel)
        .where(eq(taskModel.id, taskId))

      expect(unchangedTask?.status).toBe("todo")
      expect(unchangedTask?.completedAt).toBeNull()
    })

    test("active task request is unique across waiting and clarification, and allows resubmission after resolved", async () => {
      const { taskId } = await createTaskFixture()
      const req1Id = createId()
      const req2Id = createId()

      // Request 1 active in clarification phase
      await db.insert(taskRequestModel).values({
        id: req1Id,
        workspaceId,
        taskId,
        kind: "review",
        phase: "clarification",
        requesterUserId: member1Id,
        reviewerUserId: ownerId,
        revision: 1,
        waitingSince: null,
        elapsedMs: 0,
        warningAt: null,
        respondBy: null,
        calendarSnapshot,
        resolvedAt: null,
        outcome: null,
      })

      // Second active request for same task is rejected by partial unique index
      const now = new Date()
      await expect(
        db.insert(taskRequestModel).values({
          id: req2Id,
          workspaceId,
          taskId,
          kind: "review",
          phase: "waiting",
          requesterUserId: member1Id,
          reviewerUserId: ownerId,
          revision: 2,
          waitingSince: now,
          elapsedMs: 0,
          warningAt: new Date(now.getTime() + 60_000),
          respondBy: new Date(now.getTime() + 120_000),
          calendarSnapshot,
          resolvedAt: null,
          outcome: null,
        }),
      ).rejects.toThrow()

      // Resolve request 1
      await db
        .update(taskRequestModel)
        .set({
          phase: "resolved",
          resolvedAt: new Date(),
          outcome: "rework",
        })
        .where(eq(taskRequestModel.id, req1Id))

      // Resubmission is now allowed while preserving history
      await db.insert(taskRequestModel).values({
        id: req2Id,
        workspaceId,
        taskId,
        kind: "review",
        phase: "waiting",
        requesterUserId: member1Id,
        reviewerUserId: ownerId,
        revision: 2,
        waitingSince: now,
        elapsedMs: 0,
        warningAt: new Date(now.getTime() + 60_000),
        respondBy: new Date(now.getTime() + 120_000),
        calendarSnapshot,
        resolvedAt: null,
        outcome: null,
      })

      const history = await db
        .select()
        .from(taskRequestModel)
        .where(eq(taskRequestModel.taskId, taskId))

      expect(history).toHaveLength(2)
      expect(history).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: req1Id,
            phase: "resolved",
            outcome: "rework",
          }),
          expect.objectContaining({ id: req2Id, phase: "waiting" }),
        ]),
      )
    })

    test("rejects request with mismatched workspaceId and cascades deletion on workspace delete", async () => {
      const isolatedWorkspaceId = createId()
      const isolatedThreadId = createId()
      const isolatedTaskId = createId()
      const isolatedReqId = createId()

      try {
        await db.insert(workspaceModel).values({
          id: isolatedWorkspaceId,
          name: `Task Isolated WS ${isolatedWorkspaceId}`,
          ownerId,
        })
        await db.insert(internalThreadModel).values({
          id: isolatedThreadId,
          workspaceId: isolatedWorkspaceId,
          type: "task",
        })
        await db.insert(taskModel).values({
          id: isolatedTaskId,
          workspaceId: isolatedWorkspaceId,
          title: `Isolated Task ${isolatedTaskId}`,
          status: "todo",
          priority: "normal",
          createdBySource: "user",
          createdByUserId: ownerId,
          threadId: isolatedThreadId,
        })

        const now = new Date()
        // Foreign workspaceId rejected by composite foreign key
        await expect(
          db.insert(taskRequestModel).values({
            id: createId(),
            workspaceId,
            taskId: isolatedTaskId,
            kind: "review",
            phase: "waiting",
            requesterUserId: member1Id,
            reviewerUserId: ownerId,
            revision: 1,
            waitingSince: now,
            elapsedMs: 0,
            warningAt: new Date(now.getTime() + 60_000),
            respondBy: new Date(now.getTime() + 120_000),
            calendarSnapshot,
            resolvedAt: null,
            outcome: null,
          }),
        ).rejects.toThrow()

        // Valid insert with matching workspaceId succeeds
        await db.insert(taskRequestModel).values({
          id: isolatedReqId,
          workspaceId: isolatedWorkspaceId,
          taskId: isolatedTaskId,
          kind: "review",
          phase: "waiting",
          requesterUserId: member1Id,
          reviewerUserId: ownerId,
          revision: 1,
          waitingSince: now,
          elapsedMs: 0,
          warningAt: new Date(now.getTime() + 60_000),
          respondBy: new Date(now.getTime() + 120_000),
          calendarSnapshot,
          resolvedAt: null,
          outcome: null,
        })

        // Cascade delete isolated workspace
        await db
          .delete(workspaceModel)
          .where(eq(workspaceModel.id, isolatedWorkspaceId))

        const remainingTasks = await db
          .select()
          .from(taskModel)
          .where(eq(taskModel.id, isolatedTaskId))
        expect(remainingTasks).toHaveLength(0)

        const remainingRequests = await db
          .select()
          .from(taskRequestModel)
          .where(eq(taskRequestModel.id, isolatedReqId))
        expect(remainingRequests).toHaveLength(0)
      } finally {
        await db
          .delete(workspaceModel)
          .where(eq(workspaceModel.id, isolatedWorkspaceId))
      }
    })

    test("failed notification enqueue rolls back the task, request and feed without broadcasting", async () => {
      const { taskId, threadId } = await createTaskFixture()
      await db
        .update(taskModel)
        .set({ assigneeUserId: member1Id, assigneeTeamId: null })
        .where(eq(taskModel.id, taskId))
      vi.mocked(publishToWorkspaceParty).mockClear()
      const enqueue = vi
        .spyOn(taskRequestRepository, "enqueue")
        .mockRejectedValueOnce(new Error("Outbox unavailable"))
      try {
        await expect(
          taskRequestService.submit({
            principal: principal(member1Id),
            id: taskId,
            kind: "decision",
            text: "Approve price?",
            reviewerUserId: ownerId,
          }),
        ).rejects.toThrow("Outbox unavailable")
      } finally {
        enqueue.mockRestore()
      }
      expect(
        await db
          .select()
          .from(taskRequestModel)
          .where(eq(taskRequestModel.taskId, taskId)),
      ).toHaveLength(0)
      expect(
        await db
          .select()
          .from(internalMessageModel)
          .where(eq(internalMessageModel.threadId, threadId)),
      ).toHaveLength(0)
      const [task] = await db
        .select()
        .from(taskModel)
        .where(eq(taskModel.id, taskId))
      expect(task.status).toBe("todo")
      expect(publishToWorkspaceParty).not.toHaveBeenCalled()
    })

    test("a simultaneous direct completion and review submission cannot both succeed", async () => {
      const { taskId } = await createTaskFixture()
      await db
        .update(taskModel)
        .set({ assigneeUserId: member1Id, assigneeTeamId: null })
        .where(eq(taskModel.id, taskId))
      const attempts = await Promise.allSettled([
        taskService.complete({
          workspaceId,
          id: taskId,
          actor: { kind: "user", userId: member1Id, isOwner: false },
          result: "Delivered",
        }),
        taskRequestService.submit({
          principal: principal(member1Id),
          id: taskId,
          kind: "review",
          text: "Delivered",
          reviewerUserId: ownerId,
        }),
      ])
      expect(attempts.filter((r) => r.status === "fulfilled")).toHaveLength(1)
      expect(attempts.find((r) => r.status === "rejected")).toMatchObject({
        reason: { httpStatusCode: 409 },
      })
      const [task] = await db
        .select()
        .from(taskModel)
        .where(eq(taskModel.id, taskId))
      const requests = await db
        .select()
        .from(taskRequestModel)
        .where(eq(taskRequestModel.taskId, taskId))
      expect(requests).toHaveLength(task.status === "done" ? 0 : 1)
    })

    test("mandatory review blocks both direct close paths before submission, including automation", async () => {
      const { taskId } = await createTaskFixture()
      await db
        .update(taskModel)
        .set({ requiresReview: true })
        .where(eq(taskModel.id, taskId))
      for (const status of ["done", "canceled"] as const) {
        await expect(
          taskService.update({
            workspaceId,
            id: taskId,
            actor: { kind: "flow", label: "Automation" },
            patch: { status },
          }),
        ).rejects.toMatchObject({ httpStatusCode: 409 })
      }
    })

    test("review concurrent acceptance results in one success, one conflict, status done, two requestId events and two outbox records", async () => {
      vi.mocked(publishToWorkspaceParty).mockClear()
      const { taskId, threadId } = await createTaskFixture()
      await db
        .update(taskModel)
        .set({ assigneeUserId: member1Id, assigneeTeamId: null })
        .where(eq(taskModel.id, taskId))

      const { request } = await taskRequestService.submit({
        principal: principal(member1Id),
        id: taskId,
        kind: "review",
        text: "Result submitted for review",
        reviewerUserId: ownerId,
      })

      const current = {
        id: taskId,
        requestId: request.id,
        revision: request.revision,
      }

      const attempts = await Promise.allSettled([
        taskRequestService.reply({
          ...current,
          principal: principal(ownerId),
          reply: "accepted",
          text: "Accepted by reviewer 1",
        }),
        taskRequestService.reply({
          ...current,
          principal: principal(ownerId),
          reply: "accepted",
          text: "Accepted by reviewer 2",
        }),
      ])

      expect(attempts.filter((r) => r.status === "fulfilled")).toHaveLength(1)
      expect(attempts.filter((r) => r.status === "rejected")).toHaveLength(1)
      expect(attempts.find((r) => r.status === "rejected")).toMatchObject({
        reason: { httpStatusCode: 409 },
      })

      const [updatedTask] = await db
        .select()
        .from(taskModel)
        .where(eq(taskModel.id, taskId))
      expect(updatedTask?.status).toBe("done")
      expect(updatedTask?.completedAt).toBeInstanceOf(Date)

      const messages = await db
        .select()
        .from(internalMessageModel)
        .where(eq(internalMessageModel.threadId, threadId))
      const requestEvents = messages.filter(
        (m) =>
          m.systemEvent?.type === "request" &&
          m.systemEvent.requestId === request.id,
      )
      expect(requestEvents).toHaveLength(2)

      const outbox = await db
        .select()
        .from(taskNotificationOutboxModel)
        .where(eq(taskNotificationOutboxModel.taskId, taskId))
      expect(outbox).toHaveLength(2)
      expect(publishToWorkspaceParty).toHaveBeenCalledTimes(4)
    })

    test("decision lifecycle through clarify, supplement, approved reaches in_progress and rejects stale revision", async () => {
      const { taskId } = await createTaskFixture()
      await db
        .update(taskModel)
        .set({ assigneeUserId: member1Id, assigneeTeamId: null })
        .where(eq(taskModel.id, taskId))

      const { request: initialReq, task: submittedTask } =
        await taskRequestService.submit({
          principal: principal(member1Id),
          id: taskId,
          kind: "decision",
          text: "Need budget decision",
          reviewerUserId: ownerId,
        })

      expect(submittedTask.status).toBe("todo")
      const { request: clarifiedReq } = await taskRequestService.reply({
        id: taskId,
        requestId: initialReq.id,
        revision: initialReq.revision,
        principal: principal(ownerId),
        reply: "clarify",
        text: "Please provide quotes",
      })
      expect(clarifiedReq.phase).toBe("clarification")

      // Stale revision rejected
      await expect(
        taskRequestService.supplement({
          id: taskId,
          requestId: initialReq.id,
          revision: initialReq.revision,
          principal: principal(member1Id),
          text: "Stale revision supplement",
        }),
      ).rejects.toMatchObject({ httpStatusCode: 409 })

      const { request: supplementedReq } = await taskRequestService.supplement({
        id: taskId,
        requestId: clarifiedReq.id,
        revision: clarifiedReq.revision,
        principal: principal(member1Id),
        text: "Quotes attached and details provided",
      })
      expect(supplementedReq.phase).toBe("waiting")

      const { task: approvedTask, request: approvedReq } =
        await taskRequestService.reply({
          id: taskId,
          requestId: supplementedReq.id,
          revision: supplementedReq.revision,
          principal: principal(ownerId),
          reply: "approved",
          text: "Decision approved",
        })

      expect(approvedReq.phase).toBe("resolved")
      expect(approvedReq.outcome).toBe("approved")
      expect(approvedTask.status).toBe("in_progress")

      const [dbTask] = await db
        .select()
        .from(taskModel)
        .where(eq(taskModel.id, taskId))
      expect(dbTask?.status).toBe("in_progress")
    })

    test("enforces restrictions on self-approval, missing permissions, support session, wrong assignee and direct completion", async () => {
      const { taskId } = await createTaskFixture()
      await db
        .update(taskModel)
        .set({ assigneeUserId: member1Id, assigneeTeamId: null })
        .where(eq(taskModel.id, taskId))

      // 1. Wrong assignee cannot submit
      await expect(
        taskRequestService.submit({
          principal: principal(member2Id),
          id: taskId,
          kind: "review",
          text: "Wrong assignee submission",
          reviewerUserId: ownerId,
        }),
      ).rejects.toThrow()

      // 2. Self-approval forbidden (cannot designate self as reviewer)
      await expect(
        taskRequestService.submit({
          principal: principal(member1Id),
          id: taskId,
          kind: "review",
          text: "Self review",
          reviewerUserId: member1Id,
        }),
      ).rejects.toThrow()

      // Valid submit to proceed with reply checks
      const { request } = await taskRequestService.submit({
        principal: principal(member1Id),
        id: taskId,
        kind: "review",
        text: "Valid review submit",
        reviewerUserId: ownerId,
      })

      // 3. Member without control permissions cannot reply
      await expect(
        taskRequestService.reply({
          id: taskId,
          requestId: request.id,
          revision: request.revision,
          principal: principal(member2Id),
          reply: "accepted",
        }),
      ).rejects.toThrow()

      // 4. Support session cannot reply
      await expect(
        taskRequestService.reply({
          id: taskId,
          requestId: request.id,
          revision: request.revision,
          principal: principal(ownerId, true),
          reply: "accepted",
        }),
      ).rejects.toThrow()

      // 5. Direct completion via taskService.complete is blocked when active request exists
      await expect(
        taskService.complete({
          workspaceId,
          id: taskId,
          actor: { kind: "user", userId: member1Id, isOwner: false },
          result: "Bypassing active request",
        }),
      ).rejects.toMatchObject({ httpStatusCode: 409 })
    })

    test("claim with explicit grant on member2Id preserves respondBy and assignee, while rework requires a future dueAt", async () => {
      const [member2Row] = await db
        .select({ id: workspaceMemberModel.id })
        .from(workspaceMemberModel)
        .where(
          and(
            eq(workspaceMemberModel.workspaceId, workspaceId),
            eq(workspaceMemberModel.userId, member2Id),
          ),
        )

      await db.insert(taskControlGrantModel).values({
        id: createId(),
        workspaceId,
        memberId: member2Row.id,
        userId: member2Id,
        grantedByUserId: ownerId,
      })

      try {
        const { taskId } = await createTaskFixture()
        const originalDue = new Date(Date.now() + 24 * 60 * 60_000)
        await db
          .update(taskModel)
          .set({
            assigneeUserId: member1Id,
            assigneeTeamId: null,
            dueAt: originalDue,
          })
          .where(eq(taskModel.id, taskId))

        const { request: initialReq } = await taskRequestService.submit({
          principal: principal(member1Id),
          id: taskId,
          kind: "review",
          text: "Review for claim test",
          reviewerUserId: ownerId,
        })

        const initialRespondBy = initialReq.respondBy

        const { request: claimedReq, task: claimedTask } =
          await taskRequestService.claim({
            principal: principal(member2Id),
            id: taskId,
            requestId: initialReq.id,
            revision: initialReq.revision,
          })

        expect(claimedReq.reviewerUserId).toBe(member2Id)
        expect(claimedReq.respondBy).toEqual(initialRespondBy)
        expect(claimedTask.assigneeUserId).toBe(member1Id)

        // Rework requires future due date; past date rejected
        const pastDue = new Date(Date.now() - 24 * 60 * 60_000)
        await expect(
          taskRequestService.reply({
            id: taskId,
            requestId: claimedReq.id,
            revision: claimedReq.revision,
            principal: principal(member2Id),
            reply: "rework",
            text: "Rework needed",
            dueAt: pastDue,
          }),
        ).rejects.toThrow()

        const futureDue = new Date(Date.now() + 7 * 24 * 60 * 60_000)
        const { request: reworkReq, task: reworkTask } =
          await taskRequestService.reply({
            id: taskId,
            requestId: claimedReq.id,
            revision: claimedReq.revision,
            principal: principal(member2Id),
            reply: "rework",
            text: "Rework with future due",
            dueAt: futureDue,
          })

        expect(reworkReq.phase).toBe("resolved")
        expect(reworkReq.outcome).toBe("rework")
        expect(reworkTask.status).toBe("in_progress")
        expect(reworkTask.dueAt).toEqual(futureDue)
        expect(reworkTask.rescheduleCount).toBe(1)
        expect(reworkTask.initialDueAt).toEqual(originalDue)

        const { request: second } = await taskRequestService.submit({
          principal: principal(member1Id),
          id: taskId,
          kind: "review",
          text: "Updated result",
          reviewerUserId: ownerId,
        })
        const version = {
          id: taskId,
          requestId: second.id,
          revision: second.revision,
        }
        const race = await Promise.allSettled([
          taskRequestService.claim({
            ...version,
            principal: principal(member2Id),
          }),
          taskRequestService.reply({
            ...version,
            principal: principal(ownerId),
            reply: "accepted",
          }),
        ])
        expect(race.filter((r) => r.status === "fulfilled")).toHaveLength(1)
        expect(race.find((r) => r.status === "rejected")).toMatchObject({
          reason: { httpStatusCode: 409 },
        })
        const [winner] = await db
          .select()
          .from(taskRequestModel)
          .where(eq(taskRequestModel.id, second.id))
        expect(winner.revision).toBe(second.revision + 1)
        expect(winner.reviewerUserId).toBe(
          winner.phase === "resolved" ? ownerId : member2Id,
        )
      } finally {
        await db
          .delete(taskControlGrantModel)
          .where(
            and(
              eq(taskControlGrantModel.workspaceId, workspaceId),
              eq(taskControlGrantModel.userId, member2Id),
            ),
          )
      }
    })

    test("only the owner can grant control and revocation serializes with a concurrent reply", async () => {
      const grant = {
        principal: principal(ownerId),
        userId: member2Id,
        enabled: true,
      }
      for (const actor of [principal(member1Id), principal(ownerId, true)]) {
        await expect(
          taskControlService.setGrant({ ...grant, principal: actor }),
        ).rejects.toMatchObject({ httpStatusCode: 403 })
      }
      await taskControlService.setGrant(grant)
      const { taskId } = await createTaskFixture()
      await db
        .update(taskModel)
        .set({ assigneeUserId: member1Id, assigneeTeamId: null })
        .where(eq(taskModel.id, taskId))
      const { request } = await taskRequestService.submit({
        principal: principal(member1Id),
        id: taskId,
        kind: "review",
        text: "Completed",
        reviewerUserId: member2Id,
      })
      const [revocation, reply] = await Promise.allSettled([
        taskControlService.setGrant({ ...grant, enabled: false }),
        taskRequestService.reply({
          principal: principal(member2Id),
          id: taskId,
          requestId: request.id,
          revision: request.revision,
          reply: "accepted",
        }),
      ])
      expect(revocation.status).toBe("fulfilled")
      const [after] = await db
        .select()
        .from(taskRequestModel)
        .where(eq(taskRequestModel.id, request.id))
      expect(after.revision).toBe(request.revision + 1)
      if (reply.status === "fulfilled") {
        expect(after.outcome).toBe("accepted")
      } else {
        expect([403, 409]).toContain(reply.reason.httpStatusCode)
        expect(after.reviewerUserId).toBe(ownerId)
        expect(after.respondBy).toEqual(request.respondBy)
      }
    })

    test("owner grants and revokes task control for member2Id, reassigning clarification request to owner with preserved elapsedMs and bumped revision", async () => {
      await taskControlService.setGrant({
        principal: principal(ownerId),
        userId: member2Id,
        enabled: true,
      })

      const { taskId } = await createTaskFixture()
      await db
        .update(taskModel)
        .set({ assigneeUserId: member1Id, assigneeTeamId: null })
        .where(eq(taskModel.id, taskId))

      const { request: req1 } = await taskRequestService.submit({
        principal: principal(member1Id),
        id: taskId,
        kind: "decision",
        text: "Clarification request across grant revoke",
        reviewerUserId: member2Id,
      })

      const { request: clarified } = await taskRequestService.reply({
        id: taskId,
        requestId: req1.id,
        revision: req1.revision,
        principal: principal(member2Id),
        reply: "clarify",
        text: "Please clarify details",
      })
      expect(clarified.phase).toBe("clarification")

      await taskControlService.setGrant({
        principal: principal(ownerId),
        userId: member2Id,
        enabled: false,
      })

      const [reassigned] = await db
        .select()
        .from(taskRequestModel)
        .where(eq(taskRequestModel.id, req1.id))
      expect(reassigned.reviewerUserId).toBe(ownerId)
      expect(reassigned.elapsedMs).toBe(clarified.elapsedMs)
      expect(reassigned.revision).toBe(clarified.revision + 1)
      expect(reassigned.phase).toBe("clarification")
      for (const status of ["done", "canceled"] as const) {
        await expect(
          taskService.update({
            workspaceId,
            id: taskId,
            actor: { kind: "api", label: "automation" },
            patch: { status },
          }),
        ).rejects.toMatchObject({ httpStatusCode: 409 })
      }

      await expect(
        taskRequestService.claim({
          id: taskId,
          requestId: reassigned.id,
          revision: reassigned.revision,
          principal: principal(member2Id),
        }),
      ).rejects.toThrow()
    })

    test("owner interventions assign, control, priority, reschedule and explain do not open request; assignee cannot toggle control or complete; owner can disable control", async () => {
      const { taskId } = await createTaskFixture()
      await db
        .update(taskModel)
        .set({ assigneeUserId: member1Id, assigneeTeamId: null })
        .where(eq(taskModel.id, taskId))

      const assigned = await taskControlService.intervene({
        principal: principal(ownerId),
        id: taskId,
        action: "assign",
        assigneeUserId: member2Id,
      })
      expect(assigned.assigneeUserId).toBe(member2Id)

      const controlled = await taskControlService.intervene({
        principal: principal(ownerId),
        id: taskId,
        action: "control",
        enabled: true,
      })
      expect(controlled.requiresReview).toBe(true)

      const prioritized = await taskControlService.intervene({
        principal: principal(ownerId),
        id: taskId,
        action: "priority",
        priority: "urgent",
      })
      expect(prioritized.priority).toBe("urgent")

      const newDue = new Date(Date.now() + 48 * 60 * 60_000)
      const rescheduled = await taskControlService.intervene({
        principal: principal(ownerId),
        id: taskId,
        action: "reschedule",
        dueAt: newDue,
        reason: "Priority alignment",
      })
      expect(rescheduled.dueAt).toEqual(newDue)

      const explained = await taskControlService.intervene({
        principal: principal(ownerId),
        id: taskId,
        action: "explain",
        text: "Supervisor note without approval flow",
      })
      expect(explained.id).toBe(taskId)

      const requests = await db
        .select()
        .from(taskRequestModel)
        .where(eq(taskRequestModel.taskId, taskId))
      expect(requests).toHaveLength(0)

      await expect(
        taskControlService.intervene({
          principal: principal(member2Id),
          id: taskId,
          action: "control",
          enabled: false,
        }),
      ).rejects.toThrow()

      await expect(
        taskService.complete({
          workspaceId,
          id: taskId,
          actor: { kind: "user", userId: member2Id, isOwner: false },
          result: "Assignee cannot complete controlled task",
        }),
      ).rejects.toThrow()

      const uncontrolled = await taskControlService.intervene({
        principal: principal(ownerId),
        id: taskId,
        action: "control",
        enabled: false,
      })
      expect(uncontrolled.requiresReview).toBe(false)
    })

    test("owner submitting a review needs another supervisor after reviewer revocation", async () => {
      const { taskId, threadId } = await createTaskFixture()
      await db
        .update(taskModel)
        .set({ assigneeUserId: ownerId, assigneeTeamId: null })
        .where(eq(taskModel.id, taskId))
      const grant = { principal: principal(ownerId), userId: member2Id }
      await taskControlService.setGrant({ ...grant, enabled: true })
      const { request } = await taskRequestService.submit({
        principal: principal(ownerId),
        id: taskId,
        reviewerUserId: member2Id,
        kind: "review",
        text: "Owner's work",
      })
      await taskControlService.setGrant({ ...grant, enabled: false })
      const events = await db
        .select()
        .from(internalMessageModel)
        .where(eq(internalMessageModel.threadId, threadId))
      expect(events.map((row) => row.systemEvent)).toContainEqual(
        expect.objectContaining({
          requestId: request.id,
          requestAction: "needsReviewer",
        }),
      )
      await expect(
        taskRequestService.reply({
          principal: principal(ownerId),
          id: taskId,
          requestId: request.id,
          revision: request.revision + 1,
          reply: "accepted",
        }),
      ).rejects.toMatchObject({ httpStatusCode: 403 })
    })

    test("member exit transfers assignments and active reviews without resetting their clocks", async () => {
      const assigned = await createTaskFixture()
      const review = await createTaskFixture()
      await db
        .update(taskModel)
        .set({
          assigneeUserId: member2Id,
          assigneeTeamId: null,
          executionOverdueMs: 420_000,
          requiresReview: true,
        })
        .where(eq(taskModel.id, assigned.taskId))
      await db
        .update(taskModel)
        .set({ assigneeUserId: member1Id, assigneeTeamId: null })
        .where(eq(taskModel.id, review.taskId))
      await taskControlService.setGrant({
        principal: principal(ownerId),
        userId: member2Id,
        enabled: true,
      })
      try {
        const { request } = await taskRequestService.submit({
          principal: principal(member1Id),
          id: review.taskId,
          reviewerUserId: member2Id,
          kind: "review",
          text: "Review before departure",
        })
        const rollback = new Error("Rollback isolated removal")
        await expect(
          db.transaction(async (tx) => {
            await taskService.reassignFromMember({
              tx,
              workspaceId,
              userId: member2Id,
            })
            await tx
              .delete(workspaceMemberModel)
              .where(
                and(
                  eq(workspaceMemberModel.workspaceId, workspaceId),
                  eq(workspaceMemberModel.userId, member2Id),
                ),
              )
            const [updated] = await tx
              .select()
              .from(taskModel)
              .where(eq(taskModel.id, assigned.taskId))
            expect(updated).toMatchObject({
              assigneeUserId: ownerId,
              requiresReview: true,
              executionOverdueMs: 420_000,
            })
            const deliveries = await tx
              .select()
              .from(taskNotificationOutboxModel)
              .where(eq(taskNotificationOutboxModel.taskId, assigned.taskId))
            expect(deliveries).toMatchObject([
              { recipientUserId: ownerId, kind: "assign" },
            ])
            const [after] = await tx
              .select()
              .from(taskRequestModel)
              .where(eq(taskRequestModel.id, request.id))
            expect(after).toMatchObject({
              reviewerUserId: ownerId,
              requesterUserId: member1Id,
              respondBy: request.respondBy,
              revision: request.revision + 1,
            })
            throw rollback
          }),
        ).rejects.toBe(rollback)
      } finally {
        await taskControlService.setGrant({
          principal: principal(ownerId),
          userId: member2Id,
          enabled: false,
        })
      }
    })

    test("expired promises during waiting trigger no overdue notification and need a new deadline on return", async () => {
      const { taskId } = await createTaskFixture()
      const before = new Date(Date.now() - 3_600_000)
      const dueAt = new Date(Date.now() - 1_800_000)
      await db
        .update(taskModel)
        .set({ assigneeUserId: member1Id, assigneeTeamId: null })
        .where(eq(taskModel.id, taskId))
      const { request } = await taskRequestService.submit({
        principal: principal(member1Id),
        id: taskId,
        reviewerUserId: ownerId,
        kind: "decision",
        text: "Need a decision",
      })
      await db
        .update(taskRequestModel)
        .set({ waitingSince: before })
        .where(eq(taskRequestModel.id, request.id))
      await db
        .update(taskModel)
        .set({ dueAt, executionAccountedAt: before })
        .where(eq(taskModel.id, taskId))
      const check = async () => {
        const rows = await taskRepository.claimOverdue({
          limit: 100,
          now: new Date(),
        })
        expect(rows.map((r) => r.id)).not.toContain(taskId)
      }
      await check()
      await taskRequestService.reply({
        id: taskId,
        principal: principal(ownerId),
        requestId: request.id,
        revision: request.revision,
        reply: "approved",
      })
      const [after] = await db
        .select()
        .from(taskModel)
        .where(eq(taskModel.id, taskId))
      expect(after).toMatchObject({
        needsNewDue: true,
        executionOverdueMs: 0,
        dueAt,
      })
      await check()
      await taskControlService.intervene({
        principal: principal(ownerId),
        id: taskId,
        action: "reschedule",
        reason: "New promise",
        dueAt: new Date(Date.now() + 86_400_000),
      })
      const [extended] = await db
        .select()
        .from(taskModel)
        .where(eq(taskModel.id, taskId))
      expect(extended.needsNewDue).toBe(false)
    })

    test("reopen from done requires reason and future dueAt, and clears completedAt", async () => {
      const { taskId } = await createTaskFixture()
      await db
        .update(taskModel)
        .set({ assigneeUserId: member1Id, assigneeTeamId: null })
        .where(eq(taskModel.id, taskId))

      await taskService.complete({
        workspaceId,
        id: taskId,
        actor: { kind: "user", userId: member1Id, isOwner: false },
        result: "Initial completion",
      })

      const [completedTask] = await db
        .select()
        .from(taskModel)
        .where(eq(taskModel.id, taskId))
      expect(completedTask?.status).toBe("done")
      expect(completedTask?.completedAt).toBeInstanceOf(Date)

      const futureDue = new Date(Date.now() + 24 * 60 * 60_000)
      const pastDue = new Date(Date.now() - 24 * 60 * 60_000)

      await expect(
        taskControlService.intervene({
          principal: principal(ownerId),
          id: taskId,
          action: "reopen",
          dueAt: futureDue,
          text: "",
        }),
      ).rejects.toThrow()

      await expect(
        taskControlService.intervene({
          principal: principal(ownerId),
          id: taskId,
          action: "reopen",
          dueAt: pastDue,
          text: "Reopen reason",
        }),
      ).rejects.toThrow()

      const reopened = await taskControlService.intervene({
        principal: principal(ownerId),
        id: taskId,
        action: "reopen",
        dueAt: futureDue,
        text: "Requires audit and rework",
      })

      expect(reopened.status).toBe("in_progress")
      expect(reopened.completedAt).toBeNull()
      expect(reopened.dueAt).toEqual(futureDue)

      const [dbReopened] = await db
        .select()
        .from(taskModel)
        .where(eq(taskModel.id, taskId))
      expect(dbReopened?.status).toBe("in_progress")
      expect(dbReopened?.completedAt).toBeNull()
      expect(dbReopened?.dueAt).toEqual(futureDue)
    })

    test("voluntary review returns, resubmits and accepts without a linked conversation", async () => {
      const { taskId } = await createTaskFixture()
      await db
        .update(taskModel)
        .set({ assigneeUserId: member1Id, assigneeTeamId: null })
        .where(eq(taskModel.id, taskId))

      const { request: first } = await taskRequestService.submit({
        principal: principal(member1Id),
        id: taskId,
        kind: "review",
        text: "Please review the quote",
        reviewerUserId: ownerId,
      })
      const futureDue = new Date(Date.now() + 7 * 24 * 60 * 60_000)
      const { request: reworked, task: reworkTask } =
        await taskRequestService.reply({
          id: taskId,
          requestId: first.id,
          revision: first.revision,
          principal: principal(ownerId),
          reply: "rework",
          text: "Add the delivery date",
          dueAt: futureDue,
        })
      expect(reworked.outcome).toBe("rework")
      expect(reworkTask.status).toBe("in_progress")

      const { request: second } = await taskRequestService.submit({
        principal: principal(member1Id),
        id: taskId,
        kind: "review",
        text: "Delivery date added",
        reviewerUserId: ownerId,
      })
      expect(second.id).not.toBe(first.id)

      const { request: accepted, task: doneTask } =
        await taskRequestService.reply({
          id: taskId,
          requestId: second.id,
          revision: second.revision,
          principal: principal(ownerId),
          reply: "accepted",
          text: "Accepted",
        })
      expect(accepted.outcome).toBe("accepted")
      expect(doneTask.status).toBe("done")
    })

    test("controlled decision clarifies, declines and then accepts a later review", async () => {
      const { taskId } = await createTaskFixture()
      const contactId = createId()
      const conversationId = createId()
      await db.insert(contactModel).values({
        id: contactId,
        workspaceId,
        firstName: "Hidden",
      })
      await db.insert(conversationModel).values({
        id: conversationId,
        workspaceId,
        contactId,
        assignedUserId: ownerId,
      })
      await db.insert(taskTargetModel).values({
        taskId,
        conversationId,
      })
      await db
        .update(taskModel)
        .set({
          assigneeUserId: member1Id,
          assigneeTeamId: null,
          requiresReview: true,
        })
        .where(eq(taskModel.id, taskId))

      const hiddenView = await taskService.get({
        workspaceId,
        id: taskId,
        accessScope: { restrictToAssignedUserId: member1Id },
      })
      expect(hiddenView.targets).toEqual([
        {
          type: "conversation",
          id: null,
          hidden: true,
          label: null,
        },
      ])

      await expect(
        taskService.complete({
          workspaceId,
          id: taskId,
          actor: { kind: "user", userId: member1Id, isOwner: false },
          result: "Cannot close a controlled task",
        }),
      ).rejects.toMatchObject({ httpStatusCode: 409 })

      const { request: decision } = await taskRequestService.submit({
        principal: principal(member1Id),
        id: taskId,
        kind: "decision",
        text: "Can we offer a discount?",
        reviewerUserId: ownerId,
      })
      const { request: clarified } = await taskRequestService.reply({
        id: taskId,
        requestId: decision.id,
        revision: decision.revision,
        principal: principal(ownerId),
        reply: "clarify",
        text: "Which customer and amount?",
      })
      expect(clarified.phase).toBe("clarification")

      const { request: supplemented } = await taskRequestService.supplement({
        id: taskId,
        requestId: clarified.id,
        revision: clarified.revision,
        principal: principal(member1Id),
        text: "Customer A, 5 percent",
      })
      const { request: declined, task: afterDecision } =
        await taskRequestService.reply({
          id: taskId,
          requestId: supplemented.id,
          revision: supplemented.revision,
          principal: principal(ownerId),
          reply: "declined",
          text: "Keep the listed price",
        })
      expect(declined.outcome).toBe("declined")
      expect(afterDecision.status).toBe("in_progress")
      expect(afterDecision.requiresReview).toBe(true)

      const { request: review } = await taskRequestService.submit({
        principal: principal(member1Id),
        id: taskId,
        kind: "review",
        text: "Quoted the listed price",
        reviewerUserId: ownerId,
      })
      const { task: acceptedTask } = await taskRequestService.reply({
        id: taskId,
        requestId: review.id,
        revision: review.revision,
        principal: principal(ownerId),
        reply: "accepted",
        text: "Accepted",
      })
      expect(acceptedTask.status).toBe("done")
    })
  },
)
