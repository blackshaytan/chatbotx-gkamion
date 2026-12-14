import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  put: vi.fn(),
  delete: vi.fn(),
  findByIdForWorkspace: vi.fn(),
  loadAuthByForeignKey: vi.fn(),
  listMessages: vi.fn(),
  viewDialog: vi.fn(),
  updateSourceId: vi.fn(),
  updateSendError: vi.fn(),
  findById: vi.fn(),
  findByIdWithContactUnscoped: vi.fn(),
  findByUncached: vi.fn(),
  sendMessageToChannel: vi.fn(),
}))

vi.mock("@chatbotx.io/redis", () => ({
  distributedStore: {
    get: mocks.get,
    put: mocks.put,
    delete: mocks.delete,
  },
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  connectionRepository: { findByIdForWorkspace: mocks.findByIdForWorkspace },
  createMessageRepository: async () => ({
    updateSourceId: mocks.updateSourceId,
    updateSendError: mocks.updateSendError,
    findById: mocks.findById,
  }),
}))

vi.mock("@chatbotx.io/connections", () => ({
  CONNECTION_REGISTRY: {
    zzap: {
      store: { loadAuthByForeignKey: mocks.loadAuthByForeignKey },
    },
  },
}))

vi.mock("@chatbotx.io/integration-zzap", () => ({
  listMessages: mocks.listMessages,
  makeZzapOutgoingId: () => "zzap-out:found",
}))

vi.mock("@chatbotx.io/integration-drom", () => ({
  viewDialog: mocks.viewDialog,
  makeDromOutgoingId: () => "drom-out:found",
}))

vi.mock("@chatbotx.io/business", () => ({
  conversationService: {
    findByIdWithContactUnscoped: mocks.findByIdWithContactUnscoped,
  },
  contactInboxService: { findByUncached: mocks.findByUncached },
}))

vi.mock("@chatbotx.io/business/connection", () => ({
  resolveForeignKey: (connection: { inboxId?: string }) =>
    connection.inboxId ?? null,
}))

vi.mock("../src/chat/handlers/send-message", () => ({
  sendMessageToChannel: mocks.sendMessageToChannel,
}))

vi.mock("../src/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const { rememberOutgoingConfirm } = await import(
  "../src/chat/lib/pending-outgoing-confirm"
)
const { reconcileOutgoingConfirm } = await import(
  "../src/low/handlers/reconcile-outgoing-confirm"
)
const { willSendRetry } = await import("../src/chat/utils/retry")
const { ChannelError, ChannelErrorCategory } = await import("@chatbotx.io/sdk")

beforeEach(() => {
  vi.clearAllMocks()
})

describe("rememberOutgoingConfirm", () => {
  test("stores a pending item for zzap", async () => {
    mocks.get.mockResolvedValueOnce([])
    await rememberOutgoingConfirm({
      messageId: "m1",
      createdAt: "2026-12-14T09:33:09.794Z",
      workspaceId: "w1",
      conversationId: "c1",
      contactInboxId: "ci1",
      inboxId: "inbox1",
      channel: "zzap",
      channelSourceId: "user-key",
      text: "hello",
    })
    expect(mocks.put).toHaveBeenCalledWith(
      "outgoing-confirm:w1:inbox1",
      [
        expect.objectContaining({
          messageId: "m1",
          channel: "zzap",
          attempts: 0,
        }),
      ],
      24 * 60 * 60,
    )
  })

  test("ignores messenger", async () => {
    await rememberOutgoingConfirm({
      messageId: "m1",
      createdAt: "2026-12-14T09:33:09.794Z",
      workspaceId: "w1",
      conversationId: "c1",
      contactInboxId: "ci1",
      inboxId: "inbox1",
      channel: "messenger",
      channelSourceId: "psid",
      text: "hello",
    })
    expect(mocks.put).not.toHaveBeenCalled()
  })
})

describe("reconcileOutgoingConfirm", () => {
  const pending = {
    messageId: "m1",
    createdAt: "2026-12-14T09:33:09.794Z",
    workspaceId: "w1",
    conversationId: "c1",
    contactInboxId: "ci1",
    inboxId: "inbox1",
    channel: "zzap" as const,
    channelSourceId: "user-key",
    text: "price quote",
    attempts: 0,
  }

  test("marks delivered when the text is already on ZZAP", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue({
      id: "conn1",
      workspaceId: "w1",
      provider: "zzap",
      inboxId: "inbox1",
    })
    mocks.get.mockResolvedValue([pending])
    mocks.loadAuthByForeignKey.mockResolvedValue({ secretText: "key" })
    mocks.listMessages.mockResolvedValue([
      {
        user_key: "shop",
        message: "price quote",
        message_date: "2026-12-14 12:40:00",
      },
    ])
    mocks.updateSourceId.mockResolvedValue({ id: "m1" })
    mocks.updateSendError.mockResolvedValue({ id: "m1" })

    const result = await reconcileOutgoingConfirm({
      connectionId: "conn1",
      workspaceId: "w1",
    })

    expect(result).toEqual({ checked: 1, delivered: 1, resent: 0 })
    expect(mocks.updateSourceId).toHaveBeenCalledWith(
      "m1",
      "zzap-out:found",
      "w1",
      expect.any(Date),
    )
    expect(mocks.updateSendError).toHaveBeenCalledWith(
      "m1",
      null,
      "w1",
      expect.any(Date),
    )
    expect(mocks.sendMessageToChannel).not.toHaveBeenCalled()
    expect(mocks.delete).toHaveBeenCalledWith("outgoing-confirm:w1:inbox1")
  })

  test("resends when the text is missing from ZZAP", async () => {
    mocks.findByIdForWorkspace.mockResolvedValue({
      id: "conn1",
      workspaceId: "w1",
      provider: "zzap",
      inboxId: "inbox1",
    })
    mocks.get.mockResolvedValue([pending])
    mocks.loadAuthByForeignKey.mockResolvedValue({ secretText: "key" })
    mocks.listMessages.mockResolvedValue([])
    mocks.findById.mockResolvedValue({
      id: "m1",
      text: "price quote",
      createdAt: pending.createdAt,
    })
    mocks.findByIdWithContactUnscoped.mockResolvedValue({
      id: "c1",
      workspaceId: "w1",
    })
    mocks.findByUncached.mockResolvedValue({ id: "ci1", channel: "zzap" })
    mocks.sendMessageToChannel.mockResolvedValue({
      messageIds: ["zzap-out:new"],
      sentCount: 1,
    })

    const result = await reconcileOutgoingConfirm({
      connectionId: "conn1",
      workspaceId: "w1",
    })

    expect(result).toEqual({ checked: 1, delivered: 0, resent: 1 })
    expect(mocks.sendMessageToChannel).toHaveBeenCalledWith(
      expect.objectContaining({
        conversation: expect.objectContaining({ id: "c1" }),
        contactInbox: expect.objectContaining({ id: "ci1" }),
        message: expect.objectContaining({ id: "m1" }),
      }),
      1,
      false,
    )
  })
})

describe("willSendRetry + poll confirm channels", () => {
  test("NETWORK_ERROR on zzap is suppressed", () => {
    const error = new ChannelError(
      "Gateway Time-out",
      ChannelErrorCategory.NETWORK_ERROR,
    )
    expect(
      willSendRetry({ error, channel: "zzap", willRetryOnThrow: true }),
    ).toBe(false)
  })
})
