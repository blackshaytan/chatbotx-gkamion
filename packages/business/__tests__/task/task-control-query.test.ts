import { beforeEach, describe, expect, test, vi } from "vitest"

const repo = vi.hoisted(() => ({
  findWorkspace: vi.fn(),
  lockMember: vi.fn(),
  findGrant: vi.fn(),
  count: vi.fn(),
  list: vi.fn(),
  performance: vi.fn(),
  activity: vi.fn(),
  listByIds: vi.fn(),
  listActiveByTaskIds: vi.fn(async () => []),
  getCardContext: vi.fn(async () => ({
    byThread: new Map(),
    byConversation: new Map(),
  })),
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    transaction: async (fn: (tx: unknown) => unknown) => await fn("tx"),
  },
}))
vi.mock("@chatbotx.io/redis", () => ({ invalidateCacheByTags: vi.fn() }))
vi.mock("../../src/audit/dispatcher", () => ({ dispatchAuditRecord: vi.fn() }))
vi.mock("../../src/notification/service", () => ({
  notificationService: { deleteForTask: vi.fn(), notifyTask: vi.fn() },
  notifyTaskSafeLazy: vi.fn(),
  formatCommentExcerpt: (text: string) => text,
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  taskControlRepository: {
    lockMember: repo.lockMember,
    lockToken: vi.fn(),
    findGrant: repo.findGrant,
    findDelegation: vi.fn(),
  },
  taskRepository: {
    findWorkspace: repo.findWorkspace,
    count: repo.count,
    list: repo.list,
    getCardContext: repo.getCardContext,
    listVisibleTargetIds: vi.fn(),
    listTeamIdsForUser: vi.fn(async () => []),
  },
  taskRequestRepository: {
    listActiveByTaskIds: repo.listActiveByTaskIds,
  },
}))
vi.mock("@chatbotx.io/database/repositories/task-control-metrics", () => ({
  taskControlMetricsRepository: {
    performance: repo.performance,
    activity: repo.activity,
    listByIds: repo.listByIds,
  },
}))

const { taskControlQuery } = await import("../../src/task/control-query")

const owner = {
  workspaceId: "ws-1",
  userId: "owner",
  tokenId: null,
  support: false,
}

beforeEach(() => {
  vi.clearAllMocks()
  repo.findWorkspace.mockResolvedValue({ ownerId: "owner", timezone: "UTC" })
  repo.lockMember.mockResolvedValue(null)
  repo.findGrant.mockResolvedValue(null)
  repo.count.mockResolvedValue(2)
  repo.list.mockResolvedValue({ rows: [], total: 0 })
  repo.performance.mockResolvedValue([])
  repo.activity.mockResolvedValue({ rows: [], total: 0 })
  repo.listByIds.mockResolvedValue([])
  repo.listActiveByTaskIds.mockResolvedValue([])
})

describe("taskControlQuery", () => {
  test("a member without a grant cannot read control counters", async () => {
    repo.lockMember.mockResolvedValue({
      id: "m-1",
      permissions: { superAdmin: true, contacts: true },
    })
    await expect(
      taskControlQuery.summary({
        principal: { ...owner, userId: "member" },
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
    expect(repo.count).not.toHaveBeenCalled()
  })

  test("summary counts overlapping selections from the shared list filter", async () => {
    const asOf = new Date("2026-12-22T10:00:00Z")
    const summary = await taskControlQuery.summary({ principal: owner, asOf })
    expect(summary).toMatchObject({
      review: 2,
      decision: 2,
      executorOverdue: 2,
      controlled: 2,
      responseOverdue: 2,
    })
    expect(repo.count).toHaveBeenCalledWith({
      filter: expect.objectContaining({
        workspaceId: "ws-1",
        requestState: "review",
        statuses: ["todo", "in_progress"],
      }),
      tx: "tx",
    })
    expect(repo.count).toHaveBeenCalledWith({
      filter: expect.objectContaining({ executorOverdue: true, asOf }),
      tx: "tx",
    })
  })

  test("items page in the database and do not slice a loaded page", async () => {
    await taskControlQuery.items({
      principal: owner,
      metric: "open",
      page: 2,
      perPage: 50,
      assigneeTeamId: "team-1",
    })
    expect(repo.list).toHaveBeenCalledWith({
      filter: expect.objectContaining({
        assigneeTeamId: "team-1",
        statuses: ["todo", "in_progress"],
      }),
      limit: 50,
      offset: 50,
      tx: "tx",
    })
  })
})
