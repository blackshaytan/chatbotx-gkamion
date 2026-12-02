/**
 * Exim on this host relays unauthenticated mail only from 127.0.0.1
 * (`relay_from_hosts`); `::1` is not in that list.
 */
const LOOPBACK_HOST = "127.0.0.1"

export const LOCAL_SUBMIT_PORT = 25

export type SmtpSubmitEnv = {
  SMTP_SUBMIT_HOST?: string
  SMTP_SUBMIT_DOMAINS?: string
}

export type SmtpSubmitConfig =
  | { enabled: false }
  | { enabled: true; host: typeof LOOPBACK_HOST; domains: ReadonlySet<string> }

export const parseSmtpSubmitConfig = (env: SmtpSubmitEnv): SmtpSubmitConfig => {
  const host = env.SMTP_SUBMIT_HOST?.trim() ?? ""
  if (!host) {
    return { enabled: false }
  }
  if (host !== LOOPBACK_HOST) {
    throw new Error(
      `SMTP_SUBMIT_HOST must be unset or ${LOOPBACK_HOST}, got "${host}"`,
    )
  }
  const domains = new Set(
    (env.SMTP_SUBMIT_DOMAINS ?? "")
      .split(",")
      .map((domain) => domain.trim().toLowerCase())
      .filter(Boolean),
  )
  if (domains.size === 0) {
    throw new Error(
      "SMTP_SUBMIT_DOMAINS must list at least one sender domain when SMTP_SUBMIT_HOST is set",
    )
  }
  return { enabled: true, host: LOOPBACK_HOST, domains }
}

const SENDER_EMAIL = /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i
const TRAILING_ANGLED_ADDRESS = /<([^>]+)>$/

/**
 * The sender address nodemailer uses as MAIL FROM and that `fromAddressSchema`
 * validates: the trailing `<…>` group, else the whole trimmed value. Anchored
 * so a value that does not end in an address fails closed instead of matching
 * an address embedded elsewhere in the string.
 */
export const extractSmtpSenderAddress = (from: string): string | null => {
  const trimmed = from.trim()
  const angled = trimmed.match(TRAILING_ANGLED_ADDRESS)
  const candidate = (angled?.[1] ?? trimmed).trim()
  if (!SENDER_EMAIL.test(candidate)) {
    return null
  }
  return candidate.toLowerCase()
}

export const resolveLocalSubmitHost = (
  config: SmtpSubmitConfig,
  from: string,
): string | null => {
  if (!config.enabled) {
    return null
  }
  const address = extractSmtpSenderAddress(from)
  if (!address) {
    return null
  }
  const domain = address.slice(address.lastIndexOf("@") + 1)
  return config.domains.has(domain) ? config.host : null
}
