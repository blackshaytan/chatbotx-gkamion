import { describe, expect, test } from "vitest"
import {
  countTasksPublicRequest,
  listTasksPublicRequest,
} from "@/features/tasks/schema/public"

describe("tasks queue public request schemas", () => {
  const schemas = [
    ["list", listTasksPublicRequest],
    ["count", countTasksPublicRequest],
  ] as const

  test.each(
    schemas,
  )("%s rejects bucket + due, done/canceled and week bucket", (_, schema) => {
    expect(() => schema.parse({ bucket: "today", due: "today" })).toThrow()
    expect(() => schema.parse({ bucket: "today", status: "done" })).toThrow()
    expect(() =>
      schema.parse({ bucket: "today", status: "canceled" }),
    ).toThrow()
    expect(() => schema.parse({ bucket: "week" })).toThrow()
  })

  test.each(
    schemas,
  )("%s accepts bucket with todo/in_progress/open and due=tomorrow", (_, schema) => {
    for (const status of ["todo", "in_progress", "open"] as const) {
      expect(schema.parse({ bucket: "today", status })).toMatchObject({
        bucket: "today",
        status,
      })
    }
    expect(schema.parse({ due: "tomorrow" })).toMatchObject({
      due: "tomorrow",
    })
  })
})
