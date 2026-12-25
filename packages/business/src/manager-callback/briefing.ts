export const MANAGER_CALLBACK_PURPOSE_MAX = 120
export const MANAGER_CALLBACK_ADVICE_MAX = 160
export const MANAGER_CALLBACK_TONES = [
  "calm",
  "tense",
  "irritated",
  "angry",
  "unclear",
] as const
export const MANAGER_CALLBACK_IMPORTANCE = [
  "low",
  "normal",
  "high",
  "urgent",
] as const

export type ManagerCallbackTone = (typeof MANAGER_CALLBACK_TONES)[number]
export type ManagerCallbackImportance =
  (typeof MANAGER_CALLBACK_IMPORTANCE)[number]

const TONE_SPEECH: Record<ManagerCallbackTone, string> = {
  calm: "Клиент спокоен",
  tense: "Клиент напряжён",
  irritated: "Клиент раздражён",
  angry: "Клиент говорит резко",
  unclear: "Тон не определён",
}

const IMPORTANCE_SPEECH: Record<ManagerCallbackImportance, string> = {
  low: "низкая",
  normal: "обычная",
  high: "высокая",
  urgent: "срочная",
}

const URL_RE = /https?:\/\/\S+/gi
const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi
const PHONE_RE = /(?:\+?\d[\d\s().-]{8,}\d)/g
const MARKUP_RE = /[*_`~#<>|[\]{}]/g
const WHITESPACE_RE = /\s+/g

const MOSCOW_OFFSET_MS = 3 * 60 * 60 * 1000
const WEEKDAY_IN = [
  "в воскресенье",
  "в понедельник",
  "во вторник",
  "в среду",
  "в четверг",
  "в пятницу",
  "в субботу",
] as const
const MONTH_GENITIVE = [
  "января",
  "февраля",
  "марта",
  "апреля",
  "мая",
  "июня",
  "июля",
  "августа",
  "сентября",
  "октября",
  "ноября",
  "декабря",
] as const

export const sanitizeBriefingField = (
  value: string,
  maxLength: number,
): string =>
  value
    .replace(URL_RE, " ")
    .replace(EMAIL_RE, " ")
    .replace(PHONE_RE, " ")
    .replace(MARKUP_RE, " ")
    .replace(WHITESPACE_RE, " ")
    .trim()
    .slice(0, maxLength)
    .trim()

export const buildManagerCallbackBriefing = (input: {
  purpose: string
  clientTone: ManagerCallbackTone
  importance: ManagerCallbackImportance
  advice: string
}): string => {
  const purpose = sanitizeBriefingField(
    input.purpose,
    MANAGER_CALLBACK_PURPOSE_MAX,
  )
  const advice = sanitizeBriefingField(
    input.advice,
    MANAGER_CALLBACK_ADVICE_MAX,
  )
  return `Обратный звонок из чата. Вопрос: ${purpose}. ${TONE_SPEECH[input.clientTone]}. Важность ${IMPORTANCE_SPEECH[input.importance]}. Совет: ${advice}.`
}

type MoscowParts = {
  year: number
  month: number
  day: number
  weekday: number
  hour: number
  minute: number
}

const moscowParts = (value: Date): MoscowParts => {
  const shifted = new Date(value.getTime() + MOSCOW_OFFSET_MS)
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth(),
    day: shifted.getUTCDate(),
    weekday: shifted.getUTCDay(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
  }
}

const sameMoscowDay = (left: Date, right: Date): boolean => {
  const a = moscowParts(left)
  const b = moscowParts(right)
  return a.year === b.year && a.month === b.month && a.day === b.day
}

const formatHm = (value: Date): string => {
  const parts = moscowParts(value)
  return `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`
}

const formatDayLabel = (value: Date): string => {
  const parts = moscowParts(value)
  return `${WEEKDAY_IN[parts.weekday]}, ${parts.day} ${MONTH_GENITIVE[parts.month]}`
}

/**
 * Client-facing promise built only from the window n8n returned.
 * ChatbotX does not compute the pickup-point schedule itself.
 */
export const formatManagerCallbackClientMessage = (input: {
  now: Date
  openNow: boolean
  callFrom: Date
  callUntil: Date
}): string => {
  const until = formatHm(input.callUntil)
  if (input.openNow && sameMoscowDay(input.now, input.callFrom)) {
    return `Менеджер перезвонит вам сегодня до ${until} по Москве.`
  }
  const when = `${formatDayLabel(input.callFrom)}, с ${formatHm(input.callFrom)} до ${until} по Москве`
  if (input.openNow) {
    return `Сегодня менеджер уже не успеет позвонить. Он перезвонит ${when}.`
  }
  return `Сейчас пункт выдачи закрыт, поэтому звонка сейчас не будет. Менеджер перезвонит ${when}.`
}

export const moscowDayKey = (value: Date): string => {
  const parts = moscowParts(value)
  return `${parts.year}-${String(parts.month + 1).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`
}
