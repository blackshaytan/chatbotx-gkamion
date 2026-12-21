import { describe, expect, test } from "vitest"
import {
  countTasksPublicRequest,
  listTasksPublicRequest,
  queueTasksPublicRequest,
} from "@/features/tasks/schema/public"

describe("tasks queue public request schemas", () => {
  const schemas = [
    ["list", listTasksPublicRequest],
    ["count", countTasksPublicRequest],
  ] as const

  test.each(
    schemas,
  )("%s rejects bucket conflicts, invalid bucket, and untrimmed q", (_, schema) => {
    expect(() => schema.parse({ bucket: "today", due: "today" })).toThrow()
    expect(() => schema.parse({ bucket: "today", status: "done" })).toThrow()
    expect(() =>
      schema.parse({ bucket: "today", status: "canceled" }),
    ).toThrow()
    expect(() => schema.parse({ bucket: "week" })).toThrow()
    expect(() => schema.parse({ q: "" })).toThrow()
    expect(() => schema.parse({ q: "a".repeat(256) })).toThrow()
  })

  test.each(
    schemas,
  )("%s accepts bucket with todo/in_progress/open, due=tomorrow, and trims q", (_, schema) => {
    for (const status of ["todo", "in_progress", "open"] as const) {
      expect(schema.parse({ bucket: "today", status })).toMatchObject({
        bucket: "today",
        status,
      })
    }
    expect(schema.parse({ due: "tomorrow" })).toMatchObject({
      due: "tomorrow",
    })
    expect(schema.parse({ q: "  stock  " })).toMatchObject({ q: "stock" })
  })

  test("queueTasksPublicRequest validates page>1 requires bucket and perPage<=50", () => {
    expect(() => queueTasksPublicRequest.parse({ page: 2 })).toThrow()
    expect(() => queueTasksPublicRequest.parse({ perPage: 51 })).toThrow()
    expect(
      queueTasksPublicRequest.parse({
        bucket: "overdue",
        page: 2,
        perPage: 50,
      }),
    ).toMatchObject({ bucket: "overdue", page: 2, perPage: 50 })
  })
})
