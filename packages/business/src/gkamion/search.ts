import { gkamionAuthHeaders } from "./requests"
import { readGkamionAdminConfig } from "./settings"
import type { GkamionAdminConfig, GkamionCustomerRow } from "./types"

export const searchCustomers = async (
  config: GkamionAdminConfig,
  searchWord: string,
): Promise<GkamionCustomerRow[]> => {
  const url = new URL(`${config.apiBaseUrl}/customers`)
  url.searchParams.set("search_word", searchWord)
  url.searchParams.set("per_page", "10")
  url.searchParams.set("page", "1")

  const response = await fetch(url, {
    method: "GET",
    headers: gkamionAuthHeaders(config),
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) {
    throw new Error(`gKamion customers search failed: HTTP ${response.status}`)
  }
  const body = (await response.json()) as {
    customers?: GkamionCustomerRow[]
    data?: GkamionCustomerRow[]
  }
  const customers = body.customers ?? body.data ?? []
  // A full page may hide another exact match: do not choose from a partial search.
  return Array.isArray(customers) && customers.length < 10 ? customers : []
}

export const searchGkamionCustomers = async (
  searchWord: string,
): Promise<GkamionCustomerRow[]> => {
  const config = readGkamionAdminConfig()
  if (!config) {
    return []
  }
  return await searchCustomers(config, searchWord)
}
