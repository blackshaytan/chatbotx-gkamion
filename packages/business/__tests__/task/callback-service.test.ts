import { beforeEach, describe, expect, test, vi } from "vitest"

const REQUEST_KEY = "TaskCallback_workspaceId_externalRequestId_key"

const mocks = vi.hoisted(() => ({
  callback: {
    findByRequestId: vi.fn(),
    updateByTaskId: vi.fn(),
    listContactIdsByPhones: vi.fn(),
    findLatestConversationId: vi.fn(),
  },
  task: {
    findById: vi.fn(),
    findContact: vi.fn(),
    findConversation: vi.fn(),
  },
  service: { create: vi.fn(), get: vi.fn(), assertAssignable: vi.fn() },
  findWorkspace: vi.fn(),
  createContactWithoutMac: vi.fn(),
  insertedContact: vi.fn(),
  emitContactCreated: vi.fn(),
  enqueueLink: vi.fn(),
  warn: vi.fn(),
  lockKeys: [] as string[],
  lockTails: new Map<string, Promise<unknown>>(),
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: { transaction: async (fn: (tx: unknown) => unknown) => await fn("tx") },
  isUniqueViolationError: (error: unknown, constraint: string) =>
    error instanceof Error && error.message === constraint,
}))
vi.mock("@chatbotx.io/database/schema", () => ({ contactModel: {} }))
vi.mock("@chatbotx.io/database/repositories", () => ({
  TASK_CALLBACK_REQUEST_KEY: "TaskCallback_workspaceId_externalRequestId_key",
  taskCallbackRepository: mocks.callback,
  taskRepository: mocks.task,
}))
vi.mock("@chatbotx.io/events", () => ({
  emitContactCreated: mocks.emitContactCreated,
}))
vi.mock("@chatbotx.io/redis", () => ({
  invalidateCacheByTags: vi.fn(),
  distributedLock: {
    // Serializes per key, like the real lock.
    runExclusive: async ({
      key,
      fn,
    }: {
      key: string
      fn: () => Promise<unknown>
    }) => {
      mocks.lockKeys.push(key)
      const previous = mocks.lockTails.get(key) ?? Promise.resolve()
      const current = previous.catch(() => undefined).then(fn)
      mocks.lockTails.set(key, current)
      return await current
    },
  },
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  enqueueLinkCallbackContactToGkamion: mocks.enqueueLink,
}))
vi.mock("../../src/logger", () => ({ logger: { warn: mocks.warn } }))
vi.mock("../../src/audit/dispatcher", () => ({ dispatchAuditRecord: vi.fn() }))
vi.mock("../../src/quota-enforcement/service", () => ({
  quotaEnforcementService: {
    createContactWithoutMac: mocks.createContactWithoutMac,
  },
}))
vi.mock("../../src/workspace/service", () => ({
  workspaceService: { findById: mocks.findWorkspace },
}))
vi.mock("../../src/task/service", () => ({ taskService: mocks.service }))

const { callbackTaskService } = await import("../../src/task/callback-service")

const PHONE = "+70000000001"
const request = (overrides: Record<string, unknown> = {}) => ({
  workspaceId: "ws-1",
  actor: { kind: "api", label: "n8n" } as const,
  externalRequestId: "novofon-callback:1",
  phone: PHONE,
  assigneeUserId: "u-1",
  reason: "max_attempts",
  requestType: "after_hours",
  requestedAt: new Date("2026-12-25T07:00:00.000Z"),
  attempts: 3,
  ...overrides,
})

const createdWith = () => mocks.service.create.mock.calls[0][0]

beforeEach(() => {
  vi.resetAllMocks()
  mocks.lockKeys.length = 0
  mocks.lockTails.clear()
  mocks.findWorkspace.mockResolvedValue({
    id: "ws-1",
    ownerId: "u-owner",
    targetCountry: "RU",
  })
  mocks.service.create.mockResolvedValue({ id: "t-1" })
  mocks.service.get.mockResolvedValue({ id: "t-1" })
  mocks.callback.listContactIdsByPhones.mockResolvedValue([])
  mocks.createContactWithoutMac.mockImplementation(
    async ({ create }: { create: (tx: unknown) => Promise<unknown> }) =>
      await create({ insert: () => ({ values: mocks.insertedContact }) }),
  )
})

