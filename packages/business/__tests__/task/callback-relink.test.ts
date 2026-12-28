import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  callback: {
    listOpenUnlinkedTaskIds: vi.fn(),
    findByTaskId: vi.fn(),
    insert: vi.fn(),
    listContactIdsByPhones: vi.fn(),
    findLatestConversationId: vi.fn(),
  },
  task: {
    findById: vi.fn(),
    findContact: vi.fn(),
    findConversation: vi.fn(),
    insertTargets: vi.fn(),
  },
  findWorkspace: vi.fn(),
  createContactWithoutMac: vi.fn(),
  insertedContact: vi.fn(),
  emitContactCreated: vi.fn(),
  audit: vi.fn(),
  enqueueLink: vi.fn(),
  lockKeys: [] as string[],
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: { transaction: async (fn: (tx: unknown) => unknown) => await fn("tx") },
  isUniqueViolationError: () => false,
  toLoggableDatabaseError: (error: unknown) => error,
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
    runExclusive: async ({
      key,
      fn,
    }: {
      key: string
      fn: () => Promise<unknown>
    }) => {
      mocks.lockKeys.push(key)
      return await fn()
    },
  },
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  enqueueLinkCallbackContactToGkamion: mocks.enqueueLink,
}))
vi.mock("../../src/audit/dispatcher", () => ({
  dispatchAuditRecord: vi.fn(),
  dispatchAuditRecordSafely: mocks.audit,
}))
vi.mock("../../src/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn() },
}))
vi.mock("../../src/quota-enforcement/service", () => ({
  quotaEnforcementService: {
    createContactWithoutMac: mocks.createContactWithoutMac,
  },
}))
vi.mock("../../src/workspace/service", () => ({
  workspaceService: { findById: mocks.findWorkspace },
}))
vi.mock("../../src/task/service", () => ({ taskService: {} }))

const { callbackTaskService } = await import("../../src/task/callback-service")

const PHONE = "+70000000001"
const CREATED_AT = new Date("2026-12-25T08:00:00.000Z")

const task = (overrides: Record<string, unknown> = {}) => ({
  id: "t-1",
  title: "Обратный звонок не выполнен",
  status: "todo",
  createdAt: CREATED_AT,
  description: [
    "Причина: max_attempts",
    "Тип заявки: after_hours",
    `Телефон клиента: ${PHONE}`,
    "Время заявки (МСК): 25.12.2026, 10:00:00",
    "Попыток: 3",
  ].join("\n"),
  targets: [],
  ...overrides,
})

const relink = (dryRun = false) =>
  callbackTaskService.relinkContacts({ workspaceId: "ws-1", dryRun })

const expectNoWrites = () => {
  expect(mocks.createContactWithoutMac).not.toHaveBeenCalled()
  expect(mocks.emitContactCreated).not.toHaveBeenCalled()
  expect(mocks.callback.insert).not.toHaveBeenCalled()
  expect(mocks.task.insertTargets).not.toHaveBeenCalled()
  expect(mocks.audit).not.toHaveBeenCalled()
  expect(mocks.enqueueLink).not.toHaveBeenCalled()
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.lockKeys.length = 0
  mocks.findWorkspace.mockResolvedValue({
    id: "ws-1",
    ownerId: "u-owner",
    targetCountry: "RU",
  })
  mocks.callback.listOpenUnlinkedTaskIds.mockResolvedValue(["t-1"])
  mocks.callback.listContactIdsByPhones.mockResolvedValue([])
  mocks.task.findById.mockResolvedValue(task())
  mocks.createContactWithoutMac.mockImplementation(
    async ({ create }: { create: (tx: unknown) => Promise<unknown> }) =>
      await create({ insert: () => ({ values: mocks.insertedContact }) }),
  )
})

describe("callbackTaskService.relinkContacts dry run", () => {
  test("reports the outcome and writes nothing", async () => {
    const result = await relink(true)

    expect(result).toMatchObject({
      dryRun: true,
      total: 1,
      counters: { created: 1 },
      items: [{ taskId: "t-1", outcome: "created" }],
    })
    expect(mocks.lockKeys).toEqual(["task-callback-relink:ws-1"])
    expectNoWrites()
  })

  test("counts one new card for two tasks with one phone", async () => {
    mocks.callback.listOpenUnlinkedTaskIds.mockResolvedValue(["t-1", "t-2"])

    const result = await relink(true)

    expect(result.counters).toMatchObject({ created: 1, matched: 1 })
    expectNoWrites()
  })
})

