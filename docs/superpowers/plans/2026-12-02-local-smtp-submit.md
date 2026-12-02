# Local SMTP Submit Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Send channel mail for allow-listed sender domains through the local Exim on `127.0.0.1:25` instead of AdminVPS `mail.gkamion.ru:587`, removing the `421 Too many concurrent SMTP connections` failures.

**Architecture:** One pure config module in `integrations/smtp` parses `SMTP_SUBMIT_HOST` / `SMTP_SUBMIT_DOMAINS` and decides per message whether the sender domain is submitted locally. `sendMail` uses it to pick the nodemailer transport; the worker validates the same config at startup. The server side (Exim bound to loopback, no local delivery for `gkamion.ru`, FCrDNS) is applied by the orchestrator only after explicit owner approval.

**Tech Stack:** TypeScript, nodemailer 9, vitest 4, `@t3-oss/env-core` + zod 4, Exim 4.95 (Debian non-split template), GitHub Actions (`GKamion checks`, `GKamion images`), Docker Compose.

**Spec:** `docs/superpowers/specs/2026-12-02-local-smtp-submit-design.md`  
**Branch:** `feat/local-smtp-submit` (created from production branch `feat/reply-channel-dropdown`; already contains the spec commits).

## Global Constraints

### Production host — do not overload it

This VPS (8 vCPU, 23 GiB RAM, ~8 GiB available) runs the production ChatbotX containers (`chatbotx-prod-*`), PostgreSQL, Redis and Exim. `.github/workflows/gkamion-checks.yml` already states: tests and type checks run on GitHub "instead of on the VPS, which shares its memory with production services". Every subagent must follow these rules:

- **Forbidden on the VPS:** `pnpm build`, `pnpm lint`, `pnpm test`, `pnpm test:coverage`, any `turbo` command, `tsc` / `check-types` in any package, `next build`, `docker build`, `docker compose build`, `pnpm install`, `pnpm fix`, `codegraph index`, `pnpm check:circular`, `pnpm check:unused`, `db:*` scripts.
- **Allowed on the VPS:**
  - one targeted test file run at a time: `nice -n 19 pnpm exec vitest run <file...> --maxWorkers=1` from the package directory;
  - formatting/lint of the touched files only: `nice -n 19 pnpm exec biome check <files...>` (and `--write` for the same files);
  - `git` commands, reading files.
- **Before each test run** check load: `uptime` (1-minute load must be < 4.0) and `free -g` ("available" must be ≥ 3). If either fails, wait and re-check; never run tests in parallel from two subagents.
- **Type checks and the full test list run on GitHub** (`GKamion checks` via `workflow_dispatch`, and the `Types` job of `GKamion images`).
- **Subagents never touch:** running containers, `docker compose`, `deploy/gkamion/up.sh`, `/etc/*`, `.env`, `.env.prod`, DNS, the Exim service. Those steps belong to the orchestrator and each one is gated by an explicit owner command.
- Exim restart is the only service restart in this plan; the worker is recreated only via `deploy/gkamion/up.sh worker` at the owner's command.

### Repository rules

- Stage specific files only (never `git add -A` / `git add .`); never commit `.env*`; never commit to `main`; commit format `<type>(<scope>): <subject>` (lowercase, ≤ 100 chars, no period).
- No dynamic `import()` in `integrations/*` or `apps/worker/src` source (tests may use `await import`, as existing smtp tests do).
- Server-side logging uses the structured logger with key `err`; no `console` in source.
- Env values copied verbatim from the spec: `SMTP_SUBMIT_HOST` only unset/empty or `127.0.0.1` (`::1` rejected); `SMTP_SUBMIT_DOMAINS` comma-separated, trimmed, lowercased, empty segments dropped, at least one domain when the host is set; local submit uses port `25`, `secure: false`, `ignoreTLS: true`, no `auth`; invalid config throws a plain `Error` (not `ChannelError`).

### Subagent roles (owner's multi-agent workflow)

| Stage | Role | Model |
| --- | --- | --- |
| Plan, server/deploy steps, gates | Orchestrator | current session |
| Tasks 1–4 code | Coder | Haiku 5.5 (`claude-haiku-5-5-thinking-high`) |
| Review after Tasks 1–4, before tests | Reviewer | DeepSeek V4.1 Flash (`deepseek-v41-flash-1017-high`) |
| Targeted tests on VPS + GitHub checks | Tester | Gemini 3.8 Flash (`gemini-3.8-flash-high`) |
| Final check against spec | Validator | Claude Sonnet 5.5 (`claude-sonnet-5-5-high`) |

