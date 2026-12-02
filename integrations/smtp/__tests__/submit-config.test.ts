import { describe, expect, test } from "vitest"
import {
  extractSmtpSenderAddress,
  LOCAL_SUBMIT_PORT,
  parseSmtpSubmitConfig,
  resolveLocalSubmitHost,
} from "../src/lib/submit-config"

const HOST_ERROR = /SMTP_SUBMIT_HOST/
const DOMAINS_ERROR = /SMTP_SUBMIT_DOMAINS/

describe("parseSmtpSubmitConfig", () => {
  test("is disabled when the host is unset or blank", () => {
    expect(parseSmtpSubmitConfig({})).toEqual({ enabled: false })
    expect(
      parseSmtpSubmitConfig({
        SMTP_SUBMIT_HOST: "  ",
        SMTP_SUBMIT_DOMAINS: "gkamion.ru",
      }),
    ).toEqual({ enabled: false })
  })

  test("normalizes the domain allow-list", () => {
    expect(
      parseSmtpSubmitConfig({
        SMTP_SUBMIT_HOST: " 127.0.0.1 ",
        SMTP_SUBMIT_DOMAINS: " gkamion.ru, Example.COM ,,",
      }),
    ).toEqual({
      enabled: true,
      host: "127.0.0.1",
      domains: new Set(["gkamion.ru", "example.com"]),
    })
  })

  test.each([
    "::1",
    "localhost",
    "mail.gkamion.ru",
    "10.0.0.5",
  ])("rejects host %s", (host) => {
    expect(() =>
      parseSmtpSubmitConfig({
        SMTP_SUBMIT_HOST: host,
        SMTP_SUBMIT_DOMAINS: "gkamion.ru",
      }),
    ).toThrow(HOST_ERROR)
  })

  test.each([
    undefined,
    "",
    " , ",
  ])("rejects loopback without domains (%s)", (domains) => {
    expect(() =>
      parseSmtpSubmitConfig({
        SMTP_SUBMIT_HOST: "127.0.0.1",
        SMTP_SUBMIT_DOMAINS: domains,
      }),
    ).toThrow(DOMAINS_ERROR)
  })
})

describe("resolveLocalSubmitHost", () => {
  const enabled = parseSmtpSubmitConfig({
    SMTP_SUBMIT_HOST: "127.0.0.1",
    SMTP_SUBMIT_DOMAINS: "gkamion.ru",
  })

  test("routes allow-listed senders, including display names", () => {
    expect(
      resolveLocalSubmitHost(
        enabled,
        'Автозапчасти "GKamion" <sales@gkamion.ru>',
      ),
    ).toBe("127.0.0.1")
    expect(resolveLocalSubmitHost(enabled, "S.Barinov@GKamion.ru")).toBe(
      "127.0.0.1",
    )
  })

  test("keeps other senders on their own server", () => {
    expect(resolveLocalSubmitHost(enabled, "user@gmail.com")).toBeNull()
    expect(resolveLocalSubmitHost(enabled, "sales@sub.gkamion.ru")).toBeNull()
    expect(resolveLocalSubmitHost(enabled, "no address here")).toBeNull()
  })

  test("is null when disabled", () => {
    expect(
      resolveLocalSubmitHost({ enabled: false }, "sales@gkamion.ru"),
    ).toBeNull()
  })

  test("submits on port 25", () => {
    expect(LOCAL_SUBMIT_PORT).toBe(25)
  })

  test("routes by the parsed sender, never by an allow-listed address hidden in the From", () => {
    expect(
      resolveLocalSubmitHost(enabled, '"<sales@gkamion.ru>" <evil@other.com>'),
    ).toBeNull()
    expect(
      resolveLocalSubmitHost(enabled, '"<sales@gkamion.ru>" evil@other.com'),
    ).toBeNull()
  })

  test("refuses multi-address From values, which diverge from MAIL FROM", () => {
    expect(
      resolveLocalSubmitHost(enabled, "evil@other.com, <sales@gkamion.ru>"),
    ).toBeNull()
    expect(
      resolveLocalSubmitHost(enabled, "<evil@other.com> <sales@gkamion.ru>"),
    ).toBeNull()
  })
})

describe("extractSmtpSenderAddress", () => {
  test("returns the lowercased plain address", () => {
    expect(extractSmtpSenderAddress("S.Barinov@GKamion.ru")).toBe(
      "s.barinov@gkamion.ru",
    )
  })

  test("returns the angled address of a display-name sender", () => {
    expect(
      extractSmtpSenderAddress('Автозапчасти "GKamion" <Sales@GKamion.ru>'),
    ).toBe("sales@gkamion.ru")
  })

  test("returns null for multiple addresses", () => {
    expect(
      extractSmtpSenderAddress("evil@other.com, <sales@gkamion.ru>"),
    ).toBeNull()
  })

  test("returns null when there is no address", () => {
    expect(extractSmtpSenderAddress("no address here")).toBeNull()
    expect(extractSmtpSenderAddress("   ")).toBeNull()
  })
})
