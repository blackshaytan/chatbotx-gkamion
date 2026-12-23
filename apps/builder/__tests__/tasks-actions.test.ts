import { describe, expect, test } from "vitest"
import { scheduleChange, statusAction } from "@/features/tasks/lib/task-actions"

describe("statusAction", () => {
  test("returns result for done, update for others", () => {
    expect(statusAction("done")).toBe("result")
    expect(statusAction("todo")).toBe("update")
    expect(statusAction("in_progress")).toBe("update")
  })
})

describe("scheduleChange", () => {
  const now = new Date("2026-06-15T12:00:00Z")
  const due = new Date("2026-06-16T12:00:00Z")
  const remind = new Date("2026-06-16T11:00:00Z")
  const next = new Date("2026-06-17T12:00:00Z")

  test("preserves standalone reminders without dueAt", () => {
    expect(scheduleChange({ dueAt: null, remindAt: remind }, due, now)).toEqual(
      {
        changed: true,
        reminder: remind,
        removeReminder: false,
        reasonRequired: false,
      },
    )
  })

  test("shifts linked reminder normally", () => {
    expect(scheduleChange({ dueAt: due, remindAt: remind }, next, now)).toEqual(
      {
        changed: true,
        reminder: new Date("2026-06-17T11:00:00Z"),
        removeReminder: false,
        reasonRequired: false,
      },
    )
  })

  test("clears reminder and requires reason when deadline is cleared", () => {
    expect(scheduleChange({ dueAt: due, remindAt: remind }, null, now)).toEqual(
      {
        changed: true,
        reminder: null,
        removeReminder: true,
        reasonRequired: true,
      },
    )
  })

  test("requires reason when rescheduling overdue task", () => {
    const overdue = new Date("2026-06-14T12:00:00Z")
    expect(
      scheduleChange({ dueAt: overdue, remindAt: null }, next, now),
    ).toEqual({
      changed: true,
      reminder: null,
      removeReminder: false,
      reasonRequired: true,
    })
  })
})