Loop limit: at most 3 rounds of coder → reviewer → tester. Pass the tester's failure back to the coder as the failing test name plus the assertion message only, not full logs. Every subagent prompt must include the "Production host" section above verbatim.

## File Structure

| File | Action | Responsibility |
| --- | --- | --- |
| `integrations/smtp/src/lib/submit-config.ts` | Create | Parse env into `SmtpSubmitConfig`; decide local host per sender. No I/O. |
| `integrations/smtp/package.json` | Modify | Add subpath export `./submit-config`. |
| `integrations/smtp/__tests__/submit-config.test.ts` | Create | Unit tests for parsing and routing. |
| `integrations/smtp/src/actions.ts` | Modify | `sendMail` picks local or channel transport. |
| `integrations/smtp/__tests__/send-mail.test.ts` | Create | Transport selection tests with mocked nodemailer. |
| `apps/worker/src/env.ts` | Modify | Declare the two vars; validate via `parseSmtpSubmitConfig` at startup. |
| `apps/worker/__tests__/smtp-submit-env.test.ts` | Create | Startup validation tests. |
| `.github/workflows/gkamion-checks.yml` | Modify | Run the new tests on GitHub. |
| `deploy/gkamion/docker-compose.prod.yml` | Modify (Task 8) | Pin the new worker image. |

---

### Task 1: Submit config module

**Role:** Coder (Haiku 5.5).

**Files:**
- Create: `integrations/smtp/src/lib/submit-config.ts`
- Modify: `integrations/smtp/package.json` (`exports`)
- Test: `integrations/smtp/__tests__/submit-config.test.ts`

**Interfaces:**
- Consumes: `extractEmailAddress(value: string): string | null` from `integrations/smtp/src/schema.ts` (returns the lowercased address, handles `Name <addr>`).
- Produces:
  - `LOCAL_SUBMIT_PORT: 25`
  - `type SmtpSubmitEnv = { SMTP_SUBMIT_HOST?: string; SMTP_SUBMIT_DOMAINS?: string }`
  - `type SmtpSubmitConfig = { enabled: false } | { enabled: true; host: "127.0.0.1"; domains: ReadonlySet<string> }`
  - `parseSmtpSubmitConfig(env: SmtpSubmitEnv): SmtpSubmitConfig` — throws `Error` whose message contains the offending variable name.
  - `resolveLocalSubmitHost(config: SmtpSubmitConfig, from: string): string | null` — `"127.0.0.1"` when enabled and the sender domain is in the allow-list, else `null`.
  - Package subpath `@chatbotx.io/integration-smtp/submit-config`.

- [ ] **Step 1: Write the failing test** — create `integrations/smtp/__tests__/submit-config.test.ts`:

```ts
import { describe, expect, test } from "vitest"
import {
  LOCAL_SUBMIT_PORT,
  parseSmtpSubmitConfig,
  resolveLocalSubmitHost,
} from "../src/lib/submit-config"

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

  test.each(["::1", "localhost", "mail.gkamion.ru", "10.0.0.5"])(
    "rejects host %s",
    (host) => {
      expect(() =>
        parseSmtpSubmitConfig({
          SMTP_SUBMIT_HOST: host,
          SMTP_SUBMIT_DOMAINS: "gkamion.ru",
        }),
      ).toThrow(/SMTP_SUBMIT_HOST/)
    },
  )

  test.each([undefined, "", " , "])(
    "rejects loopback without domains (%s)",
    (domains) => {
      expect(() =>
        parseSmtpSubmitConfig({
          SMTP_SUBMIT_HOST: "127.0.0.1",
          SMTP_SUBMIT_DOMAINS: domains,
        }),
      ).toThrow(/SMTP_SUBMIT_DOMAINS/)
    },
  )
})

describe("resolveLocalSubmitHost", () => {
  const enabled = parseSmtpSubmitConfig({
    SMTP_SUBMIT_HOST: "127.0.0.1",
    SMTP_SUBMIT_DOMAINS: "gkamion.ru",
  })

  test("routes allow-listed senders, including display names", () => {
    expect(
      resolveLocalSubmitHost(enabled, 'Автозапчасти "GKamion" <sales@gkamion.ru>'),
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
})
```

- [ ] **Step 2: Run test to verify it fails** (check `uptime` / `free -g` first)

Run: `cd integrations/smtp && nice -n 19 pnpm exec vitest run __tests__/submit-config.test.ts --maxWorkers=1`  
Expected: FAIL — `Failed to resolve import "../src/lib/submit-config"`.

