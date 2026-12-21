import { describe, expect, test } from "vitest"
import {
  addWorkingMs,
  taskCalendar,
  taskResponseTimes,
  taskScheduleSchema,
  type WorkCalendar,
  workingMs,
} from "../../src/task/work-calendar"

describe("taskCalendar", () => {
  test("rejects invalid zones and unusable calendars before iterating", () => {
    expect(() => taskCalendar("supervisor", "Invalid/Zone")).toThrow()
    expect(() =>
      addWorkingMs(new Date(), 1, { timezone: "UTC", week: [] }),
    ).toThrow()
    expect(() =>
      workingMs(
        new Date(),
        new Date(Number.NaN),
        taskCalendar("manager", "UTC"),
      ),
    ).toThrow()
  })

  test("generates standard supervisor calendar for timezone", () => {
    const cal = taskCalendar("supervisor", "Europe/Moscow")
    expect(cal.timezone).toBe("Europe/Moscow")
    expect(cal.week).toEqual([
      null,
      [540, 1080],
      [540, 1080],
      [540, 1080],
      [540, 1080],
      [540, 1080],
      null,
    ])
  })

  test("generates standard manager calendar including Saturday", () => {
    const cal = taskCalendar("manager", "Europe/Moscow")
    expect(cal.timezone).toBe("Europe/Moscow")
    expect(cal.week).toEqual([
      null,
      [540, 1140],
      [540, 1140],
      [540, 1140],
      [540, 1140],
      [540, 1140],
      [660, 960],
    ])
  })
})

describe("workingMs and addWorkingMs", () => {
  const supervisor = taskCalendar("supervisor", "Europe/Moscow")
  const manager = taskCalendar("manager", "Europe/Moscow")

  test.each([
    ["2026-12-21T14:00", "2026-12-21T16:00"],
    ["2026-12-25T16:00", "2026-12-25T18:00"],
    ["2026-12-25T17:30", "2026-12-28T10:30"],
    ["2026-12-25T18:00", "2026-12-28T11:00"],
    ["2026-12-25T18:30", "2026-12-28T11:00"],
    ["2026-12-26T12:00", "2026-12-28T11:00"],
  ] as const)("supervisor reference interval %s → %s", (start, end) => {
    const from = new Date(`${start}:00+03:00`)
    const to = new Date(`${end}:00+03:00`)
    expect(addWorkingMs(from, 7_200_000, supervisor)).toEqual(to)
    expect(workingMs(from, to, supervisor)).toBe(7_200_000)
  })

  test("manager works Saturday 11:00-16:00 and Friday 18:00-19:00, supervisor does not", () => {
    const satStart = new Date("2026-12-26T12:00:00+03:00")
    const satEnd = new Date("2026-12-26T13:00:00+03:00")
    expect(workingMs(satStart, satEnd, manager)).toBe(3_600_000)
    expect(workingMs(satStart, satEnd, supervisor)).toBe(0)

    const friStart = new Date("2026-12-25T18:00:00+03:00")
    const friEnd = new Date("2026-12-25T19:00:00+03:00")
    expect(workingMs(friStart, friEnd, manager)).toBe(3_600_000)
    expect(workingMs(friStart, friEnd, supervisor)).toBe(0)
  })

  test("handles sub-second millisecond precision", () => {
    const from = new Date("2026-12-21T10:00:00.123+03:00")
    const to = new Date("2026-12-21T10:00:01.456+03:00")
    expect(workingMs(from, to, supervisor)).toBe(1333)
    expect(addWorkingMs(from, 1333, supervisor)).toEqual(to)
  })

  test("returns original time when adding zero or negative ms", () => {
    const from = new Date("2026-12-21T10:00:00+03:00")
    expect(addWorkingMs(from, 0, supervisor)).toEqual(from)
    expect(addWorkingMs(from, -1000, supervisor)).toEqual(from)
  })

  test("handles pause after 45 minutes and 75 minutes remainder", () => {
    const start = new Date("2026-12-25T17:15:00+03:00")
    const pausedAt = new Date("2026-12-25T18:00:00+03:00")
    expect(workingMs(start, pausedAt, supervisor)).toBe(45 * 60_000)

    const remainderMs = 75 * 60_000
    const resumedDue = addWorkingMs(pausedAt, remainderMs, supervisor)
    expect(resumedDue).toEqual(new Date("2026-12-28T10:15:00+03:00"))
    expect(workingMs(pausedAt, resumedDue, supervisor)).toBe(remainderMs)
  })

  test("handles daylight saving time transition correctly by day", () => {
    const berlinSupervisor: WorkCalendar = {
      timezone: "Europe/Berlin",
      week: [
        null,
        [540, 1080],
        [540, 1080],
        [540, 1080],
        [540, 1080],
        [540, 1080],
        null,
      ],
    }
    // Berlin transitions from UTC+1 to UTC+2 on Sun 2026-03-29
    const friBeforeDst = new Date("2026-03-27T17:00:00+01:00")
    const monAfterDst = addWorkingMs(
      friBeforeDst,
      2 * 3_600_000,
      berlinSupervisor,
    )
    expect(monAfterDst).toEqual(new Date("2026-03-30T10:00:00+02:00"))
    expect(workingMs(friBeforeDst, monAfterDst, berlinSupervisor)).toBe(
      2 * 3_600_000,
    )
  })
})

