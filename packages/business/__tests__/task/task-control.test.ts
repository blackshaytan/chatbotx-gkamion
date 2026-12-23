import { describe, expect, test } from "vitest"
import { accountExecution } from "../../src/task/execution"
import { taskCalendar } from "../../src/task/work-calendar"

const at = (date: string) => new Date(`2026-12-${date}:00Z`)
const calendar = taskCalendar("manager", "UTC")
const base = {
  status: "in_progress" as const,
  dueAt: at("18T18:30"),
  executionAccountedAt: at("18T18:00"),
  executionOverdueMs: 60_000,
  needsNewDue: false,
}
const now = at("19T11:30")
describe("manager execution time", () => {
  test("counts only 30 minutes Friday and 30 Saturday", () => {
    expect(accountExecution(base, now, calendar, null, {})).toEqual({
      executionAccountedAt: now,
      executionOverdueMs: 61 * 60_000,
      needsNewDue: false,
    })
  })
  test("a deadline passing during review requires a new promise, not a penalty", () => {
    const waitingSince = at("18T18:10")
    const paused = accountExecution(base, now, calendar, waitingSince, {})
    expect(paused).toMatchObject({
      executionOverdueMs: 60_000,
      needsNewDue: true,
    })
    const extended = accountExecution(
      { ...base, ...paused },
      at("19T14:00"),
      calendar,
      null,
      { dueAt: at("21T12:00") },
    )
    expect(extended).toMatchObject({
      needsNewDue: false,
      executionOverdueMs: 60_000,
    })
    expect(
      accountExecution(base, now, calendar, waitingSince, { status: "done" })
        .needsNewDue,
    ).toBe(false)
  })
  test("a late submission preserves prior debt and restarts after clarification", () => {
    const waitingSince = at("18T18:45")
    const paused = accountExecution(
      { ...base, executionAccountedAt: waitingSince },
      now,
      calendar,
      waitingSince,
      {},
    )
    expect(paused).toMatchObject({
      needsNewDue: false,
      executionOverdueMs: 60_000,
    })
    expect(
      accountExecution(
        { ...base, ...paused },
        at("19T12:00"),
        calendar,
        null,
        {},
      ).executionOverdueMs,
    ).toBe(31 * 60_000)
  })
  test("does not invent old history or bill closed intervals", () => {
    expect(
      accountExecution(
        { ...base, executionAccountedAt: null },
        now,
        calendar,
        null,
        {},
      ).executionOverdueMs,
    ).toBe(60_000)
    expect(
      accountExecution({ ...base, status: "done" }, now, calendar, null, {
        status: "in_progress",
      }).executionOverdueMs,
    ).toBe(60_000)
  })
})
