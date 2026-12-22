// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"
import {
  completeTaskSessionRequest,
  updateTaskSessionRequest,
} from "@/features/tasks/schema/public"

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
  correctResult: vi.fn(),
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
  canModifyTask: ({
    actor,
    task,
    assigneeTeamMemberIds,
  }: {
    actor: { userId: string }
    task: { createdByUserId: string | null; assigneeUserId: string | null }
    assigneeTeamMemberIds: string[]
  }) =>
    task.createdByUserId === actor.userId ||
    task.assigneeUserId === actor.userId ||
    assigneeTeamMemberIds.includes(actor.userId),
  taskAllowedActions: () => ({
    submitReview: false,
    submitDecision: false,
    claim: false,
    reply: false,
    supplement: false,
    intervene: false,
  }),
  taskControlService: {
    requirePrincipal: vi.fn(async () => ({ manage: false })),
    listReviewers: vi.fn(),
    getSettings: vi.fn(),
    updateSettings: vi.fn(),
    setGrant: vi.fn(),
    intervene: vi.fn(),
    listTokenBindings: vi.fn(),
    bindToken: vi.fn(),
    unbindToken: vi.fn(),
  },
  taskControlQuery: {
    summary: vi.fn(),
    performance: vi.fn(),
    items: vi.fn(),
    activity: vi.fn(),
  },
  taskRequestService: {
    submit: vi.fn(),
    claim: vi.fn(),
    reply: vi.fn(),
    supplement: vi.fn(),
  },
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
    [
      "POST",
      "/workspaces/{workspaceId}/tasks/{id}/results/{messageId}/corrections",
    ],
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

  test("update separates reason from patch, forwards session access scope, and publishes realtime", async () => {
    taskService.update.mockResolvedValue({ id: "t-1", workspaceId: "ws-1" })
    await call("PATCH", "/workspaces/{workspaceId}/tasks/{id}", {
      workspaceId: "ws-1",
      id: "t-1",
      status: "in_progress",
      reason: "Перенос на завтра",
    })
    expect(taskService.update).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        id: "t-1",
        actor: {
          kind: "user",
          userId: "member-7",
          isOwner: false,
          isWorkspaceAdmin: false,
        },
        patch: expect.objectContaining({
          status: "in_progress",
        }),
        reason: "Перенос на завтра",
        accessScope: { restrictToAssignedUserId: "member-7" },
      }),
    )
    expect(
      (
        taskService.update.mock.calls[0]?.[0] as
          | { patch: Record<string, unknown> }
          | undefined
      )?.patch.reason,
    ).toBeUndefined()
    expect(publishTaskCommentsAndTaskChanged).toHaveBeenCalledWith(
      "ws-1",
      "t-1",
    )
  })

  test("update does not publish realtime when service fails", async () => {
    taskService.update.mockRejectedValue(new Error("Update failed"))
    await expect(
      call("PATCH", "/workspaces/{workspaceId}/tasks/{id}", {
        workspaceId: "ws-1",
        id: "t-1",
        status: "in_progress",
      }),
    ).rejects.toThrow("Update failed")
    expect(publishTaskCommentsAndTaskChanged).not.toHaveBeenCalled()
  })

  test("complete marks task done with required result, forwards session access scope, and publishes realtime", async () => {
    taskService.complete.mockResolvedValue({ id: "t-1", workspaceId: "ws-1" })
    await call("POST", "/workspaces/{workspaceId}/tasks/{id}/complete", {
      workspaceId: "ws-1",
      id: "t-1",
      result: "Успешно закрыта",
    })
    expect(taskService.complete).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "t-1",
      actor: {
        kind: "user",
        userId: "member-7",
        isOwner: false,
        isWorkspaceAdmin: false,
      },
      accessScope: { restrictToAssignedUserId: "member-7" },
      result: "Успешно закрыта",
    })
    expect(publishTaskCommentsAndTaskChanged).toHaveBeenCalledWith(
      "ws-1",
      "t-1",
    )
  })

  test("complete does not publish realtime when service fails", async () => {
    taskService.complete.mockRejectedValue(new Error("Complete failed"))
    await expect(
      call("POST", "/workspaces/{workspaceId}/tasks/{id}/complete", {
        workspaceId: "ws-1",
        id: "t-1",
        result: "Успешно закрыта",
      }),
    ).rejects.toThrow("Complete failed")
    expect(publishTaskCommentsAndTaskChanged).not.toHaveBeenCalled()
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
    expect(task).toMatchObject({ canModify: false, canTake: false })
  })

  test("a team member can take an open task but not a closed task", async () => {
    for (const status of ["todo", "done"]) {
      taskService.get.mockResolvedValue({
        id: "t-1",
        workspaceId: "ws-1",
        assigneeTeamId: "team",
        viewerInTeam: true,
        status,
      })
      const task = await call("GET", "/workspaces/{workspaceId}/tasks/{id}", {
        workspaceId: "ws-1",
        id: "t-1",
      })
      expect(task).toMatchObject({
        canModify: true,
        canTake: status === "todo",
      })
      expect(task).not.toHaveProperty("viewerInTeam")
    }
  })

  test("take assigns to the signed-in member and publishes realtime", async () => {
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
    expect(publishTaskCommentsAndTaskChanged).toHaveBeenCalledWith(
      "ws-1",
      "t-1",
    )
  })

  test("take does not publish realtime when service fails", async () => {
    taskService.take.mockRejectedValue(new Error("Take failed"))
    await expect(
      call("POST", "/workspaces/{workspaceId}/tasks/{id}/take", {
        workspaceId: "ws-1",
        id: "t-1",
      }),
    ).rejects.toThrow("Take failed")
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
        byUserId: "member-7",
      },
      text: "Исправленный результат",
      attachments: [],
    }
    taskService.correctResult.mockResolvedValue(commentEvent)
    const res = await call(
      "POST",
      "/workspaces/{workspaceId}/tasks/{id}/results/{messageId}/corrections",
      {
        workspaceId: "ws-1",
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
      actor: {
        kind: "user",
        userId: "member-7",
        isOwner: false,
        isWorkspaceAdmin: false,
      },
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
      call(
        "POST",
        "/workspaces/{workspaceId}/tasks/{id}/results/{messageId}/corrections",
        {
          workspaceId: "ws-1",
          id: "t-1",
          messageId: "m-1",
          result: "Исправленный результат",
        },
      ),
    ).rejects.toThrow("Correction failed")
    expect(publishTaskCommentsAndTaskChanged).not.toHaveBeenCalled()
  })
})

describe("validation", () => {
  test("updateTaskSessionRequest rejects status done but accepts other statuses", () => {
    expect(
      updateTaskSessionRequest.safeParse({
        id: "1",
        workspaceId: "2",
        status: "done",
      }).success,
    ).toBe(false)
    expect(
      updateTaskSessionRequest.safeParse({
        id: "1",
        workspaceId: "2",
        status: "in_progress",
      }).success,
    ).toBe(true)
    expect(
      updateTaskSessionRequest.safeParse({
        id: "1",
        workspaceId: "2",
        status: "canceled",
      }).success,
    ).toBe(true)
  })

  test("completeTaskSessionRequest requires result and valid workspaceId", () => {
    expect(
      completeTaskSessionRequest.safeParse({
        id: "1",
        workspaceId: "2",
      }).success,
    ).toBe(false)
    expect(
      completeTaskSessionRequest.safeParse({
        id: "1",
        workspaceId: "2",
        result: " ",
      }).success,
    ).toBe(false)
    expect(
      completeTaskSessionRequest.safeParse({
        id: "1",
        workspaceId: "2",
        result: "Выполнено",
      }).success,
    ).toBe(true)
  })
})
