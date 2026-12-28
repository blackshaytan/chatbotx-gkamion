import { beforeEach, describe, expect, test, vi } from "vitest"

const repo = vi.hoisted(() => ({
  task: {
    findWorkspace: vi.fn(),
    listMemberUserIds: vi.fn(),
    listTeamIds: vi.fn(),
    findContact: vi.fn(),
    findConversation: vi.fn(),
    listVisibleTargetIds: vi.fn(),
    insertTask: vi.fn(),
    insertWatchers: vi.fn(),
    insertTargets: vi.fn(),
    findById: vi.fn(),
    list: vi.fn(),
    count: vi.fn(),
    listTeamIdsForUser: vi.fn(),
    update: vi.fn(),
    getCardContext: vi.fn(),
  },
  thread: {
    insertThread: vi.fn(),
    insertMembers: vi.fn(),
    insertMessages: vi.fn(),
  },
  teamMembers: { listUserIdsByTeamId: vi.fn() },
  message: { findTriggerMessage: vi.fn() },
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: { transaction: async (fn: (tx: unknown) => unknown) => await fn("tx") },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  taskRepository: repo.task,
  taskControlRepository: { lockWorkspace: vi.fn() },
  workspaceApiTokenRepository: { deleteByIdForWorkspace: vi.fn() },
  taskRequestRepository: {
    lockActive: vi.fn(async () => null),
    listActiveByTaskIds: vi.fn(async () => []),
  },
  internalThreadRepository: repo.thread,
  inboxTeamMemberRepository: repo.teamMembers,
  createMessageRepository: vi.fn(async () => ({
    findTriggerMessage: repo.message.findTriggerMessage,
  })),
  getSafeSinceTime: vi.fn((time: Date) => time),
}))
vi.mock("@chatbotx.io/redis", () => ({ invalidateCacheByTags: vi.fn() }))
vi.mock("../../src/audit/dispatcher", () => ({ dispatchAuditRecord: vi.fn() }))
vi.mock("../../src/notification/service", () => ({
  notificationService: {
    deleteForTask: vi.fn(),
    notifyTask: vi.fn(),
  },
  notifyTaskSafeLazy: vi.fn(),
  formatCommentExcerpt: (text: string) => text,
}))
const { taskService } = await import("../../src/task/service")

const storedTask = (overrides: Record<string, unknown> = {}) => ({
  id: "t-1",
  workspaceId: "ws-1",
  title: "Check stock",
  description: null,
  status: "todo",
  priority: "normal",
  dueAt: null,
  remindAt: null,
  assigneeUserId: null,
  assigneeTeamId: "team-1",
  createdByUserId: "u-author",
  createdBySource: "user",
  createdByLabel: null,
  threadId: "th-1",
  completedAt: null,
  remindedAt: null,
  overdueNotifiedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  watchers: [{ userId: "u-1" }],
  targets: [],
  callback: null,
  ...overrides,
})

beforeEach(() => {
  vi.clearAllMocks()
  repo.task.findById.mockResolvedValue(storedTask())
  repo.task.listMemberUserIds.mockImplementation(
    async ({ userIds }: { userIds: string[] }) => userIds,
  )
  repo.task.listTeamIds.mockImplementation(
    async ({ teamIds }: { teamIds: string[] }) => teamIds,
  )
  repo.teamMembers.listUserIdsByTeamId.mockResolvedValue(["u-taker"])
  repo.task.getCardContext.mockResolvedValue({
    byThread: new Map(),
    byConversation: new Map(),
  })
})

describe("taskService.list teamMemberUserId", () => {
  test("returns empty without listing when the user belongs to no teams", async () => {
    repo.task.listTeamIdsForUser.mockResolvedValue([])

    const result = await taskService.list({
      workspaceId: "ws-1",
      page: 1,
      perPage: 20,
      teamMemberUserId: "7",
    })

    expect(result).toEqual({ data: [], pageCount: 0 })
    expect(repo.task.list).not.toHaveBeenCalled()
  })

  test("passes assigneeTeamIds from listTeamIdsForUser", async () => {
    repo.task.listTeamIdsForUser.mockResolvedValue(["5"])
    repo.task.list.mockResolvedValue({ rows: [], total: 0 })

    await taskService.list({
      workspaceId: "ws-1",
      page: 1,
      perPage: 20,
      teamMemberUserId: "7",
    })

    expect(repo.task.listTeamIdsForUser).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      userId: "7",
    })
    expect(repo.task.list).toHaveBeenCalledWith({
      filter: expect.objectContaining({ assigneeTeamIds: ["5"] }),
      limit: 20,
      offset: 0,
    })
  })
})