- [ ] **Step 3: Write the implementation** — create `integrations/smtp/src/lib/submit-config.ts`:

```ts
import { extractEmailAddress } from "../schema"

/**
 * Exim on this host relays unauthenticated mail only from 127.0.0.1
 * (`relay_from_hosts`); `::1` is not in that list.
 */
const LOOPBACK_HOST = "127.0.0.1"

export const LOCAL_SUBMIT_PORT = 25

export type SmtpSubmitEnv = {
  SMTP_SUBMIT_HOST?: string
  SMTP_SUBMIT_DOMAINS?: string
}

export type SmtpSubmitConfig =
  | { enabled: false }
  | { enabled: true; host: typeof LOOPBACK_HOST; domains: ReadonlySet<string> }

export const parseSmtpSubmitConfig = (
  env: SmtpSubmitEnv,
): SmtpSubmitConfig => {
  const host = env.SMTP_SUBMIT_HOST?.trim() ?? ""
  if (!host) {
    return { enabled: false }
  }
  if (host !== LOOPBACK_HOST) {
    throw new Error(
      `SMTP_SUBMIT_HOST must be unset or ${LOOPBACK_HOST}, got "${host}"`,
    )
  }
  const domains = new Set(
    (env.SMTP_SUBMIT_DOMAINS ?? "")
      .split(",")
      .map((domain) => domain.trim().toLowerCase())
      .filter(Boolean),
  )
  if (domains.size === 0) {
    throw new Error(
      "SMTP_SUBMIT_DOMAINS must list at least one sender domain when SMTP_SUBMIT_HOST is set",
    )
  }
  return { enabled: true, host: LOOPBACK_HOST, domains }
}

export const resolveLocalSubmitHost = (
  config: SmtpSubmitConfig,
  from: string,
): string | null => {
  if (!config.enabled) {
    return null
  }
  const address = extractEmailAddress(from)
  if (!address) {
    return null
  }
  const domain = address.slice(address.lastIndexOf("@") + 1)
  return config.domains.has(domain) ? config.host : null
}
```

- [ ] **Step 4: Add the subpath export** — in `integrations/smtp/package.json` replace the `exports` block with:

```json
  "exports": {
    ".": "./src/index.ts",
    "./schema": "./src/schema.ts",
    "./submit-config": "./src/lib/submit-config.ts"
  },
```

- [ ] **Step 5: Run test to verify it passes**

Run: `cd integrations/smtp && nice -n 19 pnpm exec vitest run __tests__/submit-config.test.ts --maxWorkers=1`  
Expected: PASS (all tests in the file).

- [ ] **Step 6: Lint the touched files**

Run: `nice -n 19 pnpm exec biome check --write integrations/smtp/src/lib/submit-config.ts integrations/smtp/__tests__/submit-config.test.ts integrations/smtp/package.json`  
Expected: no remaining errors.

- [ ] **Step 7: Commit**

```bash
git add integrations/smtp/src/lib/submit-config.ts integrations/smtp/__tests__/submit-config.test.ts integrations/smtp/package.json
git commit -m "feat(smtp): parse local submit config with sender domain allow-list"
```

---

### Task 2: Route `sendMail` through local Exim

**Role:** Coder (Haiku 5.5).

**Files:**
- Modify: `integrations/smtp/src/actions.ts` (whole file, 31 lines)
- Test: `integrations/smtp/__tests__/send-mail.test.ts`

**Interfaces:**
- Consumes (Task 1): `LOCAL_SUBMIT_PORT`, `parseSmtpSubmitConfig(env)`, `resolveLocalSubmitHost(config, from)` from `./lib/submit-config`.
- Produces: unchanged signature `sendMail(props: SmtpOutboundMail & { ctx: Context<SmtpAuthValue> }): Promise<{ messageId: string }>`. Callers (`handlers/message/outgoing.ts`, `apps/worker/src/integration/handlers/send-email.ts`) are not modified. `outgoing.ts` already wraps a plain `Error` into `ChannelError(NETWORK_ERROR)`.

- [ ] **Step 1: Write the failing test** — create `integrations/smtp/__tests__/send-mail.test.ts`:

