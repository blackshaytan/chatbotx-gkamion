import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findByUncached: vi.fn(),
  findById: vi.fn(),
  listLastMessages: vi.fn(),
  createNote: vi.fn(),
  runExclusive: vi.fn(),
  storeGet: vi.fn(),
  storeGetNumber: vi.fn(),
  storePut: vi.fn(),
  storeDelete: vi.fn(),
  incrWithWindow: vi.fn(),
  postQueue: vi.fn(),
  createId: vi.fn(),
  loggerError: vi.fn(),
}))

vi.mock("@chatbotx.io/redis", () => ({
  distributedLock: { runExclusive: mocks.runExclusive },
  distributedStore: {
    get: mocks.storeGet,
    getNumber: mocks.storeGetNumber,
    put: mocks.storePut,
    delete: mocks.storeDelete,
    incrWithWindow: mocks.incrWithWindow,
  },
}))

vi.mock("@chatbotx.io/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/utils")>()),
  createId: mocks.createId,
}))

vi.mock("../../src/conversation/service", () => ({
  conversationService: { findByUncached: mocks.findByUncached },
}))

vi.mock("../../src/contact/service", () => ({
  contactService: { findById: mocks.findById },
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  getSafeSinceTime: (value: Date) => value,
}))

vi.mock("../../src/message/service", () => ({
  messageService: { listLastMessages: mocks.listLastMessages },
}))

vi.mock("../../src/contact-note/service", () => ({
  contactNoteService: { create: mocks.createNote },
}))

vi.mock("../../src/manager-callback/client", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../src/manager-callback/client")
  >()),
  postManagerCallbackRequest: mocks.postQueue,
}))

vi.mock("../../src/logger", () => ({
  logger: { error: mocks.loggerError, warn: vi.fn() },
}))

const { managerCallbackService } = await import(
  "../../src/manager-callback/service"
)

const INPUT = {
  workspaceId: "ws-1",
  conversationId: "42",
  purpose: "отправка заказов",
  clientTone: "irritated" as const,
  importance: "high" as const,
  advice: "говорите спокойно",
}