describe("taskService.count", () => {
  test("uses the same filter as list and returns repository total", async () => {
    repo.task.findWorkspace.mockResolvedValue({
      ownerId: "u-owner",
      timezone: "UTC",
    })
    repo.task.count.mockResolvedValue(4)
    const now = new Date("2026-10-23T10:00:00Z")

    const result = await taskService.count({
      workspaceId: "ws-1",
      due: "overdue",
      now,
    })

    expect(repo.task.count).toHaveBeenCalledWith({
      filter: {
        workspaceId: "ws-1",
        statuses: ["todo", "in_progress"],
        dueBefore: now,
      },
    })
    expect(result).toEqual({ total: 4 })
  })
})

describe("taskService queue buckets and due filters", () => {
  test.each([
    ["bucket with due", { bucket: "today", due: "today" }],
    ["bucket with done", { bucket: "today", status: "done" }],
    ["bucket with canceled", { bucket: "today", status: "canceled" }],
  ] as const)("rejects %s in list and count", async (_, filter) => {
    await expect(
      taskService.list({
        workspaceId: "ws-1",
        page: 1,
        perPage: 20,
        ...filter,
      }),
    ).rejects.toMatchObject({ field: "bucket" })
    await expect(
      taskService.count({ workspaceId: "ws-1", ...filter }),
    ).rejects.toMatchObject({ field: "bucket" })
  })

  test.each([
    "todo",
    "in_progress",
    "open",
  ] as const)("accepts bucket with open status %s", async (status) => {
    repo.task.findWorkspace.mockResolvedValue({
      ownerId: "1",
      timezone: "UTC",
    })
    repo.task.count.mockResolvedValue(1)
    await expect(
      taskService.count({ workspaceId: "ws-1", bucket: "today", status }),
    ).resolves.toEqual({ total: 1 })
  })

  test("due=overdue with status=done returns empty without querying repo", async () => {
    repo.task.findWorkspace.mockResolvedValue({ ownerId: "1", timezone: "UTC" })
    expect(
      await taskService.list({
        workspaceId: "ws-1",
        page: 1,
        perPage: 20,
        due: "overdue",
        status: "done",
      }),
    ).toEqual({ data: [], pageCount: 0 })
    expect(
      await taskService.count({
        workspaceId: "ws-1",
        due: "overdue",
        status: "done",
      }),
    ).toEqual({ total: 0 })
    expect(repo.task.list).not.toHaveBeenCalled()
    expect(repo.task.count).not.toHaveBeenCalled()
  })

  test("list and count build identical open-only filters for bucket=today", async () => {
    repo.task.findWorkspace.mockResolvedValue({
      ownerId: "1",
      timezone: "Europe/Moscow",
    })
    repo.task.list.mockResolvedValue({ rows: [], total: 3 })
    repo.task.count.mockResolvedValue(3)
    const testNow = new Date("2026-10-23T20:30:00Z")
    const next = new Date("2026-10-23T21:00:00Z")

    await taskService.list({
      workspaceId: "ws-1",
      page: 1,
      perPage: 20,
      bucket: "today",
      now: testNow,
    })
    await taskService.count({
      workspaceId: "ws-1",
      bucket: "today",
      now: testNow,
    })

    const expected = {
      workspaceId: "ws-1",
      statuses: ["todo", "in_progress"],
      dueFrom: testNow,
      dueBefore: next,
    }
    expect(repo.task.list).toHaveBeenCalledWith({
      filter: expect.objectContaining(expected),
      limit: 20,
      offset: 0,
    })
    expect(repo.task.count).toHaveBeenCalledWith({
      filter: expect.objectContaining(expected),
    })
  })

  test.each([
    [
      "today",
      {
        dueFrom: new Date("2026-10-22T21:00:00Z"),
        dueBefore: new Date("2026-10-23T21:00:00Z"),
      },
    ],
    [
      "tomorrow",
      {
        dueFrom: new Date("2026-10-23T21:00:00Z"),
        dueBefore: new Date("2026-10-24T21:00:00Z"),
      },
    ],
    [
      "week",
      {
        dueFrom: new Date("2026-10-23T00:00:00Z"),
        dueBefore: new Date("2026-10-30T00:00:00Z"),
      },
    ],
    ["none", { withoutDue: true }],
  ] as const)("due=%s preserves calendar window without open-only constraint", async (due, expected) => {
    const tz = due === "today" || due === "tomorrow" ? "Europe/Moscow" : "UTC"
    repo.task.findWorkspace.mockResolvedValue({ ownerId: "1", timezone: tz })
    repo.task.count.mockResolvedValue(1)
    await taskService.count({
      workspaceId: "ws-1",
      due,
      now: new Date("2026-10-23T20:30:00Z"),
    })
    expect(repo.task.count).toHaveBeenCalledWith({
      filter: { workspaceId: "ws-1", ...expected },
    })
  })
})