```ts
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
    expect(result).toEqual({ messageId: "<id@gkamion.ru>" })
  })

  test("keeps other sender domains on the channel server", async () => {
    vi.stubEnv("SMTP_SUBMIT_HOST", "127.0.0.1")
    vi.stubEnv("SMTP_SUBMIT_DOMAINS", "gkamion.ru")

    await sendMail(mail("user@gmail.com"))

    expect(createTransportMock).toHaveBeenCalledWith(channelTransport)
  })

  test("fails before connecting when the config is invalid", async () => {
    vi.stubEnv("SMTP_SUBMIT_HOST", "10.0.0.5")
    vi.stubEnv("SMTP_SUBMIT_DOMAINS", "gkamion.ru")

    await expect(sendMail(mail("sales@gkamion.ru"))).rejects.toThrow(
      /SMTP_SUBMIT_HOST/,
    )
    expect(createTransportMock).not.toHaveBeenCalled()
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd integrations/smtp && nice -n 19 pnpm exec vitest run __tests__/send-mail.test.ts --maxWorkers=1`  
Expected: FAIL — "submits allow-listed senders…" gets the channel transport instead of `127.0.0.1`; "fails before connecting…" resolves instead of rejecting.

- [ ] **Step 3: Write the implementation** — replace `integrations/smtp/src/actions.ts` with:

```ts
import type { Context } from "@chatbotx.io/sdk"
import { createId } from "@chatbotx.io/utils"
import nodemailer from "nodemailer"
import {
  LOCAL_SUBMIT_PORT,
  parseSmtpSubmitConfig,
  resolveLocalSubmitHost,
} from "./lib/submit-config"
import type { SmtpAuthValue, SmtpOutboundMail } from "./schema"

const createTransport = (auth: SmtpAuthValue, from: string) => {
  const localHost = resolveLocalSubmitHost(
    parseSmtpSubmitConfig(process.env),
    from,
  )
  if (localHost) {
    // Loopback hop: Exim's certificate names mail.gkamion.ru, not 127.0.0.1.
    return nodemailer.createTransport({
      host: localHost,
      port: LOCAL_SUBMIT_PORT,
      secure: false,
      ignoreTLS: true,
    })
  }
  return nodemailer.createTransport({
    host: auth.host,
    port: auth.port,
    secure: auth.port === 465,
    auth: { user: auth.username, pass: auth.password },
  })
}

export const sendMail = async (
  props: SmtpOutboundMail & { ctx: Context<SmtpAuthValue> },
): Promise<{ messageId: string }> => {
  const { ctx, ...mail } = props
  const transporter = createTransport(ctx.auth, mail.from)

  const info = await transporter.sendMail({
    from: mail.from,
    to: mail.to,
    subject: mail.subject,
    html: mail.html,
    ...(mail.text ? { text: mail.text } : {}),
    ...(mail.inReplyTo ? { inReplyTo: mail.inReplyTo } : {}),
    ...(mail.references ? { references: mail.references } : {}),
  })
  return {
    messageId: info.messageId || `<${createId()}@chatbotx.local>`,
  }
}
```

- [ ] **Step 4: Run the new and the existing send tests**

Run: `cd integrations/smtp && nice -n 19 pnpm exec vitest run __tests__/send-mail.test.ts __tests__/outgoing.test.ts --maxWorkers=1`  
Expected: PASS for both files (`outgoing.test.ts` must stay green: it runs with no `SMTP_SUBMIT_*` set).

- [ ] **Step 5: Lint the touched files**

Run: `nice -n 19 pnpm exec biome check --write integrations/smtp/src/actions.ts integrations/smtp/__tests__/send-mail.test.ts`  
Expected: no remaining errors.

- [ ] **Step 6: Commit**

```bash
git add integrations/smtp/src/actions.ts integrations/smtp/__tests__/send-mail.test.ts
git commit -m "feat(smtp): submit allow-listed sender domains via local exim"
```

---

### Task 3: Validate the config at worker startup

**Role:** Coder (Haiku 5.5).

**Files:**
- Modify: `apps/worker/src/env.ts` (import at top; two keys inside `server`; validation after `createEnv`)
- Test: `apps/worker/__tests__/smtp-submit-env.test.ts`

**Interfaces:**
- Consumes (Task 1): `parseSmtpSubmitConfig` from `@chatbotx.io/integration-smtp/submit-config` (worker already depends on `@chatbotx.io/integration-smtp`; no install needed).
- Produces: `env.SMTP_SUBMIT_HOST?: string`, `env.SMTP_SUBMIT_DOMAINS?: string`; importing `apps/worker/src/env.ts` throws on invalid config unless `SKIP_ENV_CHECK === "true"`.

- [ ] **Step 1: Write the failing test** — create `apps/worker/__tests__/smtp-submit-env.test.ts`:

