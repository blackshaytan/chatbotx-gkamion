import { describe, expect, test } from "vitest"
import {
  interveneRequest,
  replyRequest,
  submitRequest,
} from "@/features/tasks/schema/control"
import {
  countTasksPublicRequest,
  listTasksPublicRequest,
  queueTasksPublicRequest,
} from "@/features/tasks/schema/public"
import { updateWorkspaceMemberRequest } from "@/features/workspace-members/schema/mutation"

describe("task control request schemas", () => {
  test("доработка без срока и причины не принимается", () => {
    const base = { id: "1", requestId: "2", revision: 1, reply: "rework" }
    expect(replyRequest.safeParse(base).success).toBe(false)
    expect(
      replyRequest.safeParse({
        ...base,
        text: "Исправить",
        dueAt: "2026-12-28T10:00Z",
      }).success,
    ).toBe(true)
  })

  test("review attachments are rejected and a decision may include files", () => {
    const base = {
      id: "1",
      kind: "review",
      reviewerUserId: "9",
      text: "Проверьте",
    }
    expect(
      submitRequest.safeParse({
        ...base,
        attachments: [{ key: "k", name: "a.txt" }],
      }).success,
    ).toBe(false)
    expect(
      submitRequest.safeParse({
        ...base,
        kind: "decision",
        attachments: [{ key: "k", name: "a.txt" }],
      }).success,
    ).toBe(true)
  })

  test("intervene assign requires exactly one assignee", () => {
    expect(
      interveneRequest.safeParse({ id: "1", action: "assign" }).success,
    ).toBe(false)
    expect(
      interveneRequest.safeParse({
        id: "1",
        action: "assign",
        assigneeUserId: "3",
        assigneeTeamId: "4",
      }).success,
    ).toBe(false)
    expect(
      interveneRequest.safeParse({
        id: "1",
        action: "assign",
        assigneeUserId: "3",
      }).success,
    ).toBe(true)
  })

  test("list and count accept requestState and reject waiting with a bucket", () => {
    expect(
      listTasksPublicRequest.parse({ requestState: "review", waiting: "true" }),
    ).toMatchObject({ requestState: "review", waiting: true })
    expect(() =>
      countTasksPublicRequest.parse({ waiting: true, bucket: "today" }),
    ).toThrow()
    expect(() => queueTasksPublicRequest.parse({ waiting: true })).toThrow()
  })

  test("member update schema does not carry a task control grant", () => {
    const parsed = updateWorkspaceMemberRequest.parse({
      permissions: {
        superAdmin: true,
        analytics: true,
        flows: true,
        contacts: true,
        onlyAssignedContacts: false,
        emailAndPhone: true,
        broadcast: true,
        ecommerce: true,
      },
      notificationTypes: {
        notifyAdmin: true,
        newMessageToHuman: true,
        newOrder: true,
      },
      notificationChannels: {
        messenger: true,
        email: true,
        telegram: true,
        browser: true,
      },
      taskControl: true,
    })
    expect(parsed).not.toHaveProperty("taskControl")
  })
})
