// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

vi.mock("@chatbotx.io/database/client", () => {
  const proxy: unknown = new Proxy(() => proxy, { get: () => proxy })
  return { db: proxy, sql: proxy }
})

type RouteConfig = {
  method: string
  path: string
  successStatus?: number
}
type CapturedProcedure = {
  route: RouteConfig
  handler?: (...args: never[]) => unknown
}

const { authorizedAPI, workspaceAuthorizedMidddleware, capturedProcedures } =
  vi.hoisted(() => {
    const capturedProcedures: CapturedProcedure[] = []
    const makeProcedure = (route: RouteConfig) => {
      const record: CapturedProcedure = { route }
      capturedProcedures.push(record)
      const chain = {
        input: vi.fn(() => chain),
        output: vi.fn(() => chain),
        errors: vi.fn(() => chain),
        use: vi.fn(() => chain),
        handler: vi.fn((fn: CapturedProcedure["handler"]) => {
          record.handler = fn
          return { handler: fn }
        }),
      }
      return chain
    }
    return {
      authorizedAPI: {
        route: vi.fn((config: RouteConfig) => makeProcedure(config)),
      },
      workspaceAuthorizedMidddleware: vi.fn(),
      capturedProcedures,
    }
  })

vi.mock("@/orpc", () => ({ authorizedAPI }))
vi.mock("@/middlewares/auth", () => ({ workspaceAuthorizedMidddleware }))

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

vi.mock("@/features/contacts/permissions", () => ({
  buildContactPermissionScope: ({
    permissions,
    userId,
  }: {
    permissions: Record<string, boolean | undefined>
    userId: string
  }) => {
    if (!(permissions.contacts || permissions.onlyAssignedContacts)) {
      return null
    }
    return {
      canViewEmailAndPhone: false,
      restrictToAssignedUserId: permissions.onlyAssignedContacts
        ? userId
        : undefined,
    }
  },
}))

const taskService = {
  queue: vi.fn(),
  list: vi.fn(),
  count: vi.fn(),
  get: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  complete: vi.fn(),
  take: vi.fn(),
  delete: vi.fn(),
  addWatcher: vi.fn(),
  removeWatcher: vi.fn(),
  listComments: vi.fn(),
  addComment: vi.fn(),
  updateComment: vi.fn(),
  deleteComment: vi.fn(),
  markRead: vi.fn(),
  uploadAttachment: vi.fn(),
}
const resolveTenantSettings = vi.fn(async () => ({
  appUrl: "https://app.test",
}))
vi.mock("@chatbotx.io/business", () => ({
  taskService,
  resolveTenantSettings,
  onNotificationsCreated: vi.fn(),
  sendToWorkspaceMember: vi.fn(),
  canDeleteTask: ({
    actor,
    task,
  }: {
    actor: {
      kind: string
      isOwner?: boolean
      isWorkspaceAdmin?: boolean
      userId?: string
    }
    task: { createdByUserId: string | null }
  }) =>
    actor.kind !== "user" ||
    Boolean(actor.isOwner || actor.isWorkspaceAdmin) ||
    task.createdByUserId === actor.userId,
}))

await import("@/features/tasks/api/private")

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

const sessionContext = {
  user: { id: "member-7" },
  workspace: { ownerId: "owner-1" },
  workspaceMember: {
    permissions: { contacts: true, onlyAssignedContacts: true },
  },
}

const call = (method: string, path: string, input: object) =>
  (
    procedureFor(method, path).handler as unknown as (args: {
      context: typeof sessionContext
      input: object
    }) => Promise<unknown>
  )({
    context: sessionContext,
    input,
  })

beforeEach(() => {
  vi.clearAllMocks()
})

describe("registered operations", () => {
  test.each([
    ["GET", "/workspaces/{workspaceId}/tasks"],
    ["GET", "/workspaces/{workspaceId}/tasks/count"],
    ["GET", "/workspaces/{workspaceId}/tasks/queue"],
    ["GET", "/workspaces/{workspaceId}/tasks/{id}"],
    ["POST", "/workspaces/{workspaceId}/tasks"],
    ["PATCH", "/workspaces/{workspaceId}/tasks/{id}"],
    ["POST", "/workspaces/{workspaceId}/tasks/{id}/complete"],
    ["POST", "/workspaces/{workspaceId}/tasks/{id}/take"],
    ["DELETE", "/workspaces/{workspaceId}/tasks/{id}"],
    ["POST", "/workspaces/{workspaceId}/tasks/{id}/watchers"],
    ["DELETE", "/workspaces/{workspaceId}/tasks/{id}/watchers/{userId}"],
    ["GET", "/workspaces/{workspaceId}/tasks/{id}/comments"],
    ["POST", "/workspaces/{workspaceId}/tasks/{id}/comments"],
    ["PATCH", "/workspaces/{workspaceId}/tasks/{id}/comments/{commentId}"],
    ["DELETE", "/workspaces/{workspaceId}/tasks/{id}/comments/{commentId}"],
    ["POST", "/workspaces/{workspaceId}/tasks/{id}/read"],
    ["POST", "/workspaces/{workspaceId}/tasks/{id}/attachments"],
  ])("%s %s", (method, path) => {
    expect(procedureFor(method, path)).toBeDefined()
  })

  test("create returns 201 and delete returns 204", () => {
    expect(
      procedureFor("POST", "/workspaces/{workspaceId}/tasks").route
        .successStatus,
    ).toBe(201)
    expect(
      procedureFor("DELETE", "/workspaces/{workspaceId}/tasks/{id}").route
        .successStatus,
    ).toBe(204)
    expect(
      procedureFor(
        "DELETE",
        "/workspaces/{workspaceId}/tasks/{id}/watchers/{userId}",
      ).route.successStatus,
    ).toBe(204)
  })

  test("count and queue routes are registered before get so they are not captured by {id}", () => {
    const countIndex = capturedProcedures.findIndex(
      (p) =>
        p.route.method === "GET" &&
        p.route.path === "/workspaces/{workspaceId}/tasks/count",
    )
    const queueIndex = capturedProcedures.findIndex(
      (p) =>
        p.route.method === "GET" &&
        p.route.path === "/workspaces/{workspaceId}/tasks/queue",
    )
    const getIndex = capturedProcedures.findIndex(
      (p) =>
        p.route.method === "GET" &&
        p.route.path === "/workspaces/{workspaceId}/tasks/{id}",
    )
    expect(countIndex).toBeGreaterThanOrEqual(0)
    expect(queueIndex).toBeGreaterThanOrEqual(0)
    expect(getIndex).toBeGreaterThan(countIndex)
    expect(getIndex).toBeGreaterThan(queueIndex)
  })
})