describe("taskService.take", () => {
  test("rejects when the task has no assignee team", async () => {
    repo.task.findById.mockResolvedValue(
      storedTask({ assigneeTeamId: null, assigneeUserId: "u-1" }),
    )

    await expect(
      taskService.take({
        workspaceId: "ws-1",
        id: "t-1",
        userId: "u-taker",
        actor: { kind: "user", userId: "u-taker", isOwner: false },
      }),
    ).rejects.toThrow("Task is not assigned to a team")
    expect(repo.task.update).not.toHaveBeenCalled()
  })

  test("rejects when the user is not in the assignee team", async () => {
    repo.teamMembers.listUserIdsByTeamId.mockResolvedValue(["u-other"])

    await expect(
      taskService.take({
        workspaceId: "ws-1",
        id: "t-1",
        userId: "u-taker",
        actor: { kind: "user", userId: "u-taker", isOwner: false },
      }),
    ).rejects.toThrow("Member is not in the assignee team")
    expect(repo.task.update).not.toHaveBeenCalled()
  })

  test("forbids a member taking for someone else", async () => {
    await expect(
      taskService.take({
        workspaceId: "ws-1",
        id: "t-1",
        userId: "u-taker",
        actor: { kind: "user", userId: "u-mate", isOwner: false },
      }),
    ).rejects.toThrow("You are not allowed to change this task")
    expect(repo.task.update).not.toHaveBeenCalled()
  })

  test("assigns task to user and locks row in tx", async () => {
    await taskService.take({
      workspaceId: "ws-1",
      id: "t-1",
      userId: "u-taker",
      actor: { kind: "user", userId: "u-taker", isOwner: false },
    })

    expect(repo.task.findById).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "t-1",
      tx: "tx",
      forUpdate: true,
    })
    expect(repo.teamMembers.listUserIdsByTeamId).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      inboxTeamId: "team-1",
      tx: "tx",
    })
    expect(repo.task.update).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        id: "t-1",
        tx: "tx",
        set: expect.objectContaining({ assigneeUserId: "u-taker" }),
      }),
    )
  })

  test("rejects taking a closed task", async () => {
    repo.task.findById.mockResolvedValue(
      storedTask({ status: "done", assigneeTeamId: "team-1" }),
    )

    await expect(
      taskService.take({
        workspaceId: "ws-1",
        id: "t-1",
        userId: "u-taker",
        actor: { kind: "user", userId: "u-taker", isOwner: false },
      }),
    ).rejects.toThrow()
    expect(repo.task.update).not.toHaveBeenCalled()
  })
})

describe("taskService.create messageId validation", () => {
  test("rejects when the message is not in the conversation", async () => {
    const createdAt = new Date("2026-01-01T00:00:00Z")
    repo.task.findConversation.mockResolvedValue({
      id: "conv-1",
      contactId: "c-1",
      createdAt,
    })
    repo.message.findTriggerMessage.mockResolvedValue(null)

    await expect(
      taskService.create({
        workspaceId: "ws-1",
        actor: { kind: "api", label: "Hermes" },
        title: "x",
        assignee: { type: "user", userId: "u-1" },
        targets: { conversationId: "conv-1", messageId: "m-1" },
      }),
    ).rejects.toThrow("Message not found")

    expect(repo.message.findTriggerMessage).toHaveBeenCalledWith({
      id: "m-1",
      conversationId: "conv-1",
      workspaceId: "ws-1",
      sinceTime: createdAt,
      requireCompleteResults: true,
    })
    expect(repo.task.insertTask).not.toHaveBeenCalled()
  })
})

