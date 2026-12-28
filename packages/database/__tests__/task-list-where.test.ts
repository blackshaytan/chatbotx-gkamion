// @vitest-environment node
import { describe, expect, test } from "vitest"
import {
  buildTaskListWhere,
  TASK_LIST_ORDER_BY,
} from "../src/repositories/task/list-where"

const CONTACT_PHONE_IN_WHERE = /"contact":\{[^}]*"phoneNumber"/

describe("buildTaskListWhere", () => {
  test("always scopes to the workspace", () => {
    expect(buildTaskListWhere({ workspaceId: "ws-1" })).toEqual({
      workspaceId: "ws-1",
    })
  })

  test("maps scalar filters and statuses", () => {
    expect(
      buildTaskListWhere({
        workspaceId: "ws-1",
        statuses: ["todo", "in_progress"],
        priority: "urgent",
        assigneeUserId: "u-1",
        assigneeTeamId: "t-1",
        createdByUserId: "u-2",
      }),
    ).toEqual({
      workspaceId: "ws-1",
      status: { in: ["todo", "in_progress"] },
      priority: "urgent",
      assigneeUserId: "u-1",
      assigneeTeamId: "t-1",
      createdByUserId: "u-2",
    })
  })

  test("filters by watcher and both target kinds through relations", () => {
    expect(
      buildTaskListWhere({
        workspaceId: "ws-1",
        watcherUserId: "u-3",
        contactId: "c-1",
        conversationId: "conv-1",
      }),
    ).toEqual({
      workspaceId: "ws-1",
      watchers: { userId: "u-3" },
      AND: [
        { targets: { contactId: "c-1" } },
        { targets: { conversationId: "conv-1" } },
      ],
    })
  })

  test("builds a due window, or matches tasks without a due date", () => {
    const from = new Date("2026-10-23T00:00:00Z")
    const before = new Date("2026-10-24T00:00:00Z")
    expect(
      buildTaskListWhere({
        workspaceId: "ws-1",
        dueFrom: from,
        dueBefore: before,
      }).dueAt,
    ).toEqual({ gte: from, lt: before })
    expect(
      buildTaskListWhere({ workspaceId: "ws-1", withoutDue: true }).dueAt,
    ).toEqual({ isNull: true })
  })

  test("orders by due date, then priority, then newest", () => {
    expect(TASK_LIST_ORDER_BY).toEqual({
      dueAt: "asc",
      priority: "desc",
      createdAt: "desc",
      id: "desc",
    })
  })

  test("maps assigneeTeamIds to an in filter", () => {
    expect(
      buildTaskListWhere({
        workspaceId: "1",
        assigneeTeamIds: ["5", "6"],
      }),
    ).toEqual({
      workspaceId: "1",
      assigneeTeamId: { in: ["5", "6"] },
    })
  })

  test("assigneeTeamId wins over assigneeTeamIds", () => {
    expect(
      buildTaskListWhere({
        workspaceId: "1",
        assigneeTeamId: "solo",
        assigneeTeamIds: ["5", "6"],
      }),
    ).toEqual({
      workspaceId: "1",
      assigneeTeamId: "solo",
    })
  })

  test("q with hideTargets=true searches title and callback phones, not contacts", () => {
    const q = "100%_ready\\test"
    expect(
      buildTaskListWhere({
        workspaceId: "ws-1",
        q,
        hideTargets: true,
      }),
    ).toEqual({
      workspaceId: "ws-1",
      OR: [
        { title: { ilike: "%100\\%\\_ready\\\\test%" } },
        {
          callback: {
            workspaceId: "ws-1",
            OR: [
              { phoneNumber: { ilike: "%100\\%\\_ready\\\\test%" } },
              { phoneRaw: { ilike: "%100\\%\\_ready\\\\test%" } },
            ],
          },
        },
      ],
    })
  })

  test("q with restrictToAssignedUserId matches title or visible assigned contact name", () => {
    const q = "alice"
    expect(
      buildTaskListWhere({
        workspaceId: "ws-1",
        q,
        restrictToAssignedUserId: "u-1",
      }),
    ).toEqual({
      workspaceId: "ws-1",
      OR: [
        { title: { ilike: "%alice%" } },
        {
          callback: {
            workspaceId: "ws-1",
            OR: [
              { phoneNumber: { ilike: "%alice%" } },
              { phoneRaw: { ilike: "%alice%" } },
            ],
          },
        },
        {
          targets: {
            contact: {
              workspaceId: "ws-1",
              fullName: { ilike: "%alice%" },
              conversation: {
                workspaceId: "ws-1",
                assignedUserId: "u-1",
              },
            },
          },
        },
      ],
    })
  })

  test("q matches callback phones and never the contact phone", () => {
    const where = buildTaskListWhere({ workspaceId: "ws-1", q: "70000000001" })

    expect(where.OR).toContainEqual({
      callback: {
        workspaceId: "ws-1",
        OR: [
          { phoneNumber: { ilike: "%70000000001%" } },
          { phoneRaw: { ilike: "%70000000001%" } },
        ],
      },
    })
    expect(where.OR).toContainEqual({
      targets: {
        contact: { workspaceId: "ws-1", fullName: { ilike: "%70000000001%" } },
      },
    })
    expect(JSON.stringify(where.OR)).not.toMatch(CONTACT_PHONE_IN_WHERE)
  })
})
