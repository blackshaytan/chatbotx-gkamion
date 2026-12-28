import { describe, expect, test } from "vitest"
import { toTaskView } from "../../src/task/view"

const task = {
  id: "t-1",
  workspaceId: "ws-1",
  title: "Check stock",
  description: null,
  status: "todo" as const,
  priority: "normal" as const,
  dueAt: null,
  remindAt: null,
  assigneeUserId: "u-1",
  assigneeTeamId: null,
  createdByUserId: null,
  createdBySource: "api" as const,
  createdByLabel: "Hermes",
  threadId: "th-1",
  completedAt: null,
  remindedAt: null,
  overdueNotifiedAt: null,
  requiresReview: false,
  executionOverdueMs: 0,
  executionAccountedAt: null,
  executionHistoryIncomplete: true,
  needsNewDue: false,
  createdAt: new Date("2026-10-23T00:00:00Z"),
  updatedAt: new Date("2026-10-23T00:00:00Z"),
  watchers: [{ userId: "u-1" }],
  callback: null,
  targets: [
    {
      id: "1",
      taskId: "t-1",
      contactId: "c-1",
      conversationId: null,
      messageId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      contact: { fullName: "Alice" },
    },
    {
      id: "2",
      taskId: "t-1",
      contactId: null,
      conversationId: "conv-1",
      messageId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    {
      id: "3",
      taskId: "t-1",
      contactId: null,
      conversationId: null,
      messageId: "m-1",
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  ],
}

describe("toTaskView", () => {
  test("unrestricted callers see every target id and watcher", () => {
    const view = toTaskView(task, null)
    expect(view.watcherUserIds).toEqual(["u-1"])
    expect(view.targets).toEqual([
      { type: "contact", id: "c-1", hidden: false, label: "Alice" },
      { type: "conversation", id: "conv-1", hidden: false, label: null },
      { type: "message", id: "m-1", hidden: false, label: null },
    ])
    expect(view).not.toHaveProperty("remindedAt")
    expect(view).not.toHaveProperty("overdueNotifiedAt")
    expect(view.requiresReview).toBe(false)
    expect(view.needsNewDue).toBe(false)
    expect(view.request).toBeNull()
    expect(view.risk).toBe(false)
  })

  test("waiting past the deadline is a risk, not an executor overdue", () => {
    const asOf = new Date("2026-10-24T00:00:00Z")
    const view = toTaskView(
      { ...task, dueAt: new Date("2026-10-23T00:00:00Z"), status: "todo" },
      null,
      {
        id: "r-1",
        workspaceId: "ws-1",
        taskId: "t-1",
        kind: "review",
        phase: "waiting",
        requesterUserId: "u-1",
        reviewerUserId: "u-owner",
        revision: 1,
        waitingSince: asOf,
        elapsedMs: 0,
        warningAt: asOf,
        respondBy: asOf,
        overdueNotifiedAt: null,
        calendarSnapshot: {
          timezone: "UTC",
          week: [],
          warningMinutes: 60,
          responseMinutes: 120,
        },
        resolvedAt: null,
        outcome: null,
        createdAt: asOf,
        updatedAt: asOf,
      },
      asOf,
    )
    expect(view.risk).toBe(true)
    expect(view.executorOverdue).toBe(false)
    expect(view.reviewerUserId).toBe("u-owner")
  })

  test("a member limited to assigned contacts gets hidden targets", () => {
    const view = toTaskView(task, {
      contactIds: new Set(),
      conversationIds: new Set(),
    })
    expect(view.targets).toEqual([
      { type: "contact", id: null, hidden: true, label: null },
      { type: "conversation", id: null, hidden: true, label: null },
      { type: "message", id: null, hidden: true, label: null },
    ])
  })

  test("a restricted member sees a message only with its conversation", () => {
    const visibility = {
      contactIds: new Set(["c-1"]),
      conversationIds: new Set(["conv-1"]),
    }
    expect(toTaskView(task, visibility).targets[2]).toEqual({
      type: "message",
      id: "m-1",
      hidden: false,
      label: null,
    })
    const withoutConversation = {
      ...task,
      targets: task.targets.filter((target) => !target.conversationId),
    }
    expect(toTaskView(withoutConversation, visibility).targets[1]).toEqual({
      type: "message",
      id: null,
      hidden: true,
      label: null,
    })
  })

  test("a hidden contact keeps the callback phone and loses its name", () => {
    const callback = {
      phoneNumber: "+70000000001",
      phoneRaw: "+70000000001",
      reason: "no_answer",
      requestType: "after_hours",
      requestedAt: new Date("2026-10-23T00:00:00Z"),
      attempts: 3,
    }
    const view = toTaskView(
      { ...task, callback },
      { contactIds: new Set(), conversationIds: new Set() },
    )

    expect(view.targets[0]).toEqual({
      type: "contact",
      id: null,
      hidden: true,
      label: null,
    })
    expect(view.callback).toEqual(callback)
    expect(view.callbackContactsAmbiguous).toBe(false)
  })

  test("only a readable callback phone without a contact is ambiguous", () => {
    const callback = {
      phoneNumber: "+70000000001",
      phoneRaw: "+70000000001",
      reason: "no_answer",
      requestType: "after_hours",
      requestedAt: new Date("2026-10-23T00:00:00Z"),
      attempts: 3,
    }
    const targets = task.targets.filter((target) => !target.contactId)

    expect(
      toTaskView({ ...task, callback, targets }, null)
        .callbackContactsAmbiguous,
    ).toBe(true)
    expect(
      toTaskView(
        { ...task, callback: { ...callback, phoneNumber: null }, targets },
        null,
      ).callbackContactsAmbiguous,
    ).toBe(false)
    expect(
      toTaskView({ ...task, targets }, null).callbackContactsAmbiguous,
    ).toBe(false)
  })
})
