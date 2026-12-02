import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const { createTransportMock, sendMailMock } = vi.hoisted(() => {
  const sendMailMock = vi.fn()
  return {
    sendMailMock,
    createTransportMock: vi.fn(() => ({ sendMail: sendMailMock })),
  }
})

vi.mock("nodemailer", () => ({
  default: { createTransport: createTransportMock },
}))

const { sendMail } = await import("../src/actions")

const ctx = {
  auth: {
    authType: "custom" as const,
    provider: "other" as const,
    host: "mail.gkamion.ru",
    port: 587,
    username: "sales@gkamion.ru",
    password: "secret",
  },
  storagePrefix: "mail",
  platform: {},
}

const mail = (from: string) => ({
  ctx: ctx as never,
  from,
  to: "client@mail.ru",
  subject: "Re: order",
  html: "<p>Hi</p>",
  text: "Hi",
})

const SUBMIT_HOST_ERROR = /SMTP_SUBMIT_HOST/

const channelTransport = {
  host: "mail.gkamion.ru",
  port: 587,
  secure: false,
  auth: { user: "sales@gkamion.ru", pass: "secret" },
}

describe("sendMail transport selection", () => {
  beforeEach(() => {
    vi.stubEnv("SMTP_SUBMIT_HOST", "")
    vi.stubEnv("SMTP_SUBMIT_DOMAINS", "")
    createTransportMock.mockClear()
    sendMailMock.mockReset()
    sendMailMock.mockResolvedValue({ messageId: "<id@gkamion.ru>" })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  test("uses the channel server when local submit is off", async () => {
    await sendMail(mail("sales@gkamion.ru"))

    expect(createTransportMock).toHaveBeenCalledWith(channelTransport)
  })

  test("submits allow-listed senders to local Exim without auth", async () => {
    vi.stubEnv("SMTP_SUBMIT_HOST", "127.0.0.1")
    vi.stubEnv("SMTP_SUBMIT_DOMAINS", "gkamion.ru")
    const from = 'Автозапчасти "GKamion" <sales@gkamion.ru>'

    const result = await sendMail(mail(from))

    expect(createTransportMock).toHaveBeenCalledWith({
      host: "127.0.0.1",
      port: 25,
      secure: false,
      ignoreTLS: true,
    })
    expect(sendMailMock).toHaveBeenCalledWith(
      expect.objectContaining({ from, to: "client@mail.ru" }),
    )
    expect(sendMailMock).toHaveBeenCalledWith(
      expect.objectContaining({
        envelope: { from: "sales@gkamion.ru", to: "client@mail.ru" },
      }),
    )
    expect(result).toEqual({ messageId: "<id@gkamion.ru>" })
  })

  test("pins the local envelope to the last address of a crafted From", async () => {
    vi.stubEnv("SMTP_SUBMIT_HOST", "127.0.0.1")
    vi.stubEnv("SMTP_SUBMIT_DOMAINS", "gkamion.ru")

    await sendMail(mail('"<sales@gkamion.ru>" <evil@other.com>'))

    expect(createTransportMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ host: "127.0.0.1" }),
    )
    expect(createTransportMock).toHaveBeenCalledWith(channelTransport)
    expect(sendMailMock).toHaveBeenCalledWith(
      expect.not.objectContaining({ envelope: expect.anything() }),
    )
  })

  test("keeps other sender domains on the channel server", async () => {
    vi.stubEnv("SMTP_SUBMIT_HOST", "127.0.0.1")
    vi.stubEnv("SMTP_SUBMIT_DOMAINS", "gkamion.ru")

    await sendMail(mail("user@gmail.com"))

    expect(createTransportMock).toHaveBeenCalledWith(channelTransport)
    expect(sendMailMock).toHaveBeenCalledWith(
      expect.not.objectContaining({ envelope: expect.anything() }),
    )
  })

  test("does not pass an envelope on the channel path", async () => {
    await sendMail(mail("sales@gkamion.ru"))

    expect(sendMailMock.mock.calls[0]?.[0]).not.toHaveProperty("envelope")
  })

  test("fails before connecting when the config is invalid", async () => {
    vi.stubEnv("SMTP_SUBMIT_HOST", "10.0.0.5")
    vi.stubEnv("SMTP_SUBMIT_DOMAINS", "gkamion.ru")

    await expect(sendMail(mail("sales@gkamion.ru"))).rejects.toThrow(
      SUBMIT_HOST_ERROR,
    )
    expect(createTransportMock).not.toHaveBeenCalled()
  })
})
