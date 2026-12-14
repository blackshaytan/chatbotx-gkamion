import { distributedStore } from "@chatbotx.io/redis"
import { isPollConfirmChannel } from "../utils/retry"

/** Keep ambiguous failures around for a day of polls. */
const TTL_SECONDS = 24 * 60 * 60

export type PendingOutgoingConfirm = {
  messageId: string
  createdAt: string
  workspaceId: string
  conversationId: string
  contactInboxId: string
  inboxId: string
  channel: "drom" | "zzap"
  /** Dialog id (DROM) or buyer user_key (ZZAP). */
  channelSourceId: string
  text: string
  /** How many times reconcile already attempted a resend. */
  attempts: number
}

const indexKey = (workspaceId: string, inboxId: string) =>
  `outgoing-confirm:${workspaceId}:${inboxId}`

export const rememberOutgoingConfirm = async (
  item: Omit<PendingOutgoingConfirm, "attempts" | "channel"> & {
    channel: string
  },
): Promise<void> => {
  if (!isPollConfirmChannel(item.channel)) {
    return
  }
  if (!(item.messageId && item.text.trim())) {
    return
  }
  const key = indexKey(item.workspaceId, item.inboxId)
  const existing =
    (await distributedStore.get<PendingOutgoingConfirm[]>(key)) ?? []
  if (existing.some((entry) => entry.messageId === item.messageId)) {
    await distributedStore.put(key, existing, TTL_SECONDS)
    return
  }
  const next: PendingOutgoingConfirm[] = [
    ...existing,
    {
      messageId: item.messageId,
      createdAt: item.createdAt,
      workspaceId: item.workspaceId,
      conversationId: item.conversationId,
      contactInboxId: item.contactInboxId,
      inboxId: item.inboxId,
      channel: item.channel as "drom" | "zzap",
      channelSourceId: item.channelSourceId,
      text: item.text,
      attempts: 0,
    },
  ]
  await distributedStore.put(key, next, TTL_SECONDS)
}

export const listOutgoingConfirms = async (
  workspaceId: string,
  inboxId: string,
): Promise<PendingOutgoingConfirm[]> =>
  (await distributedStore.get<PendingOutgoingConfirm[]>(
    indexKey(workspaceId, inboxId),
  )) ?? []

export const replaceOutgoingConfirms = async (
  workspaceId: string,
  inboxId: string,
  items: PendingOutgoingConfirm[],
): Promise<void> => {
  const key = indexKey(workspaceId, inboxId)
  if (items.length === 0) {
    await distributedStore.delete(key)
    return
  }
  await distributedStore.put(key, items, TTL_SECONDS)
}
