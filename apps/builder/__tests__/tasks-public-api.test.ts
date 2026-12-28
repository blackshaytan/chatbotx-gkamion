import { beforeEach, describe, expect, test, vi } from "vitest"
import {
  completeTaskPublicRequest,
  correctTaskResultRequest,
  queueTasksPublicRequest,
  updateTaskPublicRequest,
} from "@/features/tasks/schema/public"

type RouteConfig = {
  method: string
  path: string
  successStatus?: number
  spec?: unknown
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

const { publishTaskChanged, publishTaskCommentsAndTaskChanged } = vi.hoisted(
  () => ({
    publishTaskChanged: vi.fn(),
    publishTaskCommentsAndTaskChanged: vi.fn(),
  }),
)

vi.mock("@/features/tasks/lib/task-realtime", () => ({
  publishTaskChanged,
  publishTaskCommentsAndTaskChanged,
}))

vi.mock("@/features/tasks/lib/attachment-url", () => ({
  withCommentAttachmentUrls: vi.fn(
    async (_ws: string, data: unknown[]) => data,
  ),
  withSingleCommentAttachmentUrls: vi.fn(
    async (_ws: string, data: unknown) => data,
  ),
}))

const taskService = {
  queue: vi.fn(),
  list: vi.fn(),
  count: vi.fn(),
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
}
const resolveTenantSettings = vi.fn(async () => ({
  appUrl: "https://app.test",
}))
vi.mock("@chatbotx.io/business/task/callback", () => ({
  callbackTaskService: { create: vi.fn(), relinkContacts: vi.fn() },
}))
vi.mock("@chatbotx.io/business", () => ({
  taskService,
  resolveTenantSettings,
  onNotificationsCreated: vi.fn(),
  sendToWorkspaceMember: vi.fn(),
  taskControlService: {
    resolveApiAccess: vi.fn(async () => ({ personal: false })),
  },
  taskControlQuery: {},
  taskRequestService: {},
  taskForbiddenException: () => new Error("forbidden"),
}))

await import("@/features/tasks/api/public")

const scopeAtImport = workspaceTokenAuthAPIForScope.mock.calls[0]?.[0]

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

test("every procedure sits under the tasks scope", () => {
  expect(scopeAtImport).toBe("tasks")
})

describe("registered operations", () => {
  test.each([
    ["GET", "/v1/tasks"],
    ["GET", "/v1/tasks/count"],
    ["GET", "/v1/tasks/queue"],
    ["POST", "/v1/tasks"],
    ["POST", "/v1/tasks/callback"],
    ["POST", "/v1/tasks/callback/relink"],
    ["GET", "/v1/tasks/{id}"],
    ["PATCH", "/v1/tasks/{id}"],
    ["POST", "/v1/tasks/{id}/complete"],
    ["POST", "/v1/tasks/{id}/take"],
    ["DELETE", "/v1/tasks/{id}"],
    ["POST", "/v1/tasks/{id}/watchers"],
    ["DELETE", "/v1/tasks/{id}/watchers/{userId}"],
    ["GET", "/v1/tasks/{id}/comments"],
    ["POST", "/v1/tasks/{id}/comments"],
    ["PATCH", "/v1/tasks/{id}/comments/{commentId}"],
    ["DELETE", "/v1/tasks/{id}/comments/{commentId}"],
    ["POST", "/v1/tasks/{id}/attachments"],
    ["POST", "/v1/tasks/{id}/results/{messageId}/corrections"],
  ])("%s %s", (method, path) => {
    expect(procedureFor(method, path)).toBeDefined()
  })

  test("creates answer 201, deletes 204, list and create are default MCP tools", () => {
    expect(procedureFor("POST", "/v1/tasks").route.successStatus).toBe(201)
    expect(
      procedureFor("POST", "/v1/tasks/{id}/comments").route.successStatus,
    ).toBe(201)
    expect(procedureFor("DELETE", "/v1/tasks/{id}").route.successStatus).toBe(
      204,
    )
    expect(
      procedureFor("DELETE", "/v1/tasks/{id}/watchers/{userId}").route
        .successStatus,
    ).toBe(204)
    expect(procedureFor("GET", "/v1/tasks").route.spec).toBeTypeOf("function")
    expect(procedureFor("GET", "/v1/tasks/count").route.spec).toBeUndefined()
    expect(procedureFor("POST", "/v1/tasks").route.spec).toBeTypeOf("function")
  })

  test("count and queue routes are registered before get so they are not captured by {id}", () => {
    const countIndex = capturedProcedures.findIndex(
      (procedure) =>
        procedure.route.method === "GET" &&
        procedure.route.path === "/v1/tasks/count",
    )
    const queueIndex = capturedProcedures.findIndex(
      (procedure) =>
        procedure.route.method === "GET" &&
        procedure.route.path === "/v1/tasks/queue",
    )
    const getIndex = capturedProcedures.findIndex(
      (procedure) =>
        procedure.route.method === "GET" &&
        procedure.route.path === "/v1/tasks/{id}",
    )
    expect(countIndex).toBeGreaterThanOrEqual(0)
    expect(queueIndex).toBeGreaterThanOrEqual(0)
    expect(getIndex).toBeGreaterThan(countIndex)
    expect(getIndex).toBeGreaterThan(queueIndex)
  })
})

describe("handlers", () => {
  test("queue forwards the first page time when loading another page", async () => {
    const asOf = "2026-10-23T23:50:00.000Z"
    const input = queueTasksPublicRequest.parse({
      bucket: "today",
      page: "2",
      asOf,
    })
    taskService.queue.mockResolvedValueOnce({
      asOf: new Date(asOf),
      groups: [],
    })
    await call("GET", "/v1/tasks/queue", input)
    expect(taskService.queue).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      bucket: "today",
      page: 2,
      perPage: 50,
      asOf,
    })
  })

  test("queue forwards filter, attaches task urls with single tenant settings call, and excludes session fields", async () => {
    taskService.queue.mockResolvedValue({
      asOf: new Date(),
      timezone: "UTC",
      tomorrowStart: new Date(),
      nextDayStart: new Date(),
      groups: [
        {
          bucket: "overdue",
          data: [{ id: "t-1", workspaceId: "ws-1" }],
          total: 1,
          page: 1,
          pageCount: 1,
        },
        {
          bucket: "today",
          data: [{ id: "t-2", workspaceId: "ws-1" }],
          total: 1,
          page: 1,
          pageCount: 1,
        },
      ],
    })
    const res = (await call("GET", "/v1/tasks/queue", {
      perPage: 10,
      page: 1,
    })) as {
      groups: { data: { url: string }[] }[]
    }
    expect(taskService.queue).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      page: 1,
      perPage: 10,
    })
    expect(resolveTenantSettings).toHaveBeenCalledTimes(1)
    expect(res.groups[0]?.data[0]?.url).toBe(
      "https://app.test/space/ws-1/tasks/t-1",
    )
    expect(res.groups[1]?.data[0]?.url).toBe(
      "https://app.test/space/ws-1/tasks/t-2",
    )
  })
  test("create acts as the token and maps assignee and links", async () => {
    taskService.create.mockResolvedValue({ id: "t-1", workspaceId: "ws-1" })
    const created = (await call("POST", "/v1/tasks", {
      title: "Проверить наличие",
      assigneeTeamId: "team-1",
      conversationId: "conv-1",
      messageId: "m-1",
    })) as { url: string }
    expect(created.url).toBe("https://app.test/space/ws-1/tasks/t-1")
    expect(taskService.create).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      actor: { kind: "api", label: "Hermes", tokenId: "token-1" },
      title: "Проверить наличие",
      description: undefined,
      priority: undefined,
      dueAt: undefined,
      remindAt: undefined,
      assignee: { type: "team", teamId: "team-1" },
      watcherUserIds: undefined,
      targets: {
        contactId: undefined,
        conversationId: "conv-1",
        messageId: "m-1",
      },
    })
  })

  test("create without an assignee is a validation error", async () => {
    await expect(call("POST", "/v1/tasks", { title: "x" })).rejects.toThrow(
      "Set assigneeUserId or assigneeTeamId",
    )
    await expect(
      call("POST", "/v1/tasks", {
        title: "x",
        assigneeUserId: "u-1",
        assigneeTeamId: "t-1",
      }),
    ).rejects.toThrow("Set only one of assigneeUserId or assigneeTeamId")
  })

  test("list is scoped to the token's workspace and never member-scoped", async () => {
    taskService.list.mockResolvedValue({ data: [], pageCount: 0 })
    await call("GET", "/v1/tasks", { page: 1, perPage: 50, status: "open" })
    expect(taskService.list).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      page: 1,
      perPage: 50,
      status: "open",
    })
  })

  test("list adds task url from tenant settings", async () => {
    taskService.list.mockResolvedValue({
      data: [{ id: "t-1", workspaceId: "ws-1" }],
      pageCount: 1,
    })
    const page = (await call("GET", "/v1/tasks", { page: 1, perPage: 50 })) as {
      data: { url: string }[]
    }
    expect(page.data[0]?.url).toBe("https://app.test/space/ws-1/tasks/t-1")
  })

  test("list forwards teamMemberUserId filter", async () => {
    taskService.list.mockResolvedValue({ data: [], pageCount: 0 })
    await call("GET", "/v1/tasks", {
      page: 1,
      perPage: 50,
      teamMemberUserId: "u-7",
    })
    expect(taskService.list).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      page: 1,
      perPage: 50,
      teamMemberUserId: "u-7",
    })
  })

  test("count applies filters on the workspace", async () => {
    taskService.count.mockResolvedValue({ total: 3 })
    await call("GET", "/v1/tasks/count", { status: "open", due: "overdue" })
    expect(taskService.count).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      status: "open",
      due: "overdue",
    })
  })

  test("take uses request userId and api token actor and publishes realtime", async () => {
    taskService.take.mockResolvedValue({ id: "t-1" })
    await call("POST", "/v1/tasks/{id}/take", { id: "t-1", userId: "u-2" })
    expect(taskService.take).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "t-1",
      userId: "u-2",
      actor: { kind: "api", label: "Hermes", tokenId: "token-1" },
    })
    expect(publishTaskCommentsAndTaskChanged).toHaveBeenCalledWith(
      "ws-1",
      "t-1",
    )
  })

  test("take does not publish realtime when service fails", async () => {
    taskService.take.mockRejectedValue(new Error("Take failed"))
    await expect(
      call("POST", "/v1/tasks/{id}/take", { id: "t-1", userId: "u-2" }),
    ).rejects.toThrow("Take failed")
    expect(publishTaskCommentsAndTaskChanged).not.toHaveBeenCalled()
  })

  test("update passes only the given fields, separates reason from patch, and publishes realtime", async () => {
    taskService.update.mockResolvedValue({ id: "t-1", workspaceId: "ws-1" })
    await call("PATCH", "/v1/tasks/{id}", {
      id: "t-1",
      status: "in_progress",
      dueAt: null,
      reason: "Срочный перенос",
    })
    expect(taskService.update).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "t-1",
      actor: { kind: "api", label: "Hermes", tokenId: "token-1" },
      patch: { status: "in_progress", dueAt: null },
      reason: "Срочный перенос",
    })
    expect(publishTaskCommentsAndTaskChanged).toHaveBeenCalledWith(
      "ws-1",
      "t-1",
    )
  })

  test("update does not publish realtime when service fails", async () => {
    taskService.update.mockRejectedValue(new Error("Update failed"))
    await expect(
      call("PATCH", "/v1/tasks/{id}", {
        id: "t-1",
        status: "in_progress",
      }),
    ).rejects.toThrow("Update failed")
    expect(publishTaskCommentsAndTaskChanged).not.toHaveBeenCalled()
  })

  test("complete marks task done with optional result and publishes realtime", async () => {
    taskService.complete.mockResolvedValue({ id: "t-1", workspaceId: "ws-1" })
    await call("POST", "/v1/tasks/{id}/complete", {
      id: "t-1",
      result: "Готово",
    })
    expect(taskService.complete).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "t-1",
      actor: { kind: "api", label: "Hermes", tokenId: "token-1" },
      result: "Готово",
    })
    expect(publishTaskCommentsAndTaskChanged).toHaveBeenCalledWith(
      "ws-1",
      "t-1",
    )
  })

  test("complete does not publish realtime when service fails", async () => {
    taskService.complete.mockRejectedValue(new Error("Complete failed"))
    await expect(
      call("POST", "/v1/tasks/{id}/complete", { id: "t-1" }),
    ).rejects.toThrow("Complete failed")
    expect(publishTaskCommentsAndTaskChanged).not.toHaveBeenCalled()
  })

  test("correctResult calls taskService.correctResult, publishes realtime, and returns task comment event", async () => {
    const commentEvent = {
      id: "m-2",
      kind: "system",
      systemEvent: {
        type: "result",
        correctionOf: "m-1",
        from: null,
        to: null,
        byUserId: null,
      },
      text: "Исправленный результат",
      attachments: [],
    }
    taskService.correctResult.mockResolvedValue(commentEvent)
    const res = await call(
      "POST",
      "/v1/tasks/{id}/results/{messageId}/corrections",
      {
        id: "t-1",
        messageId: "m-1",
        result: "Исправленный результат",
      },
    )
    expect(taskService.correctResult).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "t-1",
      messageId: "m-1",
      result: "Исправленный результат",
      actor: { kind: "api", label: "Hermes", tokenId: "token-1" },
    })
    expect(publishTaskCommentsAndTaskChanged).toHaveBeenCalledWith(
      "ws-1",
      "t-1",
    )
    expect(res).toEqual(commentEvent)
  })

  test("correctResult does not publish realtime when service fails", async () => {
    taskService.correctResult.mockRejectedValue(new Error("Correction failed"))
    await expect(
      call("POST", "/v1/tasks/{id}/results/{messageId}/corrections", {
        id: "t-1",
        messageId: "m-1",
        result: "Исправленный результат",
      }),
    ).rejects.toThrow("Correction failed")
    expect(publishTaskCommentsAndTaskChanged).not.toHaveBeenCalled()
  })

  test("comments are written as the token", async () => {
    taskService.addComment.mockResolvedValue({ id: "m-1", attachments: [] })
    await call("POST", "/v1/tasks/{id}/comments", {
      id: "t-1",
      text: "Нет на складе",
    })
    expect(taskService.addComment).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "t-1",
      text: "Нет на складе",
      attachments: undefined,
      actor: { kind: "api", label: "Hermes", tokenId: "token-1" },
    })
    expect(publishTaskCommentsAndTaskChanged).toHaveBeenCalledWith(
      "ws-1",
      "t-1",
    )
  })
})

describe("validation", () => {
  test("completeTaskPublicRequest validates result and allows omitting it", () => {
    expect(completeTaskPublicRequest.safeParse({ id: "1" }).success).toBe(true)
    expect(
      completeTaskPublicRequest.safeParse({ id: "1", result: " " }).success,
    ).toBe(false)
    expect(
      completeTaskPublicRequest.safeParse({
        id: "1",
        result: "Выполнено",
      }).success,
    ).toBe(true)
  })

  test("correctTaskResultRequest requires id, messageId, and non-empty result", () => {
    expect(
      correctTaskResultRequest.safeParse({
        id: "1",
        messageId: "2",
        result: "Исправлено",
      }).success,
    ).toBe(true)
    expect(
      correctTaskResultRequest.safeParse({ id: "1", messageId: "2" }).success,
    ).toBe(false)
    expect(
      correctTaskResultRequest.safeParse({
        id: "1",
        messageId: "2",
        result: " ",
      }).success,
    ).toBe(false)
  })

  test("updateTaskPublicRequest accepts reason", () => {
    expect(
      updateTaskPublicRequest.safeParse({
        id: "1",
        reason: "Перенос срока",
      }).success,
    ).toBe(true)
  })
})
