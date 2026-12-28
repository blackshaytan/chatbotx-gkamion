// Node-only subpath ("@chatbotx.io/business/gkamion"). Deliberately NOT part of
// the main barrel: the barrel is traced into the builder Edge runtime, and this
// module uses Buffer, fetch and env passwords.
export {
  type GkamionCabinetLinkResult,
  rememberGkamionOrderHistoryLink,
  resolveGkamionCabinetLinkForContact,
} from "./cabinet"
export {
  type GkamionContactLinkOutcome,
  linkGkamionCustomerByPhone,
} from "./contact-link"
export { pickBestCustomer } from "./customer-pick"
export {
  isVerifiedGkamionMethod,
  matchesGkamionCustomerId,
  usableGkamionName,
  usableGkamionPhone,
  validGkamionCustomerId,
} from "./identity"
export { gkamionAdminGet } from "./requests"
export { searchGkamionCustomers } from "./search"
export { isGkamionCabinetConfigured } from "./settings"