describe("callbackTaskService.create contact", () => {
  test("links the only contact with this phone and its latest conversation", async () => {
    mocks.callback.listContactIdsByPhones.mockResolvedValue(["c-1"])
    mocks.callback.findLatestConversationId.mockResolvedValue("conv-9")

    const result = await callbackTaskService.create(
      request({ phone: "8 000 000-00-01" }),
    )

    const { phoneNumbers } =
      mocks.callback.listContactIdsByPhones.mock.calls[0][0]
    expect(phoneNumbers).toEqual(
      expect.arrayContaining([PHONE, "70000000001", "8 000 000-00-01"]),
    )
    expect(createdWith().targets).toEqual({
      contactId: "c-1",
      conversationId: "conv-9",
    })
    expect(mocks.createContactWithoutMac).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      created: true,
      contact: { outcome: "matched" },
    })
  })

  test("creates a phone-only contact when nobody has the phone", async () => {
    await callbackTaskService.create(request())

    expect(mocks.insertedContact).toHaveBeenCalledWith({
      id: expect.any(String),
      workspaceId: "ws-1",
      emailOptIn: false,
      phoneNumber: PHONE,
    })
    const [contact] = mocks.insertedContact.mock.calls[0]
    expect(createdWith().targets).toEqual({
      contactId: contact.id,
      conversationId: undefined,
    })
  })

  test("leaves an ambiguous phone without a contact", async () => {
    mocks.callback.listContactIdsByPhones.mockResolvedValue(["c-1", "c-2"])

    await callbackTaskService.create(request())

    expect(createdWith().targets).toBeUndefined()
    expect(mocks.createContactWithoutMac).not.toHaveBeenCalled()
  })

  test("keeps an unreadable phone as it came", async () => {
    await callbackTaskService.create(request({ phone: "скрыт" }))

    expect(mocks.callback.listContactIdsByPhones).not.toHaveBeenCalled()
    expect(mocks.createContactWithoutMac).not.toHaveBeenCalled()
    expect(createdWith().targets).toBeUndefined()
    expect(createdWith().callback).toMatchObject({
      phoneRaw: "скрыт",
      phoneNumber: null,
    })
    expect(createdWith().description).toContain("Телефон клиента: скрыт")
  })

  test("uses the provided contact without a phone lookup", async () => {
    mocks.task.findContact.mockResolvedValue({ id: "c-5" })
    mocks.callback.findLatestConversationId.mockResolvedValue("conv-5")

    await callbackTaskService.create(request({ contactId: "c-5" }))

    expect(mocks.callback.listContactIdsByPhones).not.toHaveBeenCalled()
    expect(createdWith().targets).toEqual({
      contactId: "c-5",
      conversationId: "conv-5",
    })
  })

  test("falls back to the phone when the provided contact is gone", async () => {
    mocks.task.findContact.mockResolvedValue(undefined)
    mocks.callback.listContactIdsByPhones.mockResolvedValue(["c-1"])

    await callbackTaskService.create(request({ contactId: "c-old" }))

    expect(createdWith().targets.contactId).toBe("c-1")
  })

  test("takes the contact from the conversation", async () => {
    mocks.task.findConversation.mockResolvedValue({
      id: "conv-1",
      contactId: "c-7",
    })

    await callbackTaskService.create(request({ conversationId: "conv-1" }))

    expect(mocks.callback.findLatestConversationId).not.toHaveBeenCalled()
    expect(createdWith().targets).toEqual({
      contactId: "c-7",
      conversationId: "conv-1",
    })
  })

  test("rejects a conversation of another contact", async () => {
    mocks.task.findContact.mockResolvedValue({ id: "c-5" })
    mocks.task.findConversation.mockResolvedValue({
      id: "conv-1",
      contactId: "c-7",
    })

    await expect(
      callbackTaskService.create(
        request({ contactId: "c-5", conversationId: "conv-1" }),
      ),
    ).rejects.toMatchObject({ field: "conversationId" })
    expect(mocks.service.create).not.toHaveBeenCalled()
  })

  test("creates nothing for an assignee outside the workspace", async () => {
    mocks.service.assertAssignable.mockRejectedValue(new Error("not a member"))

    await expect(callbackTaskService.create(request())).rejects.toThrow(
      "not a member",
    )
    expect(mocks.createContactWithoutMac).not.toHaveBeenCalled()
    expect(mocks.service.create).not.toHaveBeenCalled()
  })
})