const WINDOW = {
  status: "queued" as const,
  openNow: true,
  callFrom: "2026-12-23T14:00:00+03:00",
  callUntil: "2026-12-23T19:00:00+03:00",
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv("MANAGER_CALLBACK_URL", "https://queue.example.test/callback")
  vi.stubEnv("MANAGER_CALLBACK_SECRET", "callback-secret")
  vi.stubEnv("MANAGER_CALLBACK_WORKSPACE_ID", "ws-1")
  vi.useFakeTimers()
  vi.setSystemTime(new Date("2026-12-23T14:00:00+03:00"))
  mocks.findByUncached.mockResolvedValue({
    id: "42",
    contactId: "c-1",
    createdAt: new Date("2026-12-01T00:00:00Z"),
  })
  mocks.findById.mockResolvedValue({
    id: "c-1",
    phoneNumber: "+79990001122",
    blockedAt: null,
    aiCallOptOutAt: new Date("2026-01-01T00:00:00Z"),
  })
  mocks.listLastMessages.mockResolvedValue([])
  mocks.runExclusive.mockImplementation(
    async ({ fn }: { fn: () => Promise<unknown> }) => await fn(),
  )
  mocks.storeGet.mockResolvedValue(null)
  mocks.storeGetNumber.mockResolvedValue(null)
  mocks.createId.mockReturnValue("req-1")
  mocks.postQueue.mockResolvedValue(WINDOW)
  mocks.createNote.mockResolvedValue({ id: "n-1" })
  mocks.incrWithWindow.mockResolvedValue(1)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe("managerCallbackService.request", () => {
  test("returns notConfigured when the queue env is missing", async () => {
    vi.stubEnv("MANAGER_CALLBACK_URL", "")
    await expect(managerCallbackService.request(INPUT)).resolves.toMatchObject({
      status: "notConfigured",
    })
    expect(mocks.postQueue).not.toHaveBeenCalled()
  })

  test("returns notConfigured for a workspace outside the configured id", async () => {
    await expect(
      managerCallbackService.request({ ...INPUT, workspaceId: "ws-other" }),
    ).resolves.toMatchObject({ status: "notConfigured" })
  })

  test("returns blocked when the contact is blocked", async () => {
    mocks.findById.mockResolvedValue({
      id: "c-1",
      phoneNumber: "+79990001122",
      blockedAt: new Date(),
    })
    await expect(managerCallbackService.request(INPUT)).resolves.toMatchObject({
      status: "blocked",
    })
  })

  test("queues the contact card phone and returns the n8n window text", async () => {
    await expect(managerCallbackService.request(INPUT)).resolves.toEqual({
      status: "queued",
      conversationId: "42",
      openNow: true,
      callFrom: WINDOW.callFrom,
      callUntil: WINDOW.callUntil,
      clientMessage: "Менеджер перезвонит вам сегодня до 19:00 по Москве.",
    })
    expect(mocks.postQueue).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          requestId: "req-1",
          phone: "+79990001122",
        }),
      }),
    )
    expect(mocks.createNote).toHaveBeenCalled()
  })

  test("accepts a phone named in an incoming message of this conversation", async () => {
    mocks.listLastMessages.mockResolvedValue([
      {
        messageType: "incoming",
        text: "перезвоните на 8 999 000-33-44",
      },
    ])
    await expect(
      managerCallbackService.request({ ...INPUT, phone: "+79990003344" }),
    ).resolves.toMatchObject({ status: "queued" })
    expect(mocks.postQueue).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({ phone: "+79990003344" }),
      }),
    )
  })

  test("rejects a phone that is neither on the card nor in this conversation", async () => {
    await expect(
      managerCallbackService.request({ ...INPUT, phone: "+79990005566" }),
    ).resolves.toMatchObject({ status: "phoneNotAllowed" })
    expect(mocks.postQueue).not.toHaveBeenCalled()
  })

  test("asks for a phone when the card has none and the chat has none", async () => {
    mocks.findById.mockResolvedValue({
      id: "c-1",
      phoneNumber: null,
      blockedAt: null,
    })
    await expect(managerCallbackService.request(INPUT)).resolves.toMatchObject({
      status: "phoneRequired",
    })
  })

  test("returns alreadyQueued with the stored window", async () => {
    mocks.postQueue.mockResolvedValue({
      ...WINDOW,
      status: "alreadyQueued",
      callFrom: "2026-12-24T10:00:00+03:00",
      callUntil: "2026-12-24T19:00:00+03:00",
      openNow: false,
    })
    await expect(managerCallbackService.request(INPUT)).resolves.toMatchObject({
      status: "alreadyQueued",
      clientMessage:
        "Сейчас пункт выдачи закрыт, поэтому звонка сейчас не будет. Менеджер перезвонит в четверг, 24 декабря, с 10:00 до 19:00 по Москве.",
    })
    expect(mocks.incrWithWindow).not.toHaveBeenCalled()
  })

  test("reuses the same request id after a stored timeout retry", async () => {
    mocks.storeGet.mockResolvedValue("req-stored")
    await managerCallbackService.request(INPUT)
    expect(mocks.createId).not.toHaveBeenCalled()
    expect(mocks.postQueue).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({ requestId: "req-stored" }),
      }),
    )
  })

  test("returns unavailable when n8n omits the call window", async () => {
    mocks.postQueue.mockRejectedValue(
      new Error("Queue response has no call window"),
    )
    await expect(managerCallbackService.request(INPUT)).resolves.toMatchObject({
      status: "unavailable",
    })
  })

  test("keeps the queued result when the contact note fails", async () => {
    mocks.createNote.mockRejectedValue(new Error("note failed"))
    await expect(managerCallbackService.request(INPUT)).resolves.toMatchObject({
      status: "queued",
    })
    expect(mocks.loggerError).toHaveBeenCalled()
  })

  test("refuses a fourth new request for the same contact in one day", async () => {
    mocks.storeGetNumber.mockResolvedValue(3)
    mocks.postQueue.mockRejectedValue(
      new Error("Queue responded with status 429"),
    )
    await expect(managerCallbackService.request(INPUT)).resolves.toMatchObject({
      status: "unavailable",
    })
    expect(mocks.postQueue).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({ newRequestAllowed: false }),
      }),
    )
    expect(mocks.incrWithWindow).not.toHaveBeenCalled()
    expect(mocks.createNote).not.toHaveBeenCalled()
    expect(mocks.storeDelete).toHaveBeenCalled()
  })

  test("does not treat a stored request id as permission for a fourth new call", async () => {
    mocks.storeGet.mockResolvedValue("req-stored")
    mocks.storeGetNumber.mockResolvedValue(3)
    mocks.postQueue.mockRejectedValue(
      new Error("Queue responded with status 429"),
    )
    await expect(managerCallbackService.request(INPUT)).resolves.toMatchObject({
      status: "unavailable",
    })
    expect(mocks.postQueue).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          requestId: "req-stored",
          newRequestAllowed: false,
        }),
      }),
    )
  })

  test("returns alreadyQueued on a fourth request when a callback is still active", async () => {
    mocks.storeGetNumber.mockResolvedValue(3)
    mocks.postQueue.mockResolvedValue({
      ...WINDOW,
      status: "alreadyQueued",
    })
    await expect(managerCallbackService.request(INPUT)).resolves.toMatchObject({
      status: "alreadyQueued",
    })
    expect(mocks.incrWithWindow).not.toHaveBeenCalled()
  })

  test("retries a timeout with the same request id", async () => {
    const { ManagerCallbackQueueError } = await import(
      "../../src/manager-callback/client"
    )
    mocks.postQueue
      .mockRejectedValueOnce(new ManagerCallbackQueueError("timeout", true))
      .mockResolvedValueOnce(WINDOW)
    await expect(managerCallbackService.request(INPUT)).resolves.toMatchObject({
      status: "queued",
    })
    expect(mocks.postQueue).toHaveBeenCalledTimes(2)
    expect(mocks.postQueue.mock.calls[0][0].body.requestId).toBe("req-1")
    expect(mocks.postQueue.mock.calls[1][0].body.requestId).toBe("req-1")
  })

  test("still queues when the contact opted out of robot calls", async () => {
    await expect(managerCallbackService.request(INPUT)).resolves.toMatchObject({
      status: "queued",
    })
  })
})