describe("task views stage 2", () => {
  test("contact label and hideTargets", async () => {
    repo.task.list.mockResolvedValue({
      rows: [
        storedTask({
          targets: [
            {
              id: "1",
              taskId: "t-1",
              contactId: "c-1",
              conversationId: null,
              messageId: null,
              createdAt: new Date(),
              updatedAt: new Date(),
              contact: { fullName: "Иван" },
            },
          ],
        }),
      ],
      total: 1,
    })

    const unrestricted = await taskService.list({
      workspaceId: "ws-1",
      page: 1,
      perPage: 20,
    })
    expect(unrestricted.data[0]?.targets[0]).toEqual({
      type: "contact",
      id: "c-1",
      hidden: false,
      label: "Иван",
    })
    repo.task.list.mockResolvedValue({
      rows: [
        storedTask({
          targets: [
            {
              id: "1",
              taskId: "t-1",
              contactId: "c-1",
              conversationId: null,
              messageId: null,
              createdAt: new Date(),
              updatedAt: new Date(),
              contact: { fullName: "Иван" },
            },
          ],
        }),
      ],
      total: 1,
    })
    repo.task.listVisibleTargetIds.mockResolvedValue({
      contactIds: [],
      conversationIds: [],
    })
    const hidden = await taskService.list({
      workspaceId: "ws-1",
      page: 1,
      perPage: 20,
      accessScope: { restrictToAssignedUserId: "u-1" },
    })
    expect(hidden.data[0]?.targets[0]).toEqual({
      type: "contact",
      id: null,
      hidden: true,
      label: null,
    })

    repo.task.list.mockResolvedValue({
      rows: [storedTask({ targets: [] })],
      total: 1,
    })
    const hideTargets = await taskService.list({
      workspaceId: "ws-1",
      page: 1,
      perPage: 20,
      accessScope: { hideTargets: true },
    })
    expect(hideTargets.data[0]?.targets).toEqual([])
  })
})

const makeTarget = (
  id: string,
  taskId: string,
  key: "contactId" | "conversationId",
  val: string,
  fullName?: string,
) => ({
  id,
  taskId,
  contactId: key === "contactId" ? val : null,
  conversationId: key === "conversationId" ? val : null,
  messageId: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  contact: fullName ? { fullName } : null,
})

