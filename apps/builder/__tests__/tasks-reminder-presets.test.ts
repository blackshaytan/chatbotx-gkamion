import { describe, expect, test } from "vitest"
import {
  quickDeadline,
  REMINDER_PRESETS,
  remindAtFromPreset,
} from "@/features/tasks/lib/reminder-presets"

describe("task reminder presets", () => {
  test("lists the available presets", () => {
    expect(REMINDER_PRESETS).toEqual(["min15", "hour1", "day1"])
  })

  test.each([
    ["min15", "2026-10-23T11:45:00.000Z"],
    ["hour1", "2026-10-23T11:00:00.000Z"],
    ["day1", "2026-10-22T12:00:00.000Z"],
  ] as const)("calculates %s before the due date", (preset, expected) => {
    const dueAt = new Date("2026-10-23T12:00:00.000Z")

    expect(remindAtFromPreset(dueAt, preset).toISOString()).toBe(expected)
    expect(dueAt.toISOString()).toBe("2026-10-23T12:00:00.000Z")
  })
})

describe("quickDeadline", () => {
  test("adds 15 and 60 minute offsets", () => {
    const now = new Date("2026-01-15T10:00:00.000Z")
    expect(quickDeadline(now, "min15")).toEqual(
      new Date("2026-01-15T10:15:00.000Z"),
    )
    expect(quickDeadline(now, "hour1")).toEqual(
      new Date("2026-01-15T11:00:00.000Z"),
    )
  })

  test("sets 09:00 next day across month boundary in local time", () => {
    const endOfMonth = new Date(2026, 0, 31, 23, 45)
    expect(quickDeadline(endOfMonth, "tomorrow")).toEqual(
      new Date(2026, 1, 1, 9, 0),
    )
  })
})
