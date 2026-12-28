import { linkGkamionCustomerByPhone } from "@chatbotx.io/business/gkamion"
import type { JobLinkCallbackContactToGkamion } from "@chatbotx.io/worker-config"
import { logger } from "../../lib/logger"

export const linkCallbackContactToGkamion = async (
  data: JobLinkCallbackContactToGkamion["data"],
): Promise<void> => {
  const outcome = await linkGkamionCustomerByPhone(data)
  logger.info(
    { workspaceId: data.workspaceId, contactId: data.contactId, outcome },
    "Callback contact gKamion link finished",
  )
}