describe("callbackTaskService.create task", () => {
  test("builds the title, priority and description", async () => {
    await callbackTaskService.create(request({ reason: "report_missing" }))

    expect(createdWith()).toMatchObject({
      title: "Обратный звонок не выполнен",
      priority: "high",
      assignee: { type: "user", userId: "u-1" },
    })
    expect(createdWith().description).toBe(
      [
        "Причина: report_missing",
        "Тип заявки: after_hours",
        `Телефон клиента: ${PHONE}`,
        "Время заявки (МСК): 25.12.2026, 10:00:00",
        "Попыток: 3",
        "Звонок мог состояться: проверьте журнал Novofon перед перезвоном.",
      ].join("\n"),
    )
  })

  test("keeps the phone out of the lock key", async () => {
    await callbackTaskService.create(request())

    expect(mocks.lockKeys).toHaveLength(1)
    expect(mocks.lockKeys[0]).toContain("task-callback-contact:ws-1:")
    expect(mocks.lockKeys[0]).not.toContain("70000000001")
  })

  test.each([
    { status: "todo", updates: 1 },
    { status: "in_progress", updates: 1 },
    { status: "done", updates: 0 },
    { status: "canceled", updates: 0 },
  ])("repeats a $status task with $updates updates", async ({
    status,
    updates,
  }) => {
    mocks.callback.findByRequestId.mockResolvedValue({ taskId: "t-1" })
    mocks.task.findById.mockResolvedValue({ id: "t-1", status })

    const result = await callbackTaskService.create(
      request({ reason: "window_missed", attempts: 2 }),
    )

    expect(result).toEqual({ created: false, task: { id: "t-1" } })
    expect(mocks.callback.updateByTaskId).toHaveBeenCalledTimes(updates)
    if (updates > 0) {
      expect(mocks.callback.updateByTaskId).toHaveBeenCalledWith({
        workspaceId: "ws-1",
        taskId: "t-1",
        set: { reason: "window_missed", attempts: 2 },
        tx: "tx",
      })
    }
    expect(mocks.service.create).not.toHaveBeenCalled()
  })
})

describe("callbackTaskService.create gkamion link", () => {
  test("queues the link for a uniquely chosen contact", async () => {
    mocks.callback.listContactIdsByPhones.mockResolvedValue(["c-1"])

    await callbackTaskService.create(request())

    expect(mocks.enqueueLink).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      contactId: "c-1",
    })
  })

  test("queues nothing for an ambiguous phone", async () => {
    mocks.callback.listContactIdsByPhones.mockResolvedValue(["c-1", "c-2"])

    await callbackTaskService.create(request())

    expect(mocks.enqueueLink).not.toHaveBeenCalled()
  })

  test("keeps the task when the queue is down", async () => {
    mocks.enqueueLink.mockRejectedValue(new Error("redis down"))

    await expect(callbackTaskService.create(request())).resolves.toMatchObject({
      created: true,
      task: { id: "t-1" },
    })
    expect(JSON.stringify(mocks.warn.mock.calls)).not.toContain("70000000001")
  })
})

describe("callbackTaskService.create races", () => {
  test("two requests with one new phone create one contact", async () => {
    mocks.callback.listContactIdsByPhones.mockImplementation(async () =>
      mocks.insertedContact.mock.calls.map(([contact]) => contact.id),
    )

    await Promise.all([
      callbackTaskService.create(request()),
      callbackTaskService.create(
        request({ externalRequestId: "novofon-callback:2" }),
      ),
    ])

    expect(mocks.insertedContact).toHaveBeenCalledTimes(1)
    const [first, second] = mocks.service.create.mock.calls.map(
      ([input]) => input.targets.contactId,
    )
    expect(first).toBe(second)
  })

  test("two calls with one request id create one task", async () => {
    let stored: { taskId: string } | undefined
    mocks.callback.findByRequestId.mockImplementation(async () => stored)
    mocks.callback.listContactIdsByPhones.mockResolvedValue(["c-1"])
    mocks.task.findById.mockResolvedValue({ id: "t-1", status: "todo" })
    mocks.service.create.mockImplementation(async () => {
      if (stored) {
        throw new Error(REQUEST_KEY)
      }
      stored = { taskId: "t-1" }
      return await Promise.resolve({ id: "t-1" })
    })

    const results = await Promise.all([
      callbackTaskService.create(request()),
      callbackTaskService.create(request()),
    ])

    expect(results.filter((result) => result.created)).toHaveLength(1)
    expect(results.map((result) => result.task.id)).toEqual(["t-1", "t-1"])
  })

  test("does not hide other failures", async () => {
    mocks.service.create.mockRejectedValue(new Error("connection lost"))

    await expect(callbackTaskService.create(request())).rejects.toThrow(
      "connection lost",
    )
  })
})
