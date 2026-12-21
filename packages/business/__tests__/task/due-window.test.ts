import { taskBuckets } from "@chatbotx.io/database/partials"
import { describe, expect, test } from "vitest"
import { queueWindow, resolveTaskDueWindow } from "../../src/task/due-window"

const now = new Date("2026-10-23T20:30:00Z")
const moscow = "Europe/Moscow"

describe("resolveTaskDueWindow and queueWindow", () => {
  test.each([
    { dueAt: new Date(now.getTime() - 1), expected: ["overdue"] },
    { dueAt: now, expected: ["today"] },
    { dueAt: new Date("2026-10-23T21:00:00Z"), expected: ["tomorrow"] },
    { dueAt: new Date("2026-10-24T21:00:00Z"), expected: [] },
    { dueAt: null, expected: ["none"] },
  ])("assigns $dueAt to at most one bucket", ({ dueAt, expected }) => {
    const matches = taskBuckets.options.filter((bucket) => {
      const { dueFrom, dueBefore, withoutDue } = queueWindow(
        bucket,
        now,
        moscow,
      )
      if (dueAt === null || withoutDue) {
        return dueAt === null && withoutDue
      }
      return (!dueFrom || dueAt >= dueFrom) && (!dueBefore || dueAt < dueBefore)
    })
    expect(matches).toEqual(expected)
  })

  test("rest of today differs from full calendar day", () => {
    const next = new Date("2026-10-23T21:00:00Z")
    expect(queueWindow("today", now, moscow)).toEqual({
      dueFrom: now,
      dueBefore: next,
      openOnly: true,
    })
    expect(
      resolveTaskDueWindow({ due: "tomorrow", now, timezone: moscow }),
    ).toEqual({
      dueFrom: next,
      dueBefore: new Date("2026-10-24T21:00:00Z"),
    })
  })

  test.each([
    ["overdue", { dueBefore: now, openOnly: true }],
    [
      "tomorrow",
      {
        dueFrom: new Date("2026-10-23T21:00:00Z"),
        dueBefore: new Date("2026-10-24T21:00:00Z"),
        openOnly: true,
      },
    ],
    ["none", { withoutDue: true, openOnly: true }],
  ] as const)("queueWindow handles bucket %s", (bucket, expected) => {
    expect(queueWindow(bucket, now, moscow)).toEqual(expected)
  })

  test.each([
    ["overdue", { dueBefore: now, openOnly: true }],
    [
      "today",
      {
        dueFrom: new Date("2026-10-22T21:00:00Z"),
        dueBefore: new Date("2026-10-23T21:00:00Z"),
      },
    ],
    [
      "week",
      {
        dueFrom: new Date("2026-10-23T00:00:00Z"),
        dueBefore: new Date("2026-10-30T00:00:00Z"),
      },
    ],
    ["none", { withoutDue: true }],
  ] as const)("resolveTaskDueWindow handles due %s", (due, expected) => {
    const tz = due === "today" ? moscow : "UTC"
    expect(resolveTaskDueWindow({ due, now, timezone: tz })).toEqual(expected)
  })

  test.each([
    [
      "month boundary",
      new Date("2026-10-31T12:00:00Z"),
      "UTC",
      new Date("2026-11-01T00:00:00Z"),
      new Date("2026-11-02T00:00:00Z"),
    ],
    [
      "autumn DST 25h day",
      new Date("2026-10-24T12:00:00Z"),
      "Europe/London",
      new Date("2026-10-24T23:00:00Z"),
      new Date("2026-10-26T00:00:00Z"),
    ],
    [
      "spring DST 23h day",
      new Date("2026-03-07T12:00:00Z"),
      "America/New_York",
      new Date("2026-03-08T05:00:00Z"),
      new Date("2026-03-09T04:00:00Z"),
    ],
  ])("tomorrow window handles %s", (_, testNow, tz, dueFrom, dueBefore) => {
    expect(
      resolveTaskDueWindow({ due: "tomorrow", now: testNow, timezone: tz }),
    ).toEqual({ dueFrom, dueBefore })
  })

  test.each([
    [
      "exact midnight",
      new Date("2026-10-22T21:00:00Z"),
      new Date("2026-10-22T21:00:00Z"),
    ],
    [
      "1 ms before midnight",
      new Date("2026-10-23T20:59:59.999Z"),
      new Date("2026-10-23T20:59:59.999Z"),
    ],
  ])("queueWindow today sets dueFrom to now at %s", (_, testNow, expectedFrom) => {
    expect(queueWindow("today", testNow, moscow)).toEqual({
      dueFrom: expectedFrom,
      dueBefore: new Date("2026-10-23T21:00:00Z"),
      openOnly: true,
    })
  })
})