```ts
import { afterEach, describe, expect, test, vi } from "vitest"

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
    [{ SMTP_SUBMIT_HOST: "mail.gkamion.ru", SMTP_SUBMIT_DOMAINS: "gkamion.ru" }],
    [{ SMTP_SUBMIT_HOST: "127.0.0.1" }],
  ])("refuses to start with %o", async (vars) => {
    await expect(loadEnv(vars)).rejects.toThrow(/SMTP_SUBMIT_/)
  })

  test("skips the check when SKIP_ENV_CHECK is true", async () => {
    await expect(
      loadEnv({ SKIP_ENV_CHECK: "true", SMTP_SUBMIT_HOST: "::1" }),
    ).resolves.toBeDefined()
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd apps/worker && nice -n 19 pnpm exec vitest run __tests__/smtp-submit-env.test.ts --maxWorkers=1`  
Expected: FAIL — "accepts loopback…" gets `undefined` for `env.SMTP_SUBMIT_HOST`; "refuses to start…" resolves instead of rejecting.

- [ ] **Step 3: Write the implementation** — edit `apps/worker/src/env.ts`:

Add the import after the existing imports:

```ts
import { parseSmtpSubmitConfig } from "@chatbotx.io/integration-smtp/submit-config"
```

Add these keys at the end of the `server` object, right after `PROFILE_SNAPSHOT_JOBS_PER_SECOND`:

```ts
    // Local Exim submit for SMTP channels; only 127.0.0.1 is relayed
    // unauthenticated. Cross-field rules are checked right after createEnv.
    SMTP_SUBMIT_HOST: z.string().optional(),
    // Comma-separated sender domains sent via SMTP_SUBMIT_HOST, e.g. gkamion.ru.
    SMTP_SUBMIT_DOMAINS: z.string().optional(),
```

Add after the closing `})` of `createEnv(...)` at the end of the file:

```ts

if (process.env.SKIP_ENV_CHECK !== "true") {
  parseSmtpSubmitConfig(env)
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd apps/worker && nice -n 19 pnpm exec vitest run __tests__/smtp-submit-env.test.ts --maxWorkers=1`  
Expected: PASS.

- [ ] **Step 5: Lint the touched files**

Run: `nice -n 19 pnpm exec biome check --write apps/worker/src/env.ts apps/worker/__tests__/smtp-submit-env.test.ts`  
Expected: no remaining errors.

- [ ] **Step 6: Commit**

```bash
git add apps/worker/src/env.ts apps/worker/__tests__/smtp-submit-env.test.ts
git commit -m "feat(worker): validate local smtp submit env at startup"
```

---

### Task 4: Run the new tests on GitHub

**Role:** Coder (Haiku 5.5) edits the workflow; the orchestrator pushes and dispatches.

**Files:**
- Modify: `.github/workflows/gkamion-checks.yml`

**Interfaces:**
- Consumes: test files from Tasks 1–3.
- Produces: a green `GKamion checks` run on `feat/local-smtp-submit` (tests + `Types` job, i.e. type checks the VPS must not run).

- [ ] **Step 1: Add an smtp test step** — in `.github/workflows/gkamion-checks.yml`, directly after the step

```yaml
      - working-directory: packages/encryption
        run: pnpm exec vitest run __tests__/media-token.test.ts
```

insert:

```yaml

      - working-directory: integrations/smtp
        run: >-
          pnpm exec vitest run
          __tests__/submit-config.test.ts
          __tests__/send-mail.test.ts
          __tests__/outgoing.test.ts
```

- [ ] **Step 2: Add the worker env test** — in the last `apps/worker` step of the same job, append a line after `__tests__/external-request-handler.test.ts`:

```yaml
          __tests__/smtp-submit-env.test.ts
```

- [ ] **Step 3: Commit**

```bash
git add .github/workflows/gkamion-checks.yml
git commit -m "ci(gkamion): run local smtp submit tests"
```

- [ ] **Step 4 (orchestrator, only after the Review stage is closed): Push and dispatch the checks** — runs on GitHub, not on the VPS:

```bash
git push -u origin feat/local-smtp-submit
gh workflow run gkamion-checks.yml --ref feat/local-smtp-submit
sleep 5 && gh run list --workflow gkamion-checks.yml --branch feat/local-smtp-submit --limit 1
gh run watch <run-id> --exit-status
```

Expected: all jobs green, including `Types`. On failure: `gh run view <run-id> --log-failed`, pass only the failing test/type error to the coder.

---

### Review stage (after Tasks 1–4, before the tester)

**Role:** Reviewer (DeepSeek V4.1 Flash). Read-only, runs no commands except `git diff`.

