import { describe, expect, test } from "vitest"
import {
  canGrantTaskControl,
  canManageTasks,
  delegatedTaskPrincipal,
} from "../../src/task/control-access"
import { canDeleteTask, canModifyTask } from "../../src/task/permissions"

const task = { createdByUserId: "author", assigneeUserId: "assignee" }
const member = (userId: string) =>
  ({ kind: "user", userId, isOwner: false }) as const

describe("canModifyTask", () => {
  test("api and flow actors act with workspace authority", () => {
    for (const actor of [
      { kind: "api", label: "Hermes" },
      { kind: "flow", label: "Welcome" },
    ] as const) {
      expect(canModifyTask({ actor, task, assigneeTeamMemberIds: [] })).toBe(
        true,
      )
    }
  })

  test("author, assignee, assignee team member and owner may modify", () => {
    expect(
      canModifyTask({
        actor: member("author"),
        task,
        assigneeTeamMemberIds: [],
      }),
    ).toBe(true)
    expect(
      canModifyTask({
        actor: member("assignee"),
        task,
        assigneeTeamMemberIds: [],
      }),
    ).toBe(true)
    expect(
      canModifyTask({
        actor: member("teammate"),
        task,
        assigneeTeamMemberIds: ["teammate"],
      }),
    ).toBe(true)
    expect(
      canModifyTask({
        actor: { kind: "user", userId: "boss", isOwner: true },
        task,
        assigneeTeamMemberIds: [],
      }),
    ).toBe(true)
  })

  test("any other member may not", () => {
    expect(
      canModifyTask({
        actor: member("stranger"),
        task,
        assigneeTeamMemberIds: [],
      }),
    ).toBe(false)
  })
})

describe("canDeleteTask", () => {
  test("only author, owner, workspace admin or a non-user actor", () => {
    expect(canDeleteTask({ actor: member("author"), task })).toBe(true)
    expect(canDeleteTask({ actor: member("assignee"), task })).toBe(false)
    expect(
      canDeleteTask({
        actor: { kind: "user", userId: "boss", isOwner: true },
        task,
      }),
    ).toBe(true)
    expect(
      canDeleteTask({ actor: { kind: "api", label: "Hermes" }, task }),
    ).toBe(true)
    expect(
      canDeleteTask({
        actor: {
          kind: "user",
          userId: "admin",
          isOwner: false,
          isWorkspaceAdmin: true,
        },
        task,
      }),
    ).toBe(true)
  })
})

describe("canManageTasks", () => {
  test("owner has task control when active and not in support session", () => {
    expect(
      canManageTasks({
        userId: "1",
        ownerId: "1",
        active: true,
        granted: false,
        support: false,
      }),
    ).toBe(true)
    expect(
      canManageTasks({
        userId: "1",
        ownerId: "1",
        active: false,
        granted: false,
        support: false,
      }),
    ).toBe(false)
    expect(
      canManageTasks({
        userId: "1",
        ownerId: "1",
        active: true,
        granted: false,
        support: true,
      }),
    ).toBe(false)
  })

  test("explicitly granted member has task control, revoked on support or inactive", () => {
    expect(
      canManageTasks({
        userId: "2",
        ownerId: "1",
        active: true,
        granted: true,
        support: false,
      }),
    ).toBe(true)
    expect(
      canManageTasks({
        userId: "2",
        ownerId: "1",
        active: false,
        granted: true,
        support: false,
      }),
    ).toBe(false)
    expect(
      canManageTasks({
        userId: "2",
        ownerId: "1",
        active: true,
        granted: true,
        support: true,
      }),
    ).toBe(false)
  })

  test("workspace member or admin without grant cannot manage tasks", () => {
    expect(
      canManageTasks({
        userId: "2",
        ownerId: "1",
        active: true,
        granted: false,
        support: false,
      }),
    ).toBe(false)
  })
})

