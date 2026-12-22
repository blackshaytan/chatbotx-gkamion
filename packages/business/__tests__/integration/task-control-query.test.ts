// @vitest-environment node

import { db, eq } from "@chatbotx.io/database/client"
import {
  contactModel,
  conversationModel,
  inboxTeamMemberModel,
  inboxTeamModel,
  internalMessageModel,
  internalThreadModel,
  taskControlGrantModel,
  taskModel,
  taskRequestModel,
  taskTargetModel,
  userModel,
  workspaceMemberModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { createId } from "@chatbotx.io/utils"
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest"
import { taskControlQuery } from "../../src/task/control-query"
import { taskService } from "../../src/task/service"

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
const supervisorId = createId()
const memberIds = Array.from({ length: 5 }, () => createId())
const userIds = [ownerId, supervisorId, ...memberIds]
const workspaceId = createId()
const teamId = createId()
const asOf = new Date("2026-12-22T10:00:00Z")

const permissions = {
  superAdmin: false,
  analytics: false,
  flows: false,
  contacts: true,
  onlyAssignedContacts: true,
  emailAndPhone: false,
  broadcast: false,
  ecommerce: false,
}

const principal = (userId: string) => ({
  workspaceId,
  userId,
  tokenId: null,
  support: false,
})

const calendarSnapshot = {
  timezone: "Europe/Moscow",
  week: [
    null,
    [540, 1080],
    [540, 1080],
    [540, 1080],
    [540, 1080],
    [540, 1080],
    null,
  ],
  warningMinutes: 60,
  responseMinutes: 120,
}

const insertTask = async (values: {
  assigneeUserId?: string | null
  assigneeTeamId?: string | null
  dueAt?: Date | null
  status?: "todo" | "in_progress" | "done"
  completedAt?: Date | null
  requiresReview?: boolean
}) => {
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
    status: values.status ?? "todo",
    priority: "normal",
    createdBySource: "user",
    createdByUserId: ownerId,
    threadId,
    assigneeUserId: values.assigneeUserId ?? null,
    assigneeTeamId: values.assigneeTeamId ?? null,
    dueAt: values.dueAt ?? null,
    completedAt: values.completedAt ?? null,
    requiresReview: values.requiresReview ?? false,
    executionHistoryIncomplete: false,
  })
  return { taskId, threadId }
}