describe("handlers", () => {
  test("count forwards session accessScope and resolves myTeams tab", async () => {
    taskService.count.mockResolvedValue({ total: 5 })
    await call("GET", "/workspaces/{workspaceId}/tasks/count", {
      workspaceId: "ws-1",
      tab: "myTeams",
    })
    expect(taskService.count).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      teamMemberUserId: "member-7",
      accessScope: { restrictToAssignedUserId: "member-7" },
    })
  })

  test("queue forwards accessScope, viewerUserId, myTeams tab, and decorates tasks with url and canDelete", async () => {
    taskService.queue.mockResolvedValue({
      asOf: new Date(),
      timezone: "UTC",
      tomorrowStart: new Date(),
      nextDayStart: new Date(),
      groups: [
        {
          bucket: "overdue",
          data: [
            { id: "t-1", workspaceId: "ws-1", createdByUserId: "member-7" },
          ],
          total: 1,
          page: 1,
          pageCount: 1,
        },
      ],
    })
    const res = (await call("GET", "/workspaces/{workspaceId}/tasks/queue", {
      workspaceId: "ws-1",
      tab: "myTeams",
    })) as { groups: { data: { url: string; canDelete: boolean }[] }[] }

    expect(taskService.queue).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      teamMemberUserId: "member-7",
      accessScope: { restrictToAssignedUserId: "member-7" },
      viewerUserId: "member-7",
    })
    expect(res.groups[0]?.data[0]?.url).toBe(
      "https://app.test/space/ws-1/tasks/t-1",
    )
    expect(res.groups[0]?.data[0]?.canDelete).toBe(true)
  })
  test("list with tab mine applies assignee filter and session access scope", async () => {
    taskService.list.mockResolvedValue({ data: [], pageCount: 0 })
    await call("GET", "/workspaces/{workspaceId}/tasks", {
      workspaceId: "ws-1",
      tab: "mine",
      page: 1,
      perPage: 20,
    })
    expect(taskService.list).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      page: 1,
      perPage: 20,
      assigneeUserId: "member-7",
      accessScope: { restrictToAssignedUserId: "member-7" },
      viewerUserId: "member-7",
    })
  })

  test("markRead uses signed-in user", async () => {
    await call("POST", "/workspaces/{workspaceId}/tasks/{id}/read", {
      workspaceId: "ws-1",
      id: "t-1",
    })
    expect(taskService.markRead).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "t-1",
      userId: "member-7",
    })
  })

  test("create uses session actor and access scope", async () => {
    taskService.create.mockResolvedValue({ id: "t-1", workspaceId: "ws-1" })
    const created = (await call("POST", "/workspaces/{workspaceId}/tasks", {
      workspaceId: "ws-1",
      title: "Follow up",
      assigneeUserId: "member-7",
    })) as { url: string }
    expect(created.url).toBe("https://app.test/space/ws-1/tasks/t-1")
    expect(taskService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        actor: {
          kind: "user",
          userId: "member-7",
          isOwner: false,
          isWorkspaceAdmin: false,
        },
        title: "Follow up",
        assignee: { type: "user", userId: "member-7" },
        accessScope: { restrictToAssignedUserId: "member-7" },
      }),
    )
  })

  test("update forwards session access scope", async () => {
    taskService.update.mockResolvedValue({ id: "t-1", workspaceId: "ws-1" })
    await call("PATCH", "/workspaces/{workspaceId}/tasks/{id}", {
      workspaceId: "ws-1",
      id: "t-1",
      status: "in_progress",
    })
    expect(taskService.update).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        id: "t-1",
        accessScope: { restrictToAssignedUserId: "member-7" },
      }),
    )
  })

  test("get hides delete for a member who did not create the task", async () => {
    taskService.get.mockResolvedValue({
      id: "t-1",
      workspaceId: "ws-1",
      createdByUserId: "someone-else",
    })
    const task = (await call("GET", "/workspaces/{workspaceId}/tasks/{id}", {
      workspaceId: "ws-1",
      id: "t-1",
    })) as { canDelete: boolean }
    expect(task.canDelete).toBe(false)
  })

  test("take assigns to the signed-in member", async () => {
    taskService.take.mockResolvedValue({ id: "t-1" })
    await call("POST", "/workspaces/{workspaceId}/tasks/{id}/take", {
      workspaceId: "ws-1",
      id: "t-1",
    })
    expect(taskService.take).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "t-1",
      userId: "member-7",
      actor: {
        kind: "user",
        userId: "member-7",
        isOwner: false,
        isWorkspaceAdmin: false,
      },
      accessScope: { restrictToAssignedUserId: "member-7" },
    })
  })
})
