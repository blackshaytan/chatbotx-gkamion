/**
 * The description of a callback task. The writer and the parser live together
 * because the relink of older tasks reads the lines back.
 */

const REPORT_MISSING_REASON = "report_missing"
const REPORT_MISSING_NOTE =
  "Звонок мог состояться: проверьте журнал Novofon перед перезвоном."

const LABELS = {
  reason: "Причина",
  requestType: "Тип заявки",
  phone: "Телефон клиента",
  requestedAt: "Время заявки (МСК)",
  attempts: "Попыток",
} as const

/** `25.12.2026, 10:00:00`, as `toLocaleString("ru-RU")` prints it. */
const MOSCOW_TIME =
  /^(\d{2})\.(\d{2})\.(\d{4}),?\s+(\d{2}):(\d{2})(?::(\d{2}))?$/
/** Bounded so the value always fits the integer column. */
const ATTEMPTS = /^\d{1,6}$/

export type CallbackDescription = {
  reason: string
  requestType: string
  phone: string
  requestedAt: Date
  attempts: number
}

/** What the description still tells; a missing or edited line is `null`. */
export type ParsedCallbackDescription = {
  [Field in keyof CallbackDescription]: CallbackDescription[Field] | null
}

export const buildCallbackDescription = (
  input: CallbackDescription,
): string => {
  const requestedAt = input.requestedAt.toLocaleString("ru-RU", {
    timeZone: "Europe/Moscow",
  })
  return [
    `${LABELS.reason}: ${input.reason}`,
    `${LABELS.requestType}: ${input.requestType}`,
    `${LABELS.phone}: ${input.phone}`,
    `${LABELS.requestedAt}: ${requestedAt}`,
    `${LABELS.attempts}: ${input.attempts}`,
    ...(input.reason === REPORT_MISSING_REASON ? [REPORT_MISSING_NOTE] : []),
  ].join("\n")
}

const parseMoscowTime = (value: string): Date | null => {
  const match = MOSCOW_TIME.exec(value)
  if (!match) {
    return null
  }
  const [, day, month, year, hours, minutes, seconds = "00"] = match
  // Moscow has no daylight saving time.
  const date = new Date(
    `${year}-${month}-${day}T${hours}:${minutes}:${seconds}+03:00`,
  )
  return Number.isNaN(date.getTime()) ? null : date
}

export const parseCallbackDescription = (
  description: string | null,
): ParsedCallbackDescription => {
  const lines = (description ?? "").split("\n").map((line) => line.trim())
  const read = (label: string): string | null => {
    const prefix = `${label}:`
    const line = lines.find((candidate) => candidate.startsWith(prefix))
    return line?.slice(prefix.length).trim() || null
  }
  const requestedAt = read(LABELS.requestedAt)
  const attempts = read(LABELS.attempts)

  return {
    reason: read(LABELS.reason),
    requestType: read(LABELS.requestType),
    phone: read(LABELS.phone),
    requestedAt: requestedAt ? parseMoscowTime(requestedAt) : null,
    attempts: attempts && ATTEMPTS.test(attempts) ? Number(attempts) : null,
  }
}
