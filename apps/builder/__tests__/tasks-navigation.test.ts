import { describe, expect, test } from "vitest"
import type { SessionTask } from "@/features/tasks/lib/task-actions"
import {
  bucketList,
  changeConversation,
  compareTasks,
  inboxHref,
  isOpenConversationTask,
  visibleConversation,
} from "@/features/tasks/lib/task-navigation"

describe("visibleConversation & inboxHref", () => {
  test("returns undefined / null for hidden or missing conversation target", () => {
    expect(visibleConversation([])).toBeUndefined()
    expect(
      visibleConversation([
        { type: "conversation", hidden: true, id: "c1" },
        { type: "contact", hidden: false, id: "cnt1" },
      ]),
    ).toBeUndefined()
    expect(
      inboxHref("w1", "t1", [{ type: "conversation", hidden: true, id: "c1" }]),
    ).toBeNull()
  })

  test("resolves visible chat without contact target", () => {
    const targets = [{ type: "conversation" as const, hidden: false, id: "c1" }]
    expect(visibleConversation(targets)).toBe("c1")
    expect(inboxHref("w1", "t1", targets)).toBe(
      "/space/w1/inbox?conversationId=c1&task=t1",
    )
  })
})

describe("bucketList", () => {
  test("resets filters and pagination for selected tab and bucket", () => {
    expect(bucketList("mine", "today")).toEqual({
      view: "list",
      tab: "mine",
      bucket: "today",
      status: "open",
      page: 1,
      due: null,
      priority: null,
      q: null,
      assigneeTeamId: null,
      assigneeUserId: null,
      requestState: null,
      task: null,
    })
  })
})

describe("changeConversation", () => {
  const query = "conversationId=c1&task=t1"

  test("keeps task when conversation is unchanged", () => {
    expect(changeConversation(query, "c1")).toBe("conversationId=c1&task=t1")
  })

  test("clears task when conversation changes", () => {
    expect(changeConversation(query, "c2")).toBe("conversationId=c2")
  })

  test("clears conversation and task when target is null", () => {
    expect(changeConversation(query, null)).toBe("")
  })

  test("shows only an open task with a visible target matching the active chat", () => {
    const task = {
      status: "todo",
      targets: [{ type: "conversation", id: "c1", hidden: false, label: null }],
    } as SessionTask
    expect(isOpenConversationTask(task, "c1")).toBe(true)
    expect(isOpenConversationTask(task, "c2")).toBe(false)
    expect(isOpenConversationTask({ ...task, status: "done" }, "c1")).toBe(
      false,
    )
    expect(
      isOpenConversationTask(
        { ...task, targets: [{ ...task.targets[0], hidden: true }] },
        "c1",
      ),
    ).toBe(false)
  })
})

describe("compareTasks", () => {
  const makeTask = (overrides: Partial<SessionTask> = {}): SessionTask =>
    ({
      id: "t1",
      dueAt: null,
      priority: "normal",
      createdAt: new Date("2026-01-01T00:00:00Z"),
      ...overrides,
    }) as SessionTask

  test("compares by deadline, priority, createdAt, and id", () => {
    // 1. Deadline (earlier first, due before no due)
    const earlier = makeTask({ dueAt: new Date("2026-06-01") })
    const later = makeTask({ dueAt: new Date("2026-06-02") })
    const noDue = makeTask({ dueAt: null })
    expect(compareTasks(earlier, later)).toBeLessThan(0)
    expect(compareTasks(earlier, noDue)).toBeLessThan(0)

    // 2. Priority (urgent > low when deadlines tie)
    const urgent = makeTask({ priority: "urgent" })
    const low = makeTask({ priority: "low" })
    expect(compareTasks(urgent, low)).toBeLessThan(0)

    // 3. CreatedAt (newer first when deadline and priority tie)
    const newer = makeTask({ createdAt: new Date("2026-06-02") })
    const older = makeTask({ createdAt: new Date("2026-06-01") })
    expect(compareTasks(newer, older)).toBeLessThan(0)

    // 4. Id (length and locale tiebreaker)
    const longerId = makeTask({ id: "task-long" })
    const shorterId = makeTask({ id: "task-1" })
    expect(compareTasks(longerId, shorterId)).toBeLessThan(0)
  })
})
