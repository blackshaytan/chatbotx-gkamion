import { beforeEach, describe, expect, test, vi } from "vitest"
import {
  createCallbackTaskPublicRequest,
  relinkCallbackContactsPublicRequest,
  taskPublicResource,
} from "@/features/tasks/schema/public"

type RouteConfig = {
  method: string
  path: string
  successStatus?: number
}
type CapturedProcedure = {
  route: RouteConfig
  handler?: (...args: never[]) => unknown
}

const { workspaceTokenAuthAPIForScope, capturedProcedures } = vi.hoisted(() => {
  const capturedProcedures: CapturedProcedure[] = []
  const makeProcedure = (route: RouteConfig) => {
    const record: CapturedProcedure = { route }
    capturedProcedures.push(record)
    const chain = {
      input: vi.fn(() => chain),
      output: vi.fn(() => chain),
      errors: vi.fn(() => chain),
      handler: vi.fn((fn: CapturedProcedure["handler"]) => {
        record.handler = fn
        return { handler: fn }
      }),
    }
    return chain
  }
  const api = { route: vi.fn((config: RouteConfig) => makeProcedure(config)) }
  return {
    workspaceTokenAuthAPIForScope: vi.fn((_scope: string) => api),
    capturedProcedures,
  }
})

vi.mock("@/orpc", () => ({ workspaceTokenAuthAPIForScope }))

const { publishTaskChanged } = vi.hoisted(() => ({
  publishTaskChanged: vi.fn(),
}))
vi.mock("@/features/tasks/lib/task-realtime", () => ({
  publishTaskChanged,
  publishTaskCommentsAndTaskChanged: vi.fn(),
}))

vi.mock("@/features/tasks/lib/attachment-url", () => ({
  withCommentAttachmentUrls: vi.fn(),
  withSingleCommentAttachmentUrls: vi.fn(),
}))

const { createCallback, relinkContacts, resolveApiAccess } = vi.hoisted(() => ({
  createCallback: vi.fn(),
  relinkContacts: vi.fn(),
  resolveApiAccess: vi.fn(),
}))
vi.mock("@chatbotx.io/business/task/callback", () => ({
  callbackTaskService: { create: createCallback, relinkContacts },
}))
vi.mock("@chatbotx.io/business", () => ({
  taskService: {},
  resolveTenantSettings: vi.fn(async () => ({ appUrl: "https://app.test" })),
  onNotificationsCreated: vi.fn(),
  sendToWorkspaceMember: vi.fn(),
  taskControlService: { resolveApiAccess },
  taskControlQuery: {},
  taskRequestService: {},
  taskForbiddenException: () => new Error("forbidden"),
}))

await import("@/features/tasks/api/public")

const scopesAtImport = workspaceTokenAuthAPIForScope.mock.calls.map(
  ([scope]) => scope,
)

const CREATE_PATH = "/v1/tasks/callback"
const RELINK_PATH = "/v1/tasks/callback/relink"

const procedureFor = (path: string) => {
  const found = capturedProcedures.find(
    (procedure) =>
      procedure.route.method === "POST" && procedure.route.path === path,
  )
  if (!found?.handler) {
    throw new Error(`No procedure registered for POST ${path}`)
  }
  return found
}

const call = (path: string, input: object, scopes: string[] | null = null) =>
  (
    procedureFor(path).handler as unknown as (args: {
      context: {
        workspace: { id: string }
        apiToken: { id: string; name: string; scopes: string[] | null }
      }
      input: object
    }) => Promise<unknown>
  )({
    context: {
      workspace: { id: "1" },
      apiToken: { id: "token-1", name: "Queue", scopes },
    },
    input,
  })

const requestedAt = "2026-12-25T07:00:00.000Z"
const payload = {
  externalRequestId: "novofon-callback:1",
  phone: "+70000000001",
  assigneeUserId: "2",
  reason: "max_attempts",
  requestType: "after_hours",
  requestedAt,
  attempts: 3,
}
const input = createCallbackTaskPublicRequest.parse(payload)

const callback = {
  phoneNumber: "+70000000001",
  phoneRaw: "+70000000001",
  reason: "max_attempts",
  requestType: "after_hours",
  requestedAt: new Date(requestedAt),
  attempts: 3,
}
const task = { id: "10", workspaceId: "1", callback }

const personalAccess = {
  personal: true,
  actor: { kind: "user", userId: "3", isOwner: false, tokenId: "token-1" },
  accessScope: { restrictToUserId: "3" },
  principal: { userId: "3" },
}

