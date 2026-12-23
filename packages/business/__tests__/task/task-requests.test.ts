import { describe, expect, test } from "vitest"
import {
  replyState,
  resumeWaiting,
  stopWaiting,
} from "../../src/task/request-state"
import { defaultTaskSchedule } from "../../src/task/work-calendar"

describe("task requests", () => {
  test.each([
    "approved",
    "declined",
  ] as const)("decision %s does not complete work", (reply) => {
    expect(replyState("decision", reply)).toEqual({
      phase: "resolved",
      status: "in_progress",
    })
    expect(replyState("review", reply)).toBeNull()
  })
  test("only an accepted review closes a task", () => {
    expect(replyState("review", "accepted")?.status).toBe("done")
    expect(replyState("review", "rework")?.status).toBe("in_progress")
    expect(replyState("decision", "accepted")).toBeNull()
    expect(replyState("decision", "rework")).toBeNull()
    expect(replyState("review", "clarify")).toBeNull()
    expect(replyState("decision", "clarify")?.phase).toBe("clarification")
  })
  test("two pauses retain the original budget across a weekend", () => {
    const at = (time: string) => new Date(`2026-12-${time}:00Z`)
    const calendarSnapshot = {
      timezone: "UTC",
      week: defaultTaskSchedule().supervisorWeek,
      warningMinutes: 60,
      responseMinutes: 120,
    }
    const first = resumeWaiting(
      { calendarSnapshot, elapsedMs: 0 },
      at("18T17:30"),
    )
    const paused = stopWaiting({ ...first, calendarSnapshot }, at("18T17:50"))
    expect(paused.elapsedMs).toBe(20 * 60_000)
    expect(paused.respondBy).toBeNull()
    const next = resumeWaiting({ ...paused, calendarSnapshot }, at("19T11:00"))
    expect(next.warningAt).toEqual(at("21T09:40"))
    const second = stopWaiting({ ...next, calendarSnapshot }, at("21T09:50"))
    const last = resumeWaiting({ ...second, calendarSnapshot }, at("21T12:00"))
    expect(last.warningAt).toEqual(at("21T12:00"))
    expect(last.respondBy).toEqual(at("21T12:50"))
    expect(last).not.toHaveProperty("overdueNotifiedAt")
  })
})