- [ ] **Step 1:** Review `git diff feat/reply-channel-dropdown...feat/local-smtp-submit -- integrations/smtp apps/worker .github/workflows/gkamion-checks.yml` against this checklist:
  - Only `127.0.0.1` is accepted; `::1`, `localhost`, other hosts throw with the variable name in the message.
  - Allow-list matching is exact on the domain (`sub.gkamion.ru` must not match `gkamion.ru`); case-insensitive; display-name `From` works.
  - Local transport has no `auth` key at all, `secure: false`, `ignoreTLS: true`, port `25`.
  - Unset env keeps the old transport byte-for-byte (`secure: auth.port === 465`, `auth: { user, pass }`).
  - Invalid config throws a plain `Error` before `createTransport` is called; no fallback to `auth.host`.
  - No dynamic `import()` in source; no `console`; no new dependency; no `.env*` staged.
  - Worker validation skipped only when `SKIP_ENV_CHECK === "true"`.
  - Password is never logged or included in an error message.
- [ ] **Step 2:** Also run the `invariant-guard` project subagent on the same diff (AGENTS.md requirement after edits under `apps/`/`integrations/`).
- [ ] **Step 3:** Findings go back to the coder as a short list (file:line + problem). Re-review after fixes. Max 3 rounds.

---

### Test stage

**Role:** Tester (Gemini 3.8 Flash). Follow the "Production host" rules: check load first, one command at a time, `--maxWorkers=1`, `nice -n 19`.

- [ ] **Step 1: Load check**

Run: `uptime && free -g`  
Expected: 1-minute load < 4.0 and "available" ≥ 3. Otherwise wait 5 minutes and re-check.

- [ ] **Step 2: smtp targeted tests**

Run: `cd integrations/smtp && nice -n 19 pnpm exec vitest run __tests__/submit-config.test.ts __tests__/send-mail.test.ts __tests__/outgoing.test.ts __tests__/message.test.ts --maxWorkers=1`  
Expected: all PASS.

- [ ] **Step 3: worker targeted tests** (after Step 2 finishes)

Run: `cd apps/worker && nice -n 19 pnpm exec vitest run __tests__/smtp-submit-env.test.ts __tests__/integration-worker-boot.test.ts --maxWorkers=1`  
Expected: all PASS (`integration-worker-boot` confirms the worker still boots with the env change).

- [ ] **Step 4: GitHub run** — confirm the `GKamion checks` run from Task 4 Step 4 is green (`gh run view <run-id>`). Type errors are only checked there.

- [ ] **Step 5:** Report to the orchestrator: list of test files and pass/fail; for failures only the test name and assertion message.

---

### Validation stage

**Role:** Validator (Claude Sonnet 5.5). Read-only.

- [ ] **Step 1:** Compare the branch diff with the spec sections "Design §1", "Testing", "Out of scope". Confirm: every table row of "Validation & routing behavior" has a test; `verifySmtpConnection`, IMAP, DB schema and UI are untouched; no change outside the File Structure table.
- [ ] **Step 2:** Short report: what is done, which tests passed (VPS targeted + GitHub run id), any gap. Code tasks stop here; Tasks 5–9 wait for the owner.

---

### Task 5: Exim and DNS on the server — OWNER GATE

**Role:** Orchestrator only, after the owner explicitly says to apply the Exim changes. Subagents never run this task.

**Files (server, not in repo):** `/etc/exim4/exim4.conf.template`

Verified facts for this task: template lines today — `21: daemon_smtp_ports = 25 : 465 : 587`, `52: domainlist local_domains = lsearch;EXIM_DOMAINS`, `56: domainlist relay_to_domains = lsearch;EXIM_DOMAINS`, `66: primary_hostname = mail.gkamion.ru`; no `local_interfaces` or `smtp_accept_max` line; the host has no global IPv6 (so SPF `ip4:` covers all outbound delivery); `remote_smtp` signs DKIM with selector `vps`.

- [ ] **Step 1: Owner DNS/PTR work (owner does this, orchestrator verifies)**
  - Create `A relay.gkamion.ru → 78.17.117.235` at the `gkamion.ru` DNS host.
  - Ask the VPS provider to set PTR of `78.17.117.235` to `relay.gkamion.ru`.
  - Verify: `dig +short A relay.gkamion.ru` → `78.17.117.235`; `dig +short -x 78.17.117.235` → `relay.gkamion.ru.`. Continue to Step 2 only when both match.

- [ ] **Step 2: Back up the template**

