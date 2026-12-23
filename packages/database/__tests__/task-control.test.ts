import { expect, test } from "vitest"
import { taskStatuses } from "../src/partials/task"
import {
  requestKinds,
  requestOutcomes,
  requestPhases,
} from "../src/partials/task-control"
import { taskModel } from "../src/schema/task"
import {
  taskRequestKind,
  taskRequestOutcome,
  taskRequestPhase,
} from "../src/schema/task-control"

test("approval is independent of the four existing task statuses", () => {
  expect(taskStatuses.options).toEqual([
    "todo",
    "in_progress",
    "done",
    "canceled",
  ])
  expect(taskModel.requiresReview.default).toBe(false)
  expect(taskModel.needsNewDue.default).toBe(false)
  expect(taskModel.executionAccountedAt.notNull).toBe(false)
})

test("database enums and API contracts agree on the two distinct request types", () => {
  expect(requestKinds.options).toEqual(["review", "decision"])
  expect(requestPhases.options).toEqual([
    "waiting",
    "clarification",
    "resolved",
  ])
  expect(requestOutcomes.options).toEqual([
    "accepted",
    "rework",
    "approved",
    "declined",
  ])
  expect(taskRequestKind.enumValues).toEqual(requestKinds.options)
  expect(taskRequestPhase.enumValues).toEqual(requestPhases.options)
  expect(taskRequestOutcome.enumValues).toEqual(requestOutcomes.options)
})
