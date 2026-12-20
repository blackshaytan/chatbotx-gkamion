import { logger } from "../logger"
import { reconcileGkamionCustomerForContact } from "./gkamion-customer-link"
import { unifySameClient } from "./merge-same-client"

/**
 * Re-runs same-client linking after a phone, email, or customer-id change.
 * The current card stays when the merge happens in an open dialog.
 */
export const relinkContactIdentity = async (props: {
  workspaceId: string
  contactId: string
  keepContactId?: string
}): Promise<{ survivorContactId: string }> => {
  const keepContactId = props.keepContactId ?? props.contactId
  let survivorContactId = props.contactId
  try {
    const unified = await unifySameClient({
      workspaceId: props.workspaceId,
      contactId: props.contactId,
      keepContactId,
    })
    if (unified) {
      survivorContactId = unified.survivorContactId
    }
  } catch (err) {
    logger.warn(
      {
        err,
        workspaceId: props.workspaceId,
        contactId: props.contactId,
      },
      "Same-client merge failed; keeping this card",
    )
  }
  try {
    const linked = await reconcileGkamionCustomerForContact({
      workspaceId: props.workspaceId,
      contactId: survivorContactId,
      preferContactId: keepContactId,
    })
    if (linked) {
      survivorContactId = linked.survivorContactId
    }
  } catch (err) {
    logger.warn(
      {
        err,
        workspaceId: props.workspaceId,
        contactId: survivorContactId,
      },
      "gKamion customer-id merge failed",
    )
  }
  return { survivorContactId }
}
