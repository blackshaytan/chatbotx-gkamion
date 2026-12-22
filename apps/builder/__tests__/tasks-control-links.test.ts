import { describe, expect, test } from "vitest"
import { controlLink } from "@/features/tasks/lib/control-links"

describe("controlLink", () => {
  test("команда не превращается в персональную выборку", () => {
    expect(controlLink("unclaimed", { assigneeTeamId: "5" })).toBe(
      "view=control&metric=unclaimed&page=1&assigneeTeamId=5",
    )
  })

  test("счётчик открывает свой фильтр и сбрасывает страницу", () => {
    expect(controlLink("review")).toBe("view=control&metric=review&page=1")
    expect(controlLink("executorOverdue", { assigneeUserId: "9" })).toBe(
      "view=control&metric=executorOverdue&page=1&assigneeUserId=9",
    )
  })
})
