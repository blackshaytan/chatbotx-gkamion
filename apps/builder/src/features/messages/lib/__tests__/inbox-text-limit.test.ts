import { describe, expect, test } from "vitest"
import {
  inboxTextLimitForChannel,
  isInboxTextOverChannelLimit,
} from "../inbox-text-limit"

describe("inboxTextLimitForChannel", () => {
  test("allows 6000 characters on SMTP", () => {
    expect(inboxTextLimitForChannel("smtp")).toBe(6000)
  })

  test("keeps Instagram at 1000 characters", () => {
    expect(inboxTextLimitForChannel("instagram")).toBe(1000)
  })
})

describe("isInboxTextOverChannelLimit", () => {
  const emailReply = "a".repeat(1770)

  test("accepts a 1770-character SMTP draft", () => {
    expect(
      isInboxTextOverChannelLimit({ channel: "smtp", text: emailReply }),
    ).toBe(false)
  })

  test("rejects a 1770-character Instagram draft", () => {
    expect(
      isInboxTextOverChannelLimit({ channel: "instagram", text: emailReply }),
    ).toBe(true)
  })

  test("ignores surrounding whitespace when counting", () => {
    expect(
      isInboxTextOverChannelLimit({
        channel: "instagram",
        text: `  ${"a".repeat(1000)}  `,
      }),
    ).toBe(false)
  })

  test("falls back to the 1000-character omnichannel limit when channel is missing", () => {
    expect(inboxTextLimitForChannel(undefined)).toBe(1000)
  })

  test("accepts exactly 1000 Instagram characters and rejects 1001", () => {
    expect(
      isInboxTextOverChannelLimit({
        channel: "instagram",
        text: "a".repeat(1000),
      }),
    ).toBe(false)
    expect(
      isInboxTextOverChannelLimit({
        channel: "instagram",
        text: "a".repeat(1001),
      }),
    ).toBe(true)
  })
})
