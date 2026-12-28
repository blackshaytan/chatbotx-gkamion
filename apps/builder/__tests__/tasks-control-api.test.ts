import { beforeEach, describe, expect, test, vi } from "vitest"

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
  return {
    workspaceTokenAuthAPIForScope: vi.fn((_scope: string) => ({
      route: vi.fn((config: RouteConfig) => makeProcedure(config)),
    })),
    capturedProcedures,
  }
})

vi.mock("@/orpc", () => ({ workspaceTokenAuthAPIForScope }))
vi.mock("@/features/tasks/lib/task-realtime", () => ({
  publishTaskChanged: vi.fn(),
  publishTaskCommentsAndTaskChanged: vi.fn(),
}))
vi.mock("@/features/tasks/lib/attachment-url", () => ({
  withCommentAttachmentUrls: vi.fn(
    async (_ws: string, data: unknown[]) => data,
  ),
  withSingleCommentAttachmentUrls: vi.fn(
    async (_ws: string, data: unknown) => data,
  ),
}))

const resolveApiAccess = vi.fn()
const submit = vi.fn()
const summary = vi.fn()
const setGrant = vi.fn()
vi.mock("@chatbotx.io/business/task/callback", () => ({
  callbackTaskService: { create: vi.fn(), relinkContacts: vi.fn() },
}))
vi.mock("@chatbotx.io/business", () => ({
  taskService: {
    list: vi.fn(),
    count: vi.fn(),
    queue: vi.fn(),
    get: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    complete: vi.fn(),
    correctResult: vi.fn(),
    take: vi.fn(),
    delete: vi.fn(),
    addWatcher: vi.fn(),
    removeWatcher: vi.fn(),
    listComments: vi.fn(),
    addComment: vi.fn(),
    updateComment: vi.fn(),
    deleteComment: vi.fn(),
    uploadAttachment: vi.fn(),
  },
  resolveTenantSettings: vi.fn(async () => ({ appUrl: "https://app.test" })),
  onNotificationsCreated: vi.fn(),
  sendToWorkspaceMember: vi.fn(),
  taskControlService: {
    resolveApiAccess,
    listReviewers: vi.fn(async () => [{ userId: "1", name: "Owner" }]),
    setGrant,
    intervene: vi.fn(),
    getSettings: vi.fn(),
    updateSettings: vi.fn(),
  },
  taskControlQuery: {
    summary,
    performance: vi.fn(),
    items: vi.fn(),
    activity: vi.fn(),
  },
  taskRequestService: {
    submit,
    claim: vi.fn(),
    reply: vi.fn(),
    supplement: vi.fn(),
  },
  taskForbiddenException: () => {
    const error = new Error("forbidden") as Error & { httpStatusCode: number }
    error.httpStatusCode = 403
    return error
  },
}))

await import("@/features/tasks/api/public")

const procedureFor = (method: string, path: string) => {
  const found = capturedProcedures.find(
    (procedure) =>
      procedure.route.method === method && procedure.route.path === path,
  )
  if (!found?.handler) {
    throw new Error(`No procedure registered for ${method} ${path}`)
  }
  return found
}

const call = (method: string, path: string, input: object) =>
  (
    procedureFor(method, path).handler as unknown as (args: {
      context: {
        workspace: { id: string }
        apiToken: { id: string; name: string }
      }
      input: object
    }) => Promise<unknown>
  )({
    context: {
      workspace: { id: "ws-1" },
      apiToken: { id: "token-1", name: "Hermes" },
    },
    input,
  })

beforeEach(() => {
  vi.clearAllMocks()
})

describe("task control public API", () => {
  test.each([
    ["GET", "/v1/tasks/reviewers"],
    ["POST", "/v1/tasks/{id}/requests"],
    ["POST", "/v1/tasks/{id}/requests/{requestId}/claim"],
    ["POST", "/v1/tasks/{id}/requests/{requestId}/reply"],
    ["POST", "/v1/tasks/{id}/requests/{requestId}/supplement"],
    ["POST", "/v1/tasks/{id}/interventions"],
    ["GET", "/v1/tasks/control/summary"],
    ["GET", "/v1/tasks/control/performance"],
    ["GET", "/v1/tasks/control/items"],
    ["GET", "/v1/tasks/control/activity"],
    ["GET", "/v1/tasks/control/settings"],
    ["PATCH", "/v1/tasks/control/settings"],
    ["PUT", "/v1/tasks/control/grants/{userId}"],
  ])("%s %s", (method, path) => {
    expect(procedureFor(method, path)).toBeDefined()
  })

  test("static control routes are registered before get", () => {
    const reviewers = capturedProcedures.findIndex(
      (procedure) => procedure.route.path === "/v1/tasks/reviewers",
    )
    const summaryIndex = capturedProcedures.findIndex(
      (procedure) => procedure.route.path === "/v1/tasks/control/summary",
    )
    const getIndex = capturedProcedures.findIndex(
      (procedure) =>
        procedure.route.method === "GET" &&
        procedure.route.path === "/v1/tasks/{id}",
    )
    expect(getIndex).toBeGreaterThan(reviewers)
    expect(getIndex).toBeGreaterThan(summaryIndex)
  })

  test("an unbound token cannot submit a personal request", async () => {
    resolveApiAccess.mockResolvedValue({ personal: false })
    await expect(
      call("POST", "/v1/tasks/{id}/requests", {
        id: "1",
        kind: "review",
        reviewerUserId: "9",
        text: "Проверьте",
      }),
    ).rejects.toMatchObject({ httpStatusCode: 403 })
    expect(submit).not.toHaveBeenCalled()
  })

  test("a bound token submits as the delegated member", async () => {
    resolveApiAccess.mockResolvedValue({
      personal: true,
      principal: {
        workspaceId: "ws-1",
        userId: "7",
        tokenId: "token-1",
        support: false,
      },
    })
    submit.mockResolvedValue({
      task: { id: "1", workspaceId: "ws-1" },
      request: {
        id: "2",
        revision: 1,
        kind: "review",
        phase: "waiting",
        requesterUserId: "7",
        reviewerUserId: "9",
        respondBy: null,
        warningAt: null,
        outcome: null,
      },
    })
    const result = (await call("POST", "/v1/tasks/{id}/requests", {
      id: "1",
      kind: "review",
      reviewerUserId: "9",
      text: "Проверьте",
    })) as { request: { id: string }; task: { url: string } }
    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({
        principal: expect.objectContaining({ userId: "7", tokenId: "token-1" }),
        kind: "review",
      }),
    )
    expect(result.request.id).toBe("2")
    expect(result.task.url).toBe("https://app.test/space/ws-1/tasks/1")
  })

  test("control summary uses the bound principal", async () => {
    resolveApiAccess.mockResolvedValue({
      personal: true,
      principal: {
        workspaceId: "ws-1",
        userId: "1",
        tokenId: "token-1",
        support: false,
      },
    })
    summary.mockResolvedValue({ review: 1 })
    await call("GET", "/v1/tasks/control/summary", {})
    expect(resolveApiAccess).toHaveBeenCalledWith(
      expect.objectContaining({ write: false }),
    )
    expect(summary).toHaveBeenCalledWith(
      expect.objectContaining({
        principal: expect.objectContaining({ userId: "1" }),
      }),
    )
  })
})
