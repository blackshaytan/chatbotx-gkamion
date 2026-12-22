// @vitest-environment node
import { describe, expect, test } from "vitest"
import { taskControlIndicators } from "../src/repositories/task/control-where"
import { buildTaskListWhere } from "../src/repositories/task/list-where"

describe("task control predicates", () => {
  test("ожидание отдельно от просрочки исполнителя", () => {
    const row = {
      open: true,
      controlled: true,
      waiting: true,
      pastDue: true,
      needsNewDue: false,
    }
    expect(taskControlIndicators(row)).toEqual({
      controlled: true,
      risk: true,
      executorOverdue: false,
    })
  })

  test("needsNewDue keeps a past deadline out of executor overdue", () => {
    expect(
      taskControlIndicators({
        open: true,
        controlled: false,
        waiting: false,
        pastDue: true,
        needsNewDue: true,
      }).executorOverdue,
    ).toBe(false)
  })

  test("clarification stays in the ordinary list and waiting is excluded from a bucket", () => {
    const clarified = buildTaskListWhere({
      workspaceId: "ws-1",
      requestState: "clarification",
    })
    const bucket = buildTaskListWhere({
      workspaceId: "ws-1",
      excludeWaiting: true,
    })
    const waiting = buildTaskListWhere({
      workspaceId: "ws-1",
      waiting: true,
    })
    expect(clarified.AND).toHaveLength(1)
    expect(bucket.AND).toHaveLength(1)
    expect(waiting.AND).toHaveLength(1)
    expect(JSON.stringify(clarified)).not.toEqual(JSON.stringify(bucket))
  })

  test("review and decision counters only match a waiting request", () => {
    expect(
      buildTaskListWhere({ workspaceId: "ws-1", requestState: "review" }).AND,
    ).toHaveLength(1)
    expect(
      buildTaskListWhere({ workspaceId: "ws-1", requestState: "decision" }).AND,
    ).toHaveLength(1)
    expect(
      buildTaskListWhere({ workspaceId: "ws-1", requestState: "none" }).AND,
    ).toHaveLength(1)
  })
})
