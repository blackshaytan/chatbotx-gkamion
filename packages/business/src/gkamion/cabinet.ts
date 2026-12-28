import { getChildLogger } from "@chatbotx.io/logger"
import { contactCustomFieldService } from "../contact-custom-field/service"
import { type ContactAccessScope, contactService } from "../contact/service"
import { customFieldService } from "../custom-field/service"
import {
  GKAMION_CUSTOMER_ID_FIELD,
  GKAMION_VERIFIED_FIELD,
  readGkamionContactFields,
} from "../external-agent/input"
import { externalCrmService } from "../external-crm/service"
import { pickBestCustomer } from "./customer-pick"
import {
  isVerifiedGkamionMethod,
  matchesGkamionCustomerId,
  usableGkamionPhone,
  validGkamionCustomerId,
} from "./identity"
import { gkamionAdminGet } from "./requests"
import { searchCustomers } from "./search"
import { readGkamionAdminConfig } from "./settings"
import type { GkamionAdminConfig } from "./types"

const log = getChildLogger("gkamion-cabinet")

export type GkamionCabinetLinkResult =
  | { status: "ok"; customerId: string; url: string }
  | { status: "not_found" }
  | {
      status: "unavailable"
      reason: "not_configured" | "missing_identifiers"
    }

const ORDER_HISTORY_VERIFIED = "order_history"

const buildCabinetUrl = (cabinetBaseUrl: string, customerId: string): string =>
  `${cabinetBaseUrl}/customers/${customerId}`

/**
 * Store the customer id already proven by a gKamion order so the cabinet and
 * the agent read the same link. Unchanged values are not rewritten.
 */
export const rememberGkamionOrderHistoryLink = async (input: {
  workspaceId: string
  contactId: string
  customerId: string
}): Promise<void> => {
  try {
    const [idField, verifiedField] = await Promise.all([
      customFieldService.findByKey({
        workspaceId: input.workspaceId,
        key: GKAMION_CUSTOMER_ID_FIELD,
      }),
      customFieldService.findByKey({
        workspaceId: input.workspaceId,
        key: GKAMION_VERIFIED_FIELD,
      }),
    ])
    if (!(idField && verifiedField)) {
      return
    }
    await contactCustomFieldService.setValues({
      workspaceId: input.workspaceId,
      contactId: input.contactId,
      fields: [
        { customFieldId: idField.id, value: input.customerId },
        { customFieldId: verifiedField.id, value: ORDER_HISTORY_VERIFIED },
      ],
    })
  } catch (err) {
    log.error(
      { err, contactId: input.contactId, workspaceId: input.workspaceId },
      "Failed to store gKamion cabinet link",
    )
  }
}

const openLinkedCustomer = async (
  config: GkamionAdminConfig,
  customerId: string,
): Promise<GkamionCabinetLinkResult> => {
  try {
    const body = await gkamionAdminGet(`/customers/${customerId}`)
    if (!matchesGkamionCustomerId(body, customerId)) {
      return { status: "not_found" }
    }
    return {
      status: "ok",
      customerId,
      url: buildCabinetUrl(config.cabinetBaseUrl, customerId),
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes("HTTP 404")) {
      return { status: "not_found" }
    }
    throw err
  }
}

/**
 * Resolve a verified binding first, then the customer already stored with the
 * contact's orders, otherwise require a unique exact phone/email match.
 */
export const resolveGkamionCabinetLinkForContact = async (input: {
  workspaceId: string
  contactId: string
  accessScope?: ContactAccessScope
}): Promise<GkamionCabinetLinkResult> => {
  const config = readGkamionAdminConfig()
  if (!config) {
    return { status: "unavailable", reason: "not_configured" }
  }

  const contact = await contactService.findByIdOrFail({
    workspaceId: input.workspaceId,
    id: input.contactId,
    accessScope: input.accessScope,
  })
  const fields = await contactCustomFieldService.listWithDefinitions({
    contactId: input.contactId,
  })
  const link = readGkamionContactFields(fields)
  if (isVerifiedGkamionMethod(link.gkamionVerified)) {
    const customerId = validGkamionCustomerId(link.gkamionCustomerId)
    if (!customerId) {
      return { status: "not_found" }
    }
    return await openLinkedCustomer(config, customerId)
  }

  const linkedCustomerId = validGkamionCustomerId(
    await externalCrmService.findLinkedCustomerId({
      workspaceId: input.workspaceId,
      contactId: input.contactId,
    }),
  )
  if (linkedCustomerId) {
    const linked = await openLinkedCustomer(config, linkedCustomerId)
    if (linked.status === "ok") {
      await rememberGkamionOrderHistoryLink({
        workspaceId: input.workspaceId,
        contactId: input.contactId,
        customerId: linkedCustomerId,
      })
    }
    return linked
  }

  const email = contact.email?.trim() || null
  const phoneDigits = usableGkamionPhone(contact.phoneNumber)?.slice(1) ?? ""

  if (!(email || phoneDigits.length >= 10)) {
    return { status: "unavailable", reason: "missing_identifiers" }
  }

  // Prefer phone digits (stable) then email — both work with search_word.
  const searchTerms = [
    phoneDigits.length >= 10 ? phoneDigits : null,
    email,
  ].filter((term): term is string => Boolean(term))

  try {
    for (const searchWord of searchTerms) {
      const customers = await searchCustomers(config, searchWord)
      const match = pickBestCustomer(customers, {
        email,
        phoneDigits: phoneDigits.length >= 10 ? phoneDigits : undefined,
      })
      if (match?.id != null) {
        const customerId = String(match.id)
        return {
          status: "ok",
          customerId,
          url: buildCabinetUrl(config.cabinetBaseUrl, customerId),
        }
      }
    }
    return { status: "not_found" }
  } catch (err) {
    log.error(
      { err, contactId: input.contactId, workspaceId: input.workspaceId },
      "Failed to resolve gKamion cabinet link",
    )
    throw err
  }
}
