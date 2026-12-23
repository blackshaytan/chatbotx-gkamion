import { parsePhoneNumberFromString } from "libphonenumber-js"

const PHONE_CANDIDATE_RE = /(?:\+?\d[\d\s().-]{8,}\d)/g

/** Russian E.164 (`+7…`) or null. Kazakhstan `+7` numbers are rejected. */
export const normalizeRussianPhone = (raw: string): string | null => {
  const parsed = parsePhoneNumberFromString(raw, "RU")
  if (!parsed || parsed.country !== "RU" || !parsed.number) {
    return null
  }
  return parsed.number
}

export const extractRussianPhones = (text: string): string[] => {
  const found = new Set<string>()
  for (const match of text.matchAll(PHONE_CANDIDATE_RE)) {
    const normalized = normalizeRussianPhone(match[0])
    if (normalized) {
      found.add(normalized)
    }
  }
  return [...found]
}
