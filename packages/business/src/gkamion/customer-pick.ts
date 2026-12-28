import { usableGkamionPhone, validGkamionCustomerId } from "./identity"
import type { GkamionCustomerRow } from "./types"

export const pickBestCustomer = (
  customers: GkamionCustomerRow[],
  query: { email?: string | null; phoneDigits?: string },
): GkamionCustomerRow | undefined => {
  const email = query.email?.trim().toLowerCase()
  const phone = usableGkamionPhone(query.phoneDigits)
  if (!(email || phone)) {
    return
  }
  const matches = customers.filter((customer) => {
    const emailMatches = Boolean(
      email && customer.email?.trim().toLowerCase() === email,
    )
    const phoneMatches = Boolean(
      phone &&
        [customer.contact?.phone, customer.contact?.cell_phone].some(
          (value) => usableGkamionPhone(value) === phone,
        ),
    )
    return (!email || emailMatches) && (!phone || phoneMatches)
  })
  const byId = new Map(
    matches.flatMap((customer) => {
      const id = validGkamionCustomerId(customer.id)
      return id ? [[id, customer] as const] : []
    }),
  )
  return byId.size === 1 ? byId.values().next().value : undefined
}