describe.skipIf(!canRun())("task control queries on PostgreSQL", () => {
  beforeAll(async () => {
    await db.insert(userModel).values(
      userIds.map((id, index) => ({
        id,
        email: `control-${id}@example.test`,
        name: `Control ${index}`,
      })),
    )
    await db.insert(workspaceModel).values({
      id: workspaceId,
      name: `Control WS ${workspaceId}`,
      ownerId,
      timezone: "Europe/Moscow",
    })
    await db.insert(inboxTeamModel).values({
      id: teamId,
      workspaceId,
      name: "Five",
    })
    const members = await db
      .insert(workspaceMemberModel)
      .values(
        [supervisorId, ...memberIds].map((userId) => ({
          workspaceId,
          userId,
          role: "agent" as const,
          permissions,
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
      .returning({
        id: workspaceMemberModel.id,
        userId: workspaceMemberModel.userId,
      })
    const supervisor = members.find((row) => row.userId === supervisorId)
    if (!supervisor) {
      throw new Error("Missing supervisor membership")
    }
    await db.insert(taskControlGrantModel).values({
      workspaceId,
      memberId: supervisor.id,
      userId: supervisorId,
      grantedByUserId: ownerId,
    })
    await db
      .insert(inboxTeamMemberModel)
      .values(memberIds.map((userId) => ({ inboxTeamId: teamId, userId })))
  })

  afterAll(async () => {
    if (!canRun()) {
      return
    }
    await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
    await db.delete(userModel).where(eq(userModel.id, ownerId))
    for (const id of userIds.slice(1)) {
      await db.delete(userModel).where(eq(userModel.id, id))
    }
  })

  test("a team task with five members is counted once", async () => {
    await insertTask({ assigneeTeamId: teamId })
    const performance = await taskControlQuery.performance({
      principal: principal(ownerId),
      asOf,
    })
    const teamRows = performance.data.filter(
      (row) => row.assigneeTeamId === teamId,
    )
    expect(teamRows).toHaveLength(1)
    expect(teamRows[0]?.open).toBe(1)
    expect(
      performance.data.some((row) =>
        memberIds.includes(row.assigneeUserId ?? ""),
      ),
    ).toBe(false)
  })

  test("items return the second page of 55 records", async () => {
    const pagerId = memberIds[0]
    if (!pagerId) {
      throw new Error("Missing pager member")
    }
    for (let index = 0; index < 55; index += 1) {
      await insertTask({ assigneeUserId: pagerId })
    }
    const page = await taskControlQuery.items({
      principal: principal(ownerId),
      metric: "open",
      assigneeUserId: pagerId,
      page: 2,
      perPage: 50,
      asOf,
    })
    expect(page.total).toBe(55)
    expect(page.data).toHaveLength(5)
    expect(page.pageCount).toBe(2)
  })

  test("a repeated return stays one task in the returned selection", async () => {
    const { taskId, threadId } = await insertTask({ assigneeUserId: ownerId })
    await db.insert(internalMessageModel).values([
      {
        workspaceId,
        threadId,
        kind: "system",
        mentions: { userIds: [], teamIds: [] },
        attachments: [],
        systemEvent: {
          type: "request",
          from: null,
          to: null,
          byUserId: ownerId,
          requestAction: "rework",
        },
      },
      {
        workspaceId,
        threadId,
        kind: "system",
        mentions: { userIds: [], teamIds: [] },
        attachments: [],
        systemEvent: {
          type: "control",
          from: "done",
          to: "in_progress",
          byUserId: ownerId,
          controlAction: "reopen",
        },
      },
    ])
    const page = await taskControlQuery.items({
      principal: principal(ownerId),
      metric: "returned",
      asOf,
    })
    expect(page.data.filter((task) => task.id === taskId)).toHaveLength(1)
  })

  test("a restricted supervisor sees a hidden conversation target", async () => {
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
    const { taskId } = await insertTask({ assigneeUserId: supervisorId })
    await db.insert(taskTargetModel).values({
      taskId,
      conversationId,
    })
    const page = await taskControlQuery.items({
      principal: principal(supervisorId),
      metric: "open",
      assigneeUserId: supervisorId,
      asOf,
    })
    const task = page.data.find((row) => row.id === taskId)
    expect(task?.targets).toEqual([
      { type: "conversation", id: null, hidden: true, label: null },
    ])
  })

  test("done today follows the workspace day across midnight", async () => {
    await insertTask({
      assigneeUserId: supervisorId,
      status: "done",
      completedAt: new Date("2026-12-21T21:30:00Z"),
    })
    const moscowMorning = await taskControlQuery.performance({
      principal: principal(ownerId),
      asOf: new Date("2026-12-22T08:00:00Z"),
    })
    const previousEvening = await taskControlQuery.performance({
      principal: principal(ownerId),
      asOf: new Date("2026-12-21T20:00:00Z"),
    })
    const doneOn = (rows: typeof moscowMorning.data) =>
      rows.find((row) => row.assigneeUserId === supervisorId)?.doneToday ?? 0
    expect(doneOn(moscowMorning.data)).toBe(1)
    expect(doneOn(previousEvening.data)).toBe(0)
  })

  test("waiting tasks leave the overdue bucket and clarification stays", async () => {
    const waiting = await insertTask({
      assigneeUserId: ownerId,
      dueAt: new Date("2026-12-22T09:00:00Z"),
    })
    const clarified = await insertTask({
      assigneeUserId: ownerId,
      dueAt: new Date("2026-12-22T09:00:00Z"),
    })
    await db.insert(taskRequestModel).values([
      {
        workspaceId,
        taskId: waiting.taskId,
        kind: "review",
        phase: "waiting",
        requesterUserId: ownerId,
        reviewerUserId: supervisorId,
        revision: 1,
        waitingSince: asOf,
        elapsedMs: 0,
        warningAt: new Date("2026-12-22T11:00:00Z"),
        respondBy: new Date("2026-12-22T12:00:00Z"),
        calendarSnapshot,
      },
      {
        workspaceId,
        taskId: clarified.taskId,
        kind: "decision",
        phase: "clarification",
        requesterUserId: ownerId,
        reviewerUserId: supervisorId,
        revision: 1,
        waitingSince: null,
        elapsedMs: 0,
        warningAt: null,
        respondBy: null,
        calendarSnapshot,
      },
    ])
    const queue = await taskService.queue({
      workspaceId,
      page: 1,
      perPage: 50,
      now: asOf,
      bucket: "overdue",
    })
    const overdueIds = queue.groups[0]?.data.map((task) => task.id) ?? []
    expect(overdueIds).not.toContain(waiting.taskId)
    expect(overdueIds).toContain(clarified.taskId)
    expect(queue.waiting.data.map((task) => task.id)).toContain(waiting.taskId)
    const summary = await taskControlQuery.summary({
      principal: principal(ownerId),
      asOf,
    })
    expect(summary.review).toBeGreaterThanOrEqual(1)
    expect(summary.executorOverdue).toBeGreaterThanOrEqual(1)
  })
})
