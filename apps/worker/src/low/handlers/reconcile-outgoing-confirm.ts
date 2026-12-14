import { contactInboxService, conversationService } from "@chatbotx.io/business"
import { resolveForeignKey } from "@chatbotx.io/business/connection"
import { CONNECTION_REGISTRY } from "@chatbotx.io/connections"
import {
  connectionRepository,
  createMessageRepository,
} from "@chatbotx.io/database/repositories"
import {
  type DromAuthValue,
  makeDromOutgoingId,
  viewDialog,
} from "@chatbotx.io/integration-drom"
import {
  listMessages,
  makeZzapOutgoingId,
  type ZzapAuthValue,
} from "@chatbotx.io/integration-zzap"
import type { AuthValue } from "@chatbotx.io/sdk"
import { sendMessageToChannel } from "../../chat/handlers/send-message"
import {
  listOutgoingConfirms,
  type PendingOutgoingConfirm,
  replaceOutgoingConfirms,
} from "../../chat/lib/pending-outgoing-confirm"
import { isPollConfirmChannel } from "../../chat/utils/retry"
import { logger } from "../../lib/logger"

const MAX_PER_POLL = 5
const MAX_RESEND_ATTEMPTS = 1

const normalize = (text: string): string => text.replace(/\s+/g, " ").trim()

const textsMatch = (expected: string, actual: string): boolean => {
  const left = normalize(expected)
  const right = normalize(actual)
  if (!(left && right)) {
    return false
  }
  if (left === right) {
    return true
  }
  const needle = left.slice(0, Math.min(120, left.length))
  return right.includes(needle) || left.includes(right.slice(0, 120))
}

type ChannelHit = { sourceId: string }

const findOnZzap = async (
  auth: ZzapAuthValue,
  pending: PendingOutgoingConfirm,
): Promise<ChannelHit | null> => {
  const messages = await listMessages(auth, pending.channelSourceId)
  const hit = messages.find(
    (message) =>
      message.user_key !== pending.channelSourceId &&
      textsMatch(pending.text, message.message ?? ""),
  )
  if (!hit) {
    return null
  }
  return {
    sourceId: makeZzapOutgoingId({
      userKey: pending.channelSourceId,
      messageDate: hit.message_date,
      message: hit.message,
    }),
  }
}

const findOnDrom = async (
  auth: DromAuthValue,
  pending: PendingOutgoingConfirm,
): Promise<ChannelHit | null> => {
  const view = await viewDialog(auth, pending.channelSourceId)
  const hit = view.messages.find(
    (message) =>
      message.direction === "out" && textsMatch(pending.text, message.text),
  )
  if (!hit) {
    return null
  }
  return {
    sourceId: makeDromOutgoingId(pending.channelSourceId, hit.messageId),
  }
}

const findOnChannel = async (
  channel: PendingOutgoingConfirm["channel"],
  auth: AuthValue,
  pending: PendingOutgoingConfirm,
): Promise<ChannelHit | null> => {
  if (channel === "zzap") {
    return await findOnZzap(auth as ZzapAuthValue, pending)
  }
  return await findOnDrom(auth as DromAuthValue, pending)
}

const markDelivered = async (
  pending: PendingOutgoingConfirm,
  sourceId: string,
): Promise<void> => {
  const repo = await createMessageRepository()
  const createdAt = new Date(pending.createdAt)
  await repo.updateSourceId(
    pending.messageId,
    sourceId,
    pending.workspaceId,
    createdAt,
  )
  await repo.updateSendError(
    pending.messageId,
    null,
    pending.workspaceId,
    createdAt,
  )
}

const resendPending = async (
  pending: PendingOutgoingConfirm,
): Promise<"sent" | "failed"> => {
  const repo = await createMessageRepository()
  const message = await repo.findById({
    id: pending.messageId,
    workspaceId: pending.workspaceId,
    createdAt: new Date(pending.createdAt),
  })
  if (!message) {
    logger.warn(
      { messageId: pending.messageId },
      "outgoing-confirm: message missing, dropping pending",
    )
    return "sent"
  }
  const conversation = await conversationService.findByIdWithContactUnscoped({
    id: pending.conversationId,
  })
  if (!conversation || conversation.workspaceId !== pending.workspaceId) {
    logger.warn(
      { conversationId: pending.conversationId },
      "outgoing-confirm: conversation missing, dropping pending",
    )
    return "sent"
  }
  const contactInbox = await contactInboxService.findByUncached({
    where: { id: pending.contactInboxId },
  })
  if (!contactInbox) {
    logger.warn(
      { contactInboxId: pending.contactInboxId },
      "outgoing-confirm: contactInbox missing, dropping pending",
    )
    return "sent"
  }
  try {
    // attemptsMade=1 so a successful resend clears the prior sendError.
    await sendMessageToChannel(
      { conversation, contactInbox, message },
      1,
      false,
    )
    return "sent"
  } catch (err) {
    logger.warn(
      { err, messageId: pending.messageId, channel: pending.channel },
      "outgoing-confirm: resend failed; will retry on a later poll",
    )
    return "failed"
  }
}

/**
 * After a DROM/ZZAP poll: for each ambiguous failed send on this inbox, check
 * the provider history. If the text is already there, clear sendError; if not,
 * resend once.
 */
export const reconcileOutgoingConfirm = async (input: {
  connectionId: string
  workspaceId: string
}): Promise<{ checked: number; delivered: number; resent: number }> => {
  const connection = await connectionRepository.findByIdForWorkspace({
    id: input.connectionId,
    workspaceId: input.workspaceId,
  })
  if (!(connection && isPollConfirmChannel(connection.provider))) {
    return { checked: 0, delivered: 0, resent: 0 }
  }
  const inboxId = resolveForeignKey(connection)
  if (!inboxId) {
    return { checked: 0, delivered: 0, resent: 0 }
  }
  const adapter = CONNECTION_REGISTRY[connection.provider]
  if (!adapter?.store) {
    return { checked: 0, delivered: 0, resent: 0 }
  }

  const pending = await listOutgoingConfirms(input.workspaceId, inboxId)
  if (pending.length === 0) {
    return { checked: 0, delivered: 0, resent: 0 }
  }

  const auth = await adapter.store.loadAuthByForeignKey(
    inboxId,
    input.workspaceId,
  )
  const remaining: PendingOutgoingConfirm[] = []
  let delivered = 0
  let resent = 0
  let checked = 0

  for (const item of pending) {
    if (checked >= MAX_PER_POLL) {
      remaining.push(item)
      continue
    }
    checked += 1
    try {
      const hit = await findOnChannel(item.channel, auth, item)
      if (hit) {
        await markDelivered(item, hit.sourceId)
        delivered += 1
        continue
      }
      if (item.attempts >= MAX_RESEND_ATTEMPTS) {
        logger.warn(
          { messageId: item.messageId, channel: item.channel },
          "outgoing-confirm: still missing after resend budget; leaving sendError",
        )
        continue
      }
      const outcome = await resendPending(item)
      if (outcome === "sent") {
        resent += 1
        continue
      }
      remaining.push({ ...item, attempts: item.attempts + 1 })
    } catch (err) {
      logger.warn(
        { err, messageId: item.messageId, channel: item.channel },
        "outgoing-confirm: reconcile step failed; keeping pending",
      )
      remaining.push(item)
    }
  }

  await replaceOutgoingConfirms(input.workspaceId, inboxId, remaining)
  return { checked, delivered, resent }
}