```bash
cp -a /etc/exim4/exim4.conf.template /etc/exim4/exim4.conf.template.bak-20261202-local-submit
```

- [ ] **Step 3: Edit the template** (StrReplace on the file, one change each):
  - Replace `daemon_smtp_ports = 25 : 465 : 587` with:
    ```text
    daemon_smtp_ports = 25 : 465 : 587
    local_interfaces = <; 127.0.0.1 ; ::1
    smtp_accept_max = 100
    ```
  - Replace `domainlist local_domains = lsearch;EXIM_DOMAINS` with `domainlist local_domains =`
  - Replace `domainlist relay_to_domains = lsearch;EXIM_DOMAINS` with `domainlist relay_to_domains =`
  - Replace `primary_hostname = mail.gkamion.ru` with `primary_hostname = relay.gkamion.ru`

- [ ] **Step 4: Validate the config before restarting**

```bash
update-exim4.conf && exim4 -C /var/lib/exim4/config.autogenerated -bV >/dev/null && echo CONFIG_OK
```

Expected: `CONFIG_OK`. If not: restore the backup (`cp -a /etc/exim4/exim4.conf.template.bak-20261202-local-submit /etc/exim4/exim4.conf.template && update-exim4.conf`) and stop.

- [ ] **Step 5: Restart and verify**

```bash
systemctl restart exim4 && systemctl is-active exim4
ss -ltnp | grep exim
exim4 -bP local_interfaces smtp_accept_max primary_hostname local_domains relay_to_domains
exim4 -bt sales@gkamion.ru
exim4 -bt s.barinov@gkamion.ru
```

Expected: `active`; listeners only on `127.0.0.1` and `[::1]` (ports 25/465/587); printed values match Step 3; both `-bt` results show `router = dnslookup, transport = remote_smtp` and `host mail.gkamion.ru [185.240.102.249]`.

- [ ] **Step 6: Report** the outputs to the owner. Rollback for this task: restore the backup, `update-exim4.conf && systemctl restart exim4`.

---

### Task 6: Server smoke test — OWNER GATE

**Role:** Orchestrator, after Task 5 and after the owner provides one Mail.ru and one Gmail test mailbox.