describe("callbackTaskService.relinkContacts write", () => {
  test("records the request and links the matched contact", async () => {
    mocks.callback.listContactIdsByPhones.mockResolvedValue(["c-1"])
    mocks.callback.findLatestConversationId.mockResolvedValue("conv-1")

    const result = await relink()

    expect(result.items).toEqual([{ taskId: "t-1", outcome: "matched" }])
    expect(mocks.callback.insert).toHaveBeenCalledWith({
      values: {
        workspaceId: "ws-1",
        taskId: "t-1",
        externalRequestId: "legacy:t-1",
        phoneRaw: PHONE,
        phoneNumber: PHONE,
        reason: "max_attempts",
        requestType: "after_hours",
        requestedAt: new Date("2026-12-25T07:00:00.000Z"),
        attempts: 3,
      },
      tx: "tx",
    })
    expect(mocks.task.insertTargets).toHaveBeenCalledWith({
      rows: [
        { taskId: "t-1", contactId: "c-1" },
        { taskId: "t-1", conversationId: "conv-1" },
      ],
      tx: "tx",
    })
    expect(mocks.enqueueLink).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      contactId: "c-1",
    })
  })

  test("keeps the contact already on the task", async () => {
    mocks.task.findById.mockResolvedValue(
      task({ targets: [{ contactId: "c-5", conversationId: null }] }),
    )
    mocks.task.findContact.mockResolvedValue({ id: "c-5" })

    const result = await relink()

    expect(result.counters.provided).toBe(1)
    expect(mocks.callback.listContactIdsByPhones).not.toHaveBeenCalled()
    expect(mocks.task.insertTargets).toHaveBeenCalledWith({
      rows: [],
      tx: "tx",
    })
  })

  test.each([
    { phone: PHONE, matches: ["c-1", "c-2"], outcome: "ambiguous" },
    { phone: "скрыт", matches: [], outcome: "unreadable" },
  ])("records an $outcome phone without a contact", async ({
    phone,
    matches,
    outcome,
  }) => {
    mocks.task.findById.mockResolvedValue(
      task({ description: `Телефон клиента: ${phone}` }),
    )
    mocks.callback.listContactIdsByPhones.mockResolvedValue(matches)

    const result = await relink()

    expect(result.items).toEqual([{ taskId: "t-1", outcome }])
    expect(mocks.callback.insert.mock.calls[0][0].values).toMatchObject({
      phoneRaw: phone,
      reason: "unknown",
      requestedAt: CREATED_AT,
      attempts: 0,
    })
    expect(mocks.task.insertTargets).toHaveBeenCalledWith({
      rows: [],
      tx: "tx",
    })
    expect(mocks.createContactWithoutMac).not.toHaveBeenCalled()
  })

  test("writes nothing without a phone line", async () => {
    mocks.task.findById.mockResolvedValue(task({ description: "Причина: x" }))

    const result = await relink()

    expect(result.counters.missing_phone).toBe(1)
    expectNoWrites()
  })

  test.each([
    { status: "done" },
    { status: "canceled" },
  ])("ignores a task that is now $status", async ({ status }) => {
    mocks.task.findById.mockResolvedValue(task({ status }))

    const result = await relink()

    expect(result.counters.skipped).toBe(1)
    expectNoWrites()
  })

  test("changes nothing for a task that is already linked", async () => {
    mocks.callback.findByTaskId.mockResolvedValue({ taskId: "t-1" })
    mocks.task.findById.mockResolvedValue(
      task({ targets: [{ contactId: "c-1", conversationId: null }] }),
    )

    const result = await relink()

    expect(result.counters.skipped).toBe(1)
    expectNoWrites()
  })

  test("goes on after one task fails", async () => {
    mocks.callback.listOpenUnlinkedTaskIds.mockResolvedValue(["t-1", "t-2"])
    mocks.callback.listContactIdsByPhones.mockResolvedValue(["c-1"])
    mocks.callback.insert.mockRejectedValueOnce(new Error("connection lost"))

    const result = await relink()

    expect(result.items).toEqual([
      { taskId: "t-1", outcome: "failed" },
      { taskId: "t-2", outcome: "matched" },
    ])
  })
})