describe("taskScheduleSchema", () => {
  const validWeek = [
    null,
    [540, 1080] as const,
    [540, 1080] as const,
    [540, 1080] as const,
    [540, 1080] as const,
    [540, 1080] as const,
    null,
  ]

  test("accepts valid manager and supervisor schedule with positive limits", () => {
    const result = taskScheduleSchema.safeParse({
      managerWeek: validWeek,
      supervisorWeek: validWeek,
      warningMinutes: 60,
      responseMinutes: 120,
    })
    expect(result.success).toBe(true)
  })

  test("rejects when warningMinutes is equal or greater than responseMinutes", () => {
    expect(
      taskScheduleSchema.safeParse({
        managerWeek: validWeek,
        supervisorWeek: validWeek,
        warningMinutes: 120,
        responseMinutes: 120,
      }).success,
    ).toBe(false)
    expect(
      taskScheduleSchema.safeParse({
        managerWeek: validWeek,
        supervisorWeek: validWeek,
        warningMinutes: 130,
        responseMinutes: 120,
      }).success,
    ).toBe(false)
  })

  test("rejects zero or negative duration limits", () => {
    expect(
      taskScheduleSchema.safeParse({
        managerWeek: validWeek,
        supervisorWeek: validWeek,
        warningMinutes: 0,
        responseMinutes: 120,
      }).success,
    ).toBe(false)
  })

  test("rejects invalid shift bounds", () => {
    const invertedWeek = [
      null,
      [1080, 540] as const,
      null,
      null,
      null,
      null,
      null,
    ]
    expect(
      taskScheduleSchema.safeParse({
        managerWeek: invertedWeek,
        supervisorWeek: validWeek,
        warningMinutes: 60,
        responseMinutes: 120,
      }).success,
    ).toBe(false)

    const outOfBoundsWeek = [
      null,
      [-10, 1080] as const,
      null,
      null,
      null,
      null,
      null,
    ]
    expect(
      taskScheduleSchema.safeParse({
        managerWeek: outOfBoundsWeek,
        supervisorWeek: validWeek,
        warningMinutes: 60,
        responseMinutes: 120,
      }).success,
    ).toBe(false)
  })

  test("rejects schedule without any working shifts in a week", () => {
    const emptyWeek = [null, null, null, null, null, null, null]
    expect(
      taskScheduleSchema.safeParse({
        managerWeek: emptyWeek,
        supervisorWeek: validWeek,
        warningMinutes: 60,
        responseMinutes: 120,
      }).success,
    ).toBe(false)
  })
})

describe("taskResponseTimes", () => {
  const supervisor = taskCalendar("supervisor", "Europe/Moscow")

  test.each([
    60, 120,
  ])("resuming at the exact %i minute threshold", (minutes) => {
    const from = new Date("2026-12-21T10:00:00+03:00")
    const key = minutes === 60 ? "warningAt" : "respondBy"
    expect(
      taskResponseTimes(from, minutes * 60_000 - 1, supervisor)[key].getTime(),
    ).toBe(from.getTime() + 1)
    expect(taskResponseTimes(from, minutes * 60_000, supervisor)[key]).toEqual(
      from,
    )
  })

  test("computes warningAt and respondBy from zero elapsed time", () => {
    const from = new Date("2026-12-21T10:00:00+03:00")
    const times = taskResponseTimes(from, 0, supervisor, {
      warningMinutes: 60,
      responseMinutes: 120,
    })
    expect(times.warningAt).toEqual(new Date("2026-12-21T11:00:00+03:00"))
    expect(times.respondBy).toEqual(new Date("2026-12-21T12:00:00+03:00"))
  })

  test("accounts for partial elapsed time", () => {
    const from = new Date("2026-12-21T10:00:00+03:00")
    const elapsedMs = 45 * 60_000
    const times = taskResponseTimes(from, elapsedMs, supervisor, {
      warningMinutes: 60,
      responseMinutes: 120,
    })
    expect(times.warningAt).toEqual(new Date("2026-12-21T10:15:00+03:00"))
    expect(times.respondBy).toEqual(new Date("2026-12-21T11:15:00+03:00"))
  })

  test("sets warningAt to from when warning threshold is already reached", () => {
    const from = new Date("2026-12-21T10:00:00+03:00")
    const elapsedMs = 70 * 60_000
    const times = taskResponseTimes(from, elapsedMs, supervisor, {
      warningMinutes: 60,
      responseMinutes: 120,
    })
    expect(times.warningAt).toEqual(from)
    expect(times.respondBy).toEqual(new Date("2026-12-21T10:50:00+03:00"))
  })

  test("sets both warningAt and respondBy to from when response threshold is reached", () => {
    const from = new Date("2026-12-21T10:00:00+03:00")
    const elapsedMs = 125 * 60_000
    const times = taskResponseTimes(from, elapsedMs, supervisor, {
      warningMinutes: 60,
      responseMinutes: 120,
    })
    expect(times.warningAt).toEqual(from)
    expect(times.respondBy).toEqual(from)
  })
})