describe("canGrantTaskControl", () => {
  test("only active owner outside support session can grant task control", () => {
    expect(
      canGrantTaskControl({
        userId: "1",
        ownerId: "1",
        active: true,
        granted: false,
        support: false,
      }),
    ).toBe(true)
    expect(
      canGrantTaskControl({
        userId: "1",
        ownerId: "1",
        active: false,
        granted: false,
        support: false,
      }),
    ).toBe(false)
    expect(
      canGrantTaskControl({
        userId: "1",
        ownerId: "1",
        active: true,
        granted: false,
        support: true,
      }),
    ).toBe(false)
  })

  test("manager or other members cannot grant control", () => {
    expect(
      canGrantTaskControl({
        userId: "2",
        ownerId: "1",
        active: true,
        granted: true,
        support: false,
      }),
    ).toBe(false)
    expect(
      canGrantTaskControl({
        userId: "2",
        ownerId: "1",
        active: true,
        granted: false,
        support: false,
      }),
    ).toBe(false)
  })
})

describe("delegatedTaskPrincipal", () => {
  const baseToken = {
    id: "tok-1",
    workspaceId: "ws-1",
    isDefault: false,
    scopes: ["tasks"],
    permission: "full" as const,
  }
  const baseDelegation = {
    workspaceId: "ws-1",
    tokenId: "tok-1",
    userId: "u-2",
  }

  test.each([
    { scopes: null },
    { scopes: [] },
    { scopes: ["tasks", "contacts"] },
  ])("rejects unrestricted, empty or mixed scopes: %j", ({ scopes }) => {
    expect(
      delegatedTaskPrincipal({
        workspaceId: "ws-1",
        token: { ...baseToken, scopes },
        delegation: baseDelegation,
        active: true,
        write: false,
      }),
    ).toBeNull()
  })

  test("returns delegated principal for active member with dedicated token", () => {
    expect(
      delegatedTaskPrincipal({
        workspaceId: "ws-1",
        token: baseToken,
        delegation: baseDelegation,
        active: true,
        write: true,
      }),
    ).toEqual({
      workspaceId: "ws-1",
      userId: "u-2",
      tokenId: "tok-1",
      support: false,
    })
  })

  test("rejects default workspace token", () => {
    expect(
      delegatedTaskPrincipal({
        workspaceId: "ws-1",
        token: { ...baseToken, isDefault: true },
        delegation: baseDelegation,
        active: true,
        write: false,
      }),
    ).toBeNull()
  })

  test("rejects token without tasks scope", () => {
    expect(
      delegatedTaskPrincipal({
        workspaceId: "ws-1",
        token: { ...baseToken, scopes: ["contacts"] },
        delegation: baseDelegation,
        active: true,
        write: false,
      }),
    ).toBeNull()
  })

  test("enforces permission: read_only rejects write and allows read", () => {
    expect(
      delegatedTaskPrincipal({
        workspaceId: "ws-1",
        token: { ...baseToken, permission: "read_only" },
        delegation: baseDelegation,
        active: true,
        write: true,
      }),
    ).toBeNull()
    expect(
      delegatedTaskPrincipal({
        workspaceId: "ws-1",
        token: { ...baseToken, permission: "read_only" },
        delegation: baseDelegation,
        active: true,
        write: false,
      }),
    ).toEqual({
      workspaceId: "ws-1",
      userId: "u-2",
      tokenId: "tok-1",
      support: false,
    })
  })

  test("rejects when inactive member or token/delegation missing or mismatched", () => {
    expect(
      delegatedTaskPrincipal({
        workspaceId: "ws-1",
        token: baseToken,
        delegation: baseDelegation,
        active: false,
        write: false,
      }),
    ).toBeNull()
    expect(
      delegatedTaskPrincipal({
        workspaceId: "ws-1",
        token: null,
        delegation: baseDelegation,
        active: true,
        write: false,
      }),
    ).toBeNull()
    expect(
      delegatedTaskPrincipal({
        workspaceId: "ws-1",
        token: baseToken,
        delegation: null,
        active: true,
        write: false,
      }),
    ).toBeNull()
    expect(
      delegatedTaskPrincipal({
        workspaceId: "ws-1",
        token: baseToken,
        delegation: { ...baseDelegation, tokenId: "tok-mismatch" },
        active: true,
        write: false,
      }),
    ).toBeNull()
    expect(
      delegatedTaskPrincipal({
        workspaceId: "ws-1",
        token: { ...baseToken, workspaceId: "ws-other" },
        delegation: baseDelegation,
        active: true,
        write: false,
      }),
    ).toBeNull()
  })
})