describe("taskService.queue", () => {
  test("loads four groups with limit 50, counts 55/12, empty tomorrow/none, shared tx, and asOf/tomorrowStart bounds", async () => {
    repo.task.findWorkspace.mockResolvedValue({ ownerId: "1", timezone: "UTC" })
    const makeRows = (n: number, p: string) =>
      Array.from({ length: n }, (_, i) =>
        storedTask({ id: `t-${p}-${i}`, threadId: `th-${p}-${i}` }),
      )
    repo.task.list
      .mockResolvedValueOnce({ rows: makeRows(50, "ov"), total: 55 })
      .mockResolvedValueOnce({ rows: makeRows(12, "td"), total: 12 })
      .mockResolvedValueOnce({ rows: [], total: 0 })
      .mockResolvedValueOnce({ rows: [], total: 0 })
      .mockResolvedValueOnce({ rows: [], total: 0 })

    const page = await taskService.queue({
      workspaceId: "ws-1",
      page: 1,
      perPage: 50,
    })

    expect(page.groups).toMatchObject([
      { bucket: "overdue", total: 55, page: 1, pageCount: 2 },
      { bucket: "today", total: 12, page: 1, pageCount: 1 },
      { bucket: "tomorrow", total: 0, page: 1, pageCount: 0, data: [] },
      { bucket: "none", total: 0, page: 1, pageCount: 0, data: [] },
    ])
    expect(page.groups[0]?.data).toHaveLength(50)
    expect(page.groups[1]?.data).toHaveLength(12)

    const calls = repo.task.list.mock.calls
    expect(calls).toHaveLength(5)
    expect(calls.every((call) => call[0]?.tx === "tx")).toBe(true)
    expect(calls[0]?.[0]?.filter).toMatchObject({
      dueBefore: page.asOf,
      excludeWaiting: true,
    })
    expect(calls[1]?.[0]?.filter).toMatchObject({
      dueFrom: page.asOf,
      dueBefore: page.tomorrowStart,
      excludeWaiting: true,
    })
    expect(calls[4]?.[0]?.filter).toMatchObject({ waiting: true })
    expect(page.waiting).toMatchObject({ total: 0, page: 1, data: [] })
  })

  test("paginates a single group when bucket is specified", async () => {
    repo.task.findWorkspace.mockResolvedValue({ ownerId: "1", timezone: "UTC" })
    repo.task.list.mockResolvedValue({ rows: [storedTask()], total: 55 })

    const page = await taskService.queue({
      workspaceId: "ws-1",
      bucket: "overdue",
      page: 2,
      perPage: 50,
    })

    expect(page.groups).toMatchObject([
      { bucket: "overdue", total: 55, page: 2, pageCount: 2 },
    ])
    expect(repo.task.list).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 50, offset: 50, tx: "tx" }),
    )
  })

  test("preserves asOf and both filter boundaries on second page of today after midnight", async () => {
    repo.task.findWorkspace.mockResolvedValue({ ownerId: "1", timezone: "UTC" })
    repo.task.list.mockResolvedValue({ rows: [storedTask()], total: 55 })

    const asOf = "2026-10-23T23:50:00.000Z"
    const now = new Date("2026-10-24T00:15:00.000Z")
    const page = await taskService.queue({
      workspaceId: "ws-1",
      bucket: "today",
      page: 2,
      perPage: 50,
      asOf,
      now,
    })

    expect(page.asOf).toEqual(new Date(asOf))
    expect(repo.task.list).toHaveBeenCalledWith(
      expect.objectContaining({
        filter: expect.objectContaining({
          dueFrom: page.asOf,
          dueBefore: page.tomorrowStart,
        }),
        limit: 50,
        offset: 50,
        tx: "tx",
      }),
    )
  })

  test("batches getCardContext across tasks, excludes hidden conversations, and handles card without targets", async () => {
    repo.task.findWorkspace.mockResolvedValue({ ownerId: "1", timezone: "UTC" })
    const initialDueAt = new Date("2026-10-20T10:00:00Z")
    repo.task.getCardContext.mockResolvedValue({
      byThread: new Map([
        ["th-vis", { commentCount: 3, rescheduleCount: 1, initialDueAt }],
        [
          "th-empty",
          { commentCount: 0, rescheduleCount: 0, initialDueAt: null },
        ],
      ]),
      byConversation: new Map([["conv-vis", "whatsapp"]]),
    })
    repo.task.listVisibleTargetIds.mockResolvedValue({
      contactIds: ["c-1"],
      conversationIds: ["conv-vis"],
    })

    const rows = [
      storedTask({
        id: "t-vis",
        threadId: "th-vis",
        targets: [
          makeTarget("tg-1", "t-vis", "contactId", "c-1", "Client"),
          makeTarget("tg-2", "t-vis", "conversationId", "conv-vis"),
        ],
      }),
      storedTask({
        id: "t-hid",
        threadId: "th-hid",
        targets: [
          makeTarget("tg-3", "t-hid", "contactId", "c-sec", "Secret"),
          makeTarget("tg-4", "t-hid", "conversationId", "conv-sec"),
        ],
      }),
      storedTask({ id: "t-empty", threadId: "th-empty", targets: [] }),
    ]
    repo.task.list.mockResolvedValue({ rows, total: 3 })

    const page = await taskService.queue({
      workspaceId: "ws-1",
      bucket: "today",
      page: 1,
      perPage: 50,
      accessScope: { restrictToAssignedUserId: "u-1" },
    })

    expect(repo.task.getCardContext).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      threadIds: expect.arrayContaining(["th-vis", "th-hid", "th-empty"]),
      conversationIds: ["conv-vis"],
      tx: "tx",
    })

    const [vis, hid, empty] = page.groups[0]?.data ?? []
    expect(vis).toMatchObject({
      channel: "whatsapp",
      commentCount: 3,
      rescheduleCount: 1,
      initialDueAt,
    })
    expect(hid).toMatchObject({ channel: null })
    expect(empty).toMatchObject({
      channel: null,
      commentCount: 0,
      rescheduleCount: 0,
      initialDueAt: null,
    })
  })
})

describe("taskService.list and count search with q and accessScope", () => {
  test.each([
    [
      "hideTargets",
      { q: "  stock  ", accessScope: { hideTargets: true } },
      { q: "stock", hideTargets: true },
    ],
    [
      "restrictToAssignedUserId",
      { q: "order", accessScope: { restrictToAssignedUserId: "u-1" } },
      { q: "order", restrictToAssignedUserId: "u-1" },
    ],
  ] as const)("passes %s filter for list and count", async (_, input, expectedFilter) => {
    repo.task.list.mockResolvedValue({ rows: [], total: 0 })
    repo.task.count.mockResolvedValue(0)

    await taskService.list({
      workspaceId: "ws-1",
      page: 1,
      perPage: 20,
      ...input,
    })
    await taskService.count({ workspaceId: "ws-1", ...input })

    const expected = expect.objectContaining({
      filter: expect.objectContaining({
        workspaceId: "ws-1",
        ...expectedFilter,
      }),
    })
    expect(repo.task.list).toHaveBeenCalledWith(expected)
    expect(repo.task.count).toHaveBeenCalledWith(expected)
  })
})
