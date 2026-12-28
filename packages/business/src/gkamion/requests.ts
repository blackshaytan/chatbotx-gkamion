import { readGkamionAdminConfig } from "./settings"
import type { GkamionAdminConfig } from "./types"

export const gkamionAuthHeaders = (
  config: GkamionAdminConfig,
): Record<string, string> => ({
  Authorization: `Basic ${Buffer.from(`${config.username}:${config.password}`).toString("base64")}`,
  Accept: "application/json",
})

/** GET against the gKamion admin API. Throws when the call fails. */
export const gkamionAdminGet = async (
  path: string,
  searchParams?: Record<string, string>,
): Promise<unknown> => {
  const config = readGkamionAdminConfig()
  if (!config) {
    throw new Error("gKamion admin API is not configured")
  }
  const url = new URL(
    `${config.apiBaseUrl}${path.startsWith("/") ? path : `/${path}`}`,
  )
  for (const [key, value] of Object.entries(searchParams ?? {})) {
    url.searchParams.set(key, value)
  }
  const response = await fetch(url, {
    method: "GET",
    headers: gkamionAuthHeaders(config),
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) {
    throw new Error(`gKamion ${path} failed: HTTP ${response.status}`)
  }
  return await response.json()
}
