import type { GkamionAdminConfig } from "./types"

const API_V3_SUFFIX_RE = /\/api\/v3\/?$/i
const TRAILING_SLASH_RE = /\/$/

const stripTrailingSlash = (value: string): string =>
  value.replace(TRAILING_SLASH_RE, "")

export const readGkamionAdminConfig = (): GkamionAdminConfig | null => {
  const apiBaseUrl = process.env.GKAMION_BASE_URL?.trim()
  const username = process.env.GKAMION_USERNAME?.trim()
  const password = process.env.GKAMION_PASSWORD?.trim()
  if (!(apiBaseUrl && username && password)) {
    return null
  }
  const cabinetBaseUrl = stripTrailingSlash(
    process.env.GKAMION_CABINET_URL?.trim() ||
      apiBaseUrl.replace(API_V3_SUFFIX_RE, "") ||
      "https://admin.gkamion.ru",
  )
  return {
    apiBaseUrl: stripTrailingSlash(apiBaseUrl),
    username,
    password,
    cabinetBaseUrl,
  }
}

export const isGkamionCabinetConfigured = (): boolean =>
  readGkamionAdminConfig() !== null
