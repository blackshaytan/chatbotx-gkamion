import { afterEach, describe, expect, test, vi } from "vitest"

const SMTP_SUBMIT_ERROR = /SMTP_SUBMIT_/

const loadEnv = async (vars: Record<string, string>) => {
  vi.resetModules()
  vi.stubEnv("SKIP_ENV_CHECK", "")
  vi.stubEnv("SMTP_SUBMIT_HOST", "")
  vi.stubEnv("SMTP_SUBMIT_DOMAINS", "")
  for (const [key, value] of Object.entries(vars)) {
    vi.stubEnv(key, value)
  }
  return await import("../src/env")
}

describe("worker env: local SMTP submit", () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  test("starts with local submit off", async () => {
    await expect(loadEnv({})).resolves.toBeDefined()
  })

  test("accepts loopback with a domain allow-list", async () => {
    const { env } = await loadEnv({
      SMTP_SUBMIT_HOST: "127.0.0.1",
      SMTP_SUBMIT_DOMAINS: "gkamion.ru",
    })

    expect(env.SMTP_SUBMIT_HOST).toBe("127.0.0.1")
    expect(env.SMTP_SUBMIT_DOMAINS).toBe("gkamion.ru")
  })

  test.each([
    [{ SMTP_SUBMIT_HOST: "::1", SMTP_SUBMIT_DOMAINS: "gkamion.ru" }],
    [
      {
        SMTP_SUBMIT_HOST: "mail.gkamion.ru",
        SMTP_SUBMIT_DOMAINS: "gkamion.ru",
      },
    ],
    [{ SMTP_SUBMIT_HOST: "127.0.0.1" }],
  ])("refuses to start with %o", async (vars) => {
    await expect(loadEnv(vars)).rejects.toThrow(SMTP_SUBMIT_ERROR)
  })

  test("skips the check when SKIP_ENV_CHECK is true", async () => {
    await expect(
      loadEnv({ SKIP_ENV_CHECK: "true", SMTP_SUBMIT_HOST: "::1" }),
    ).resolves.toBeDefined()
  })
})
