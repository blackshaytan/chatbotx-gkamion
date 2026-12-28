import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  link: vi.fn(),
  info: vi.fn(),
}))

vi.mock("@chatbotx.io/business/gkamion", () => ({
  linkGkamionCustomerByPhone: mocks.link,
}))
vi.mock("../src/lib/logger", () => ({ logger: { info: mocks.info } }))

const { linkCallbackContactToGkamion } = await import(
  "../src/default/handlers/link-callback-contact-to-gkamion"
)

const data = { workspaceId: "ws-1", contactId: "c-1" }

beforeEach(() => {
  vi.resetAllMocks()
})

describe("linkCallbackContactToGkamion", () => {
  test("passes ids to the service and logs the outcome", async () => {
    mocks.link.mockResolvedValue("linked")

    await linkCallbackContactToGkamion(data)

    expect(mocks.link).toHaveBeenCalledWith(data)
    expect(mocks.info).toHaveBeenCalledWith(
      { ...data, outcome: "linked" },
      expect.any(String),
    )
  })

  test("lets a failure through so BullMQ retries the job", async () => {
    mocks.link.mockRejectedValue(new Error("HTTP 503"))

    await expect(linkCallbackContactToGkamion(data)).rejects.toThrow("HTTP 503")
  })
})