beforeEach(() => {
  vi.clearAllMocks()
  resolveApiAccess.mockResolvedValue({ personal: false })
  createCallback.mockResolvedValue({ created: true, task })
})

test("both operations sit under the tasks scope, never an any-of list", () => {
  expect(scopesAtImport.every((scope) => scope === "tasks")).toBe(true)
  expect(procedureFor(CREATE_PATH).route.successStatus).toBe(201)
  expect(procedureFor(RELINK_PATH)).toBeDefined()
})

describe("createCallback", () => {
  test.each([
    ["a token without the contacts scope", ["flows"]],
    ["a tasks-only token", ["tasks"]],
    ["a token with no scopes", []],
  ])("is forbidden for %s", async (_name, scopes) => {
    await expect(call(CREATE_PATH, input, scopes)).rejects.toMatchObject({
      code: "FORBIDDEN",
    })
    expect(createCallback).not.toHaveBeenCalled()
  })

  test.each([
    ["null scopes", null],
    ["tasks and contacts", ["tasks", "contacts"]],
  ])("is allowed for %s", async (_name, scopes) => {
    await call(CREATE_PATH, input, scopes)
    expect(createCallback).toHaveBeenCalledTimes(1)
  })

  test("takes the workspace from the token and returns callback and url", async () => {
    const result = (await call(CREATE_PATH, input)) as {
      callback: unknown
      url: string
    }
    expect(createCallback).toHaveBeenCalledWith({
      workspaceId: "1",
      actor: { kind: "api", label: "Queue", tokenId: "token-1" },
      ...payload,
      requestedAt: new Date(requestedAt),
      contactId: undefined,
      conversationId: undefined,
    })
    expect(result.url).toBe("https://app.test/space/1/tasks/10")
    expect(taskPublicResource.shape.callback.parse(result.callback)).toEqual(
      callback,
    )
  })

  test("passes the access scope of a personal token", async () => {
    resolveApiAccess.mockResolvedValue(personalAccess)
    await call(CREATE_PATH, input)
    expect(createCallback).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: personalAccess.actor,
        accessScope: personalAccess.accessScope,
      }),
    )
  })

  test("notifies for a new task only", async () => {
    await call(CREATE_PATH, input)
    expect(publishTaskChanged).toHaveBeenCalledWith("1", "10")

    publishTaskChanged.mockClear()
    createCallback.mockResolvedValue({ created: false, task })
    await call(CREATE_PATH, input)
    expect(publishTaskChanged).not.toHaveBeenCalled()
  })
})

describe("relinkCallbackContacts", () => {
  test("is forbidden for a personal token", async () => {
    resolveApiAccess.mockResolvedValue(personalAccess)
    await expect(call(RELINK_PATH, { dryRun: true })).rejects.toThrow(
      "forbidden",
    )
    expect(relinkContacts).not.toHaveBeenCalled()
  })

  test("relinks the token's workspace and publishes nothing", async () => {
    const summary = {
      dryRun: true,
      total: 1,
      counters: { matched: 1 },
      items: [{ taskId: "10", outcome: "matched" }],
    }
    relinkContacts.mockResolvedValue(summary)
    await expect(call(RELINK_PATH, { dryRun: true })).resolves.toEqual(summary)
    expect(relinkContacts).toHaveBeenCalledWith({
      workspaceId: "1",
      dryRun: true,
    })
    expect(publishTaskChanged).not.toHaveBeenCalled()
  })
})

describe("request schemas", () => {
  test("accepts the queue payload with and without links", () => {
    expect(input.requestedAt).toEqual(new Date(requestedAt))
    expect(
      createCallbackTaskPublicRequest.safeParse({
        ...payload,
        attempts: 0,
        contactId: "4",
        conversationId: "5",
      }).success,
    ).toBe(true)
  })

  test.each([
    ["no external request id", { externalRequestId: " " }],
    ["no phone", { phone: "" }],
    ["unknown request type", { requestType: "other" }],
    ["negative attempts", { attempts: -1 }],
    ["unreadable time", { requestedAt: "not-a-date" }],
  ])("rejects %s", (_name, patch) => {
    expect(
      createCallbackTaskPublicRequest.safeParse({ ...payload, ...patch })
        .success,
    ).toBe(false)
  })

  test("relink requires a boolean dryRun", () => {
    expect(relinkCallbackContactsPublicRequest.safeParse({}).success).toBe(
      false,
    )
    expect(
      relinkCallbackContactsPublicRequest.safeParse({ dryRun: false }).success,
    ).toBe(true)
  })
})