- [ ] **Step 1: Send four test letters from the host to local Exim** (2 senders × 2 recipients; replace the two addresses with the owner's test mailboxes):

```bash
python3 - "owner-test@mail.ru" "owner-test@gmail.com" <<'PY'
import smtplib
import sys
from email.headerregistry import Address
from email.message import EmailMessage
from email.utils import formatdate, make_msgid

senders = [
    ('Автозапчасти "GKamion"', "sales", "gkamion.ru"),
    ("Баринов Станислав", "s.barinov", "gkamion.ru"),
]
with smtplib.SMTP("127.0.0.1", 25, local_hostname="localhost", timeout=30) as smtp:
    for name, user, domain in senders:
        for rcpt in sys.argv[1:]:
            msg = EmailMessage()
            msg["From"] = Address(name, user, domain)
            msg["To"] = rcpt
            msg["Subject"] = f"ChatbotX local submit test from {user}@{domain}"
            msg["Date"] = formatdate(localtime=True)
            msg["Message-ID"] = make_msgid(domain=domain)
            msg.set_content("Тестовое письмо: проверка отправки через локальный Exim.")
            smtp.send_message(msg)
            print("queued", f"{user}@{domain}", "->", rcpt)
PY
```

Expected: four `queued` lines.

- [ ] **Step 2: Check delivery in the log**

```bash
sleep 60 && grep -E 'ChatbotX local submit test|=> .*(mail\.ru|gmail\.com)' /var/log/exim4/mainlog | tail -20
exim4 -bp | head
```

Expected: `=>` lines for all four messages; empty queue (`exim4 -bp` prints nothing).

- [ ] **Step 3: Owner checks headers** in both mailboxes ("Show original"/"Служебные заголовки"): `spf=pass`, `dkim=pass` with `d=gkamion.ru` `s=vps`; letters in Inbox, not Spam.

- [ ] **Step 4: Owner registers deliverability monitoring:** `gkamion.ru` in Mail.ru Postmaster and Google Postmaster Tools.

Gate: continue to Task 7 only if Steps 2–3 pass. If a letter is in Spam or SPF/DKIM fail, stop and analyze before touching the worker.

---

### Task 7: Build and pin the worker image

**Role:** Orchestrator. The image is built on GitHub (the VPS must not run `docker build`).

**Files:**
- Modify: `deploy/gkamion/docker-compose.prod.yml` (worker `image:` line, currently `ghcr.io/blackshaytan/chatbotx-gkamion-worker:c3cbb0bca23acd54150fcb3bdc99ef7510baced9`)

- [ ] **Step 1: Build the worker image from the branch head**

```bash
git push origin feat/local-smtp-submit
SHA=$(git rev-parse HEAD) && echo "$SHA"
gh workflow run gkamion-images.yml --ref feat/local-smtp-submit -f services=worker
sleep 5 && gh run list --workflow gkamion-images.yml --branch feat/local-smtp-submit --limit 1
gh run watch <run-id> --exit-status
```

Expected: `Types` and `Build worker` green; image `ghcr.io/blackshaytan/chatbotx-gkamion-worker:<SHA>` pushed.

- [ ] **Step 2: Pin it** — in `deploy/gkamion/docker-compose.prod.yml` replace the worker image tag `c3cbb0bca23acd54150fcb3bdc99ef7510baced9` with `<SHA>` from Step 1.

- [ ] **Step 3: Commit and push**

```bash
git add deploy/gkamion/docker-compose.prod.yml
git commit -m "chore(deploy): pin worker image for local smtp submit"
git push origin feat/local-smtp-submit
```

---

### Task 8: Deploy with local submit OFF — OWNER GATE

**Role:** Orchestrator, at the owner's command. No traffic change: `SMTP_SUBMIT_HOST` stays unset.

- [ ] **Step 1: Confirm the variables are absent** (names only, never print values):

```bash
grep -c '^SMTP_SUBMIT' /GKamion/chatbotX/.env /GKamion/chatbotX/.env.prod
```

Expected: `0` for both files.

- [ ] **Step 2: Recreate only the worker**

```bash
/GKamion/chatbotX/deploy/gkamion/up.sh worker
```

- [ ] **Step 3: Verify**

```bash
docker inspect chatbotx-prod-worker-1 --format '{{.Config.Image}}'
docker logs --since 5m chatbotx-prod-worker-1 2>&1 | grep -iE 'SMTP_SUBMIT|invalid environment|error' | tail -20
```

Expected: image tag `<SHA>`; no env errors. Send one chat reply from the GKamion channel; it still goes via AdminVPS (`mainlog` on this host shows nothing new for it).

---

### Task 9: Enable local submit — OWNER GATE

**Role:** Orchestrator only after the owner's direct command to edit `.env.prod` (repo rule: hidden files only by direct command), or the owner edits it.

- [ ] **Step 1: Add to `/GKamion/chatbotX/.env.prod`:**

```text
SMTP_SUBMIT_HOST=127.0.0.1
SMTP_SUBMIT_DOMAINS=gkamion.ru
```

- [ ] **Step 2: Recreate the worker**

```bash
/GKamion/chatbotX/deploy/gkamion/up.sh worker
docker logs --since 2m chatbotx-prod-worker-1 2>&1 | grep -iE 'SMTP_SUBMIT|invalid environment' | tail
```

Expected: no output from the grep (config accepted).

- [ ] **Step 3: Live check** — the owner sends one chat reply from each channel (GKamion `sales@`, b2b `s.barinov@`) to a test contact. Orchestrator:

```bash
grep -E '<= .*\[127\.0\.0\.1\]|=> ' /var/log/exim4/mainlog | tail -20
```

Expected: `<=` from `[127.0.0.1]` with `F=<sales@gkamion.ru>` / `F=<s.barinov@gkamion.ru>` and matching `=>` lines. The owner replies from the test mailbox; the reply appears in the same ChatbotX conversation (IMAP from AdminVPS).

- [ ] **Step 4: Watch for a day** — count failures per day (low-cost grep, no heavy queries):

```bash
grep -c ' \*\* ' /var/log/exim4/mainlog
grep -c 'too many connections' /var/log/exim4/mainlog
exim4 -bpc
```

Expected: no new `**` (hard bounce) for normal recipients; queue count near 0. In ChatbotX the "421 Too many concurrent SMTP connections" errors stop for `gkamion.ru` channels.

- [ ] **Step 5: Rollback (if needed)** — remove both lines from `.env.prod`, run `/GKamion/chatbotX/deploy/gkamion/up.sh worker`. Exim changes from Task 5 can stay.

- [ ] **Step 6: Close out** — after the owner confirms, fast-forward the production branch: `git checkout feat/reply-channel-dropdown && git merge --ff-only feat/local-smtp-submit && git push origin feat/reply-channel-dropdown`. After FastPanel updates, re-run `exim4 -bP local_interfaces local_domains primary_hostname` and restore from the backup if values reverted.
