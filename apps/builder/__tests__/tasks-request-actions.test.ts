import { describe, expect, test } from "vitest"
import {
  completionModes,
  isTaskConflict,
  nextRefreshDelay,
  replyActions,
  visibleCompletionModes,
} from "@/features/tasks/lib/request-actions"
import type { SessionTask } from "@/features/tasks/lib/task-actions"

const openTask = {
  status: "todo",
  canModify: true,
  requiresReview: false,
  request: null,
} as SessionTask

describe("completionModes", () => {
  test("проверку нельзя заменить обычным выполнением", () => {
    expect(completionModes(true, false)).toEqual(["review"])
    expect(completionModes(false, true)).toEqual([])
    expect(completionModes(false, false)).toEqual(["complete", "review"])
  })
})

describe("visibleCompletionModes", () => {
  test("hides completion while a request is active", () => {
    expect(
      visibleCompletionModes({
        ...openTask,
        request: {
          id: "r1",
          revision: 1,
          kind: "review",
          phase: "waiting",
          requesterUserId: "1",
          reviewerUserId: "2",
          respondBy: null,
          warningAt: null,
        },
      }),
    ).toEqual([])
  })

  test("intersects review with server permission", () => {
    expect(
      visibleCompletionModes({
        ...openTask,
        allowedActions: {
          submitReview: false,
          submitDecision: false,
          claim: false,
          reply: false,
          supplement: false,
          intervene: false,
        },
      }),
    ).toEqual(["complete"])
  })
})

describe("replyActions", () => {
  test("review accepts or returns, decision approves declines or clarifies", () => {
    expect(replyActions("review")).toEqual(["accepted", "rework"])
    expect(replyActions("decision")).toEqual([
      "approved",
      "declined",
      "clarify",
    ])
  })
})

describe("isTaskConflict", () => {
  test("detects conflict by code or status", () => {
    expect(isTaskConflict({ code: "CONFLICT" })).toBe(true)
    expect(isTaskConflict({ status: 409 })).toBe(true)
    expect(isTaskConflict({ code: "FORBIDDEN" })).toBe(false)
  })
})

describe("nextRefreshDelay", () => {
  test("schedules the nearest future server timestamp", () => {
    const asOf = new Date("2026-12-21T13:00:00Z")
    const delay = nextRefreshDelay(asOf, asOf.getTime(), [
      new Date("2026-12-21T14:00:00Z"),
      new Date("2026-12-21T13:30:00Z"),
    ])
    expect(delay).toBeGreaterThan(0)
  })
})
