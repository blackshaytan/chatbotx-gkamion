import { toLoggableDatabaseError } from "@chatbotx.io/database/client"
import { getChildLogger } from "@chatbotx.io/logger"
import { contactService } from "../contact/service"
import { contactCustomFieldService } from "../contact-custom-field/service"
import { readGkamionContactFields } from "../external-agent/input"
import { externalCrmService } from "../external-crm/service"
import { pickBestCustomer } from "./customer-pick"
import {
  matchesGkamionCustomerId,
  usableGkamionName,
  usableGkamionPhone,
  validGkamionCustomerId,
} from "./identity"
import { gkamionAdminGet } from "./requests"
import { searchCustomers } from "./search"
import { readGkamionAdminConfig } from "./settings"
import type { GkamionAdminConfig, GkamionCustomerRow } from "./types"

const log = getChildLogger("gkamion-contact-link")

export type GkamionContactLinkOutcome =
  | "linked"
  | "contact_already_linked"
  | "customer_claimed"
  /** Nobody, or more than one customer, has the phone. */
  | "no_unique_customer"
  | "contact_not_found"
  | "no_phone"
  | "not_configured"

/** The only customer with this phone, read in full so it carries the names. */
const findCustomerByPhone = async (
  config: GkamionAdminConfig,
  phoneDigits: string,
): Promise<GkamionCustomerRow | null> => {
  const match = pickBestCustomer(await searchCustomers(config, phoneDigits), {
    phoneDigits,
  })
  const customerId = validGkamionCustomerId(match?.id)
  if (!customerId) {
    return null
  }
  const body = await gkamionAdminGet(`/customers/${customerId}`)
  if (!matchesGkamionCustomerId(body, customerId)) {
    return null
  }
  const record = body as { customer?: GkamionCustomerRow }
  return record.customer ?? (body as GkamionCustomerRow)
}

const linkByPhone = async (input: {
  workspaceId: string
  contactId: string
}): Promise<GkamionContactLinkOutcome> => {
  const { workspaceId, contactId } = input
  const config = readGkamionAdminConfig()
  if (!config) {
    return "not_configured"
  }
  const contact = await contactService.findById({ workspaceId, id: contactId })
  if (!contact) {
    return "contact_not_found"
  }

  const [linkedCustomerId, fields] = await Promise.all([
    externalCrmService.findLinkedCustomerId(input),
    contactCustomFieldService.listWithDefinitions({ contactId }),
  ])
  if (
    linkedCustomerId ||
    readGkamionContactFields(fields).gkamionCustomerId?.trim()
  ) {
    return "contact_already_linked"
  }

  const phoneDigits = usableGkamionPhone(contact.phoneNumber)?.slice(1)
  if (!phoneDigits) {
    return "no_phone"
  }
  const customer = await findCustomerByPhone(config, phoneDigits)
  const customerId = validGkamionCustomerId(customer?.id)
  if (!customerId) {
    return "no_unique_customer"
  }

  const outcome = await externalCrmService.linkCustomerIfUnclaimed({
    workspaceId,
    contactId,
    externalCustomerId: customerId,
    firstName: usableGkamionName(customer?.name),
    lastName: usableGkamionName(customer?.family_name),
  })
  if (outcome === "customer_claimed") {
    log.warn(
      { workspaceId, contactId, externalCustomerId: customerId },
      "gKamion customer belongs to another contact; nothing changed",
    )
  }
  return outcome
}

/**
 * Binds a contact to the one gKamion customer with its phone. It never merges
 * contacts, never moves an existing link and only fills empty names. Throws
 * when gKamion or the database fails, so that the job is retried.
 */
export const linkGkamionCustomerByPhone = async (input: {
  workspaceId: string
  contactId: string
}): Promise<GkamionContactLinkOutcome> => {
  try {
    return await linkByPhone(input)
  } catch (err) {
    // Both can quote data with the phone: a broken response body or query params.
    throw err instanceof SyntaxError
      ? new Error("gKamion returned invalid JSON")
      : toLoggableDatabaseError(err)
  }
}
