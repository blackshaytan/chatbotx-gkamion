const assert = require("node:assert/strict")
const {
  DEFAULT_SCHEDULE_ROWS,
  indexSchedule,
  moscowAt,
  nextCallWindow,
  toIsoMoscow,
  workingDaysBetween,
} = require("./pvz-schedule")

const index = indexSchedule(DEFAULT_SCHEDULE_ROWS)
const at = (stamp) => new Date(`${stamp}+03:00`)

const windowAt = (stamp) => {
  const result = nextCallWindow(index, at(stamp))
  return {
    openNow: result.openNow,
    callFrom: toIsoMoscow(result.callFrom),
    callUntil: toIsoMoscow(result.callUntil),
  }
}

assert.deepEqual(windowAt("2026-12-23T09:59:00"), {
  openNow: false,
  callFrom: "2026-12-23T10:00:00+03:00",
  callUntil: "2026-12-23T19:00:00+03:00",
})
assert.equal(windowAt("2026-12-23T10:00:00").openNow, true)
assert.equal(
  windowAt("2026-12-23T10:00:00").callFrom,
  "2026-12-23T10:00:00+03:00",
)
assert.equal(
  windowAt("2026-12-23T18:29:00").callUntil,
  "2026-12-23T19:00:00+03:00",
)
assert.equal(
  windowAt("2026-12-23T18:30:00").callFrom,
  "2026-12-23T18:30:00+03:00",
)
assert.deepEqual(windowAt("2026-12-23T18:31:00"), {
  openNow: true,
  callFrom: "2026-12-24T10:00:00+03:00",
  callUntil: "2026-12-24T19:00:00+03:00",
})
assert.deepEqual(windowAt("2026-12-23T19:00:00"), {
  openNow: false,
  callFrom: "2026-12-24T10:00:00+03:00",
  callUntil: "2026-12-24T19:00:00+03:00",
})
assert.equal(
  windowAt("2026-12-26T15:30:00").callFrom,
  "2026-12-26T15:30:00+03:00",
)
assert.deepEqual(windowAt("2026-12-26T15:31:00"), {
  openNow: true,
  callFrom: "2026-12-28T10:00:00+03:00",
  callUntil: "2026-12-28T19:00:00+03:00",
})
assert.deepEqual(windowAt("2026-12-26T16:00:00"), {
  openNow: false,
  callFrom: "2026-12-28T10:00:00+03:00",
  callUntil: "2026-12-28T19:00:00+03:00",
})
assert.equal(
  windowAt("2026-12-27T13:00:00").callFrom,
  "2026-12-28T10:00:00+03:00",
)
assert.deepEqual(windowAt("2026-12-31T12:00:00"), {
  openNow: false,
  callFrom: "2027-01-05T12:00:00+03:00",
  callUntil: "2027-01-05T16:00:00+03:00",
})
assert.deepEqual(windowAt("2027-01-05T11:00:00"), {
  openNow: false,
  callFrom: "2027-01-05T12:00:00+03:00",
  callUntil: "2027-01-05T16:00:00+03:00",
})
assert.equal(
  windowAt("2027-01-05T15:30:00").callFrom,
  "2027-01-05T15:30:00+03:00",
)
assert.equal(
  windowAt("2027-01-05T15:31:00").callFrom,
  "2027-01-06T12:00:00+03:00",
)
assert.equal(
  windowAt("2027-01-08T16:00:00").callFrom,
  "2027-01-11T10:00:00+03:00",
)
assert.throws(() => indexSchedule([]), /empty/)
assert.equal(
  moscowAt("2026-12-23", "10:00").toISOString(),
  at("2026-12-23T10:00:00").toISOString(),
)
assert.equal(
  workingDaysBetween(
    index,
    at("2026-12-23T10:00:00"),
    at("2026-12-25T10:00:00"),
  ),
  2,
)
assert.equal(
  workingDaysBetween(
    index,
    at("2026-12-23T10:00:00"),
    at("2026-12-26T10:00:00"),
  ),
  3,
)

console.log("pvz-schedule tests passed")
