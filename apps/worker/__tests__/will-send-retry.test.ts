import { ChannelError, ChannelErrorCategory } from "@chatbotx.io/sdk"
import { describe, expect, it } from "vitest"
import { willSendRetry } from "../src/chat/utils/retry"

const networkError = () =>
  new ChannelError("socket hang up", ChannelErrorCategory.NETWORK_ERROR)

const rateLimited = () =>
  new ChannelError("slow down", ChannelErrorCategory.RATE_LIMITED)

describe("willSendRetry", () => {
  it("is false once nothing follows this emission", () => {
    expect(
      willSendRetry({
        error: rateLimited(),
        channel: "whatsapp",
        willRetryOnThrow: false,
      }),
    ).toBe(false)
  })

  it("is true while an attempt is still in hand", () => {
    expect(
      willSendRetry({
        error: rateLimited(),
        channel: "whatsapp",
        willRetryOnThrow: true,
      }),
    ).toBe(true)
  })

  // The send is abandoned rather than rethrown, so no retry ever happens and
  // the message is never delivered — the failure has to be recorded here even
  // though `isRetryable` is true and attempts remain.
  it("is false for a Messenger network error, which is suppressed not rethrown", () => {
    const error = networkError()
    expect(error.isRetryable).toBe(true)

    expect(
      willSendRetry({ error, channel: "messenger", willRetryOnThrow: true }),
    ).toBe(false)
  })

  // Only channels without poll-time confirmation auto-retry NETWORK_ERROR;
  // WhatsApp (and similar) still rethrow so BullMQ can retry.
  it("keeps retrying the same network error on a channel that is safe to retry", () => {
    expect(
      willSendRetry({
        error: networkError(),
        channel: "whatsapp",
        willRetryOnThrow: true,
      }),
    ).toBe(true)
  })

  it("suppresses DROM/ZZAP network errors so the next poll can confirm", () => {
    expect(
      willSendRetry({
        error: networkError(),
        channel: "drom",
        willRetryOnThrow: true,
      }),
    ).toBe(false)
    expect(
      willSendRetry({
        error: networkError(),
        channel: "zzap",
        willRetryOnThrow: true,
      }),
    ).toBe(false)
  })

  it("still retries DROM/ZZAP rate limits (provider definitely rejected)", () => {
    expect(
      willSendRetry({
        error: rateLimited(),
        channel: "zzap",
        willRetryOnThrow: true,
      }),
    ).toBe(true)
  })
})
