import { runPoll } from "@chatbotx.io/connections"
import {
  IntegrationJobAction,
  integrationQueue,
  type LowJobPollChannel,
} from "@chatbotx.io/worker-config"
import { logger } from "../../lib/logger"
import { reconcileOutgoingConfirm } from "./reconcile-outgoing-confirm"

export const pollChannel = async (
  data: LowJobPollChannel["data"],
): Promise<void> => {
  const result = await runPoll({
    ...data,
    enqueue: async (job) => {
      await integrationQueue.add(IntegrationJobAction.incomingMessage, {
        type: IntegrationJobAction.incomingMessage,
        data: job,
      })
    },
  })
  if (result.status === "ok" && result.events > 0) {
    logger.info(
      { ...data, events: result.events },
      "channel poll enqueued events",
    )
  }
  // Even a quiet poll is a chance to confirm / resend ambiguous DROM/ZZAP
  // failures (Gateway Time-out) that were parked instead of BullMQ-retried.
  if (result.status === "ok") {
    try {
      const confirm = await reconcileOutgoingConfirm(data)
      if (confirm.checked > 0) {
        logger.info(
          { ...data, ...confirm },
          "channel poll reconciled outgoing confirms",
        )
      }
    } catch (err) {
      logger.warn(
        { err, ...data },
        "channel poll: outgoing-confirm reconcile failed",
      )
    }
  }
}
