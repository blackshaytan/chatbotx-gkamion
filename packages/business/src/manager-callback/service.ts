import { getSafeSinceTime } from "@chatbotx.io/database/repositories"
import { distributedLock, distributedStore } from "@chatbotx.io/redis"
import { createId } from "@chatbotx.io/utils"
import { contactService } from "../contact/service"
import { contactNoteService } from "../contact-note/service"
import { conversationService } from "../conversation/service"
import { notFoundException } from "../errors"
import { logger } from "../logger"
import { messageService } from "../message/service"
import {
  buildManagerCallbackBriefing,
  formatManagerCallbackClientMessage,
  type ManagerCallbackImportance,
  type ManagerCallbackTone,
  moscowDayKey,
} from "./briefing"
import {
  ManagerCallbackQueueError,
  type ManagerCallbackQueueWindow,
  postManagerCallbackRequest,
} from "./client"
import {
  MANAGER_CALLBACK_DAILY_NEW_LIMIT,
  MANAGER_CALLBACK_DAILY_TTL_SECONDS,
  MANAGER_CALLBACK_LOCK_TTL_SECONDS,
  MANAGER_CALLBACK_MESSAGE_SCAN_LIMIT,
  MANAGER_CALLBACK_REQUEST_ID_TTL_SECONDS,
  managerCallbackDailyKey,
  managerCallbackLockKey,
  managerCallbackRequestIdKey,
  readManagerCallbackEnv,
} from "./keys"
import { extractRussianPhones, normalizeRussianPhone } from "./phone"

export const managerCallbackStatuses = [
  "queued",
  "alreadyQueued",
  "phoneRequired",
  "phoneNotAllowed",
  "blocked",
  "notConfigured",
  "unavailable",
] as const

export type ManagerCallbackStatus = (typeof managerCallbackStatuses)[number]

export type ManagerCallbackRequestInput = {
  workspaceId: string
  conversationId: string
  purpose: string
  clientTone: ManagerCallbackTone
  importance: ManagerCallbackImportance
  advice: string
  phone?: string
}

export type ManagerCallbackResult = {
  status: ManagerCallbackStatus
  conversationId: string
  openNow: boolean | null
  callFrom: string | null
  callUntil: string | null
  clientMessage: string | null
}

const emptyResult = (
  conversationId: string,
  status: ManagerCallbackStatus,
): ManagerCallbackResult => ({
  status,
  conversationId,
  openNow: null,
  callFrom: null,
  callUntil: null,
  clientMessage: null,
})

const allowedPhonesForConversation = async (input: {
  workspaceId: string
  conversationId: string
  contactPhone: string | null
  conversationCreatedAt: Date
}): Promise<Set<string>> => {
  const allowed = new Set<string>()
  if (input.contactPhone) {
    const normalized = normalizeRussianPhone(input.contactPhone)
    if (normalized) {
      allowed.add(normalized)
    }
  }
  const messages = await messageService.listLastMessages({
    workspaceId: input.workspaceId,
    conversationId: input.conversationId,
    limit: MANAGER_CALLBACK_MESSAGE_SCAN_LIMIT,
    sinceTime:
      getSafeSinceTime(input.conversationCreatedAt) ??
      input.conversationCreatedAt,
  })
  for (const message of messages) {
    if (message.messageType !== "incoming" || !message.text) {
      continue
    }
    for (const phone of extractRussianPhones(message.text)) {
      allowed.add(phone)
    }
  }
  return allowed
}

const resolvePhone = (input: {
  requestedPhone?: string
  contactPhone: string | null
  allowed: Set<string>
}):
  | { ok: true; phone: string }
  | { ok: false; status: "phoneRequired" | "phoneNotAllowed" } => {
  if (input.requestedPhone) {
    const normalized = normalizeRussianPhone(input.requestedPhone)
    if (!normalized) {
      return { ok: false, status: "phoneNotAllowed" }
    }
    if (!input.allowed.has(normalized)) {
      return { ok: false, status: "phoneNotAllowed" }
    }
    return { ok: true, phone: normalized }
  }
  if (input.contactPhone) {
    const normalized = normalizeRussianPhone(input.contactPhone)
    if (normalized && input.allowed.has(normalized)) {
      return { ok: true, phone: normalized }
    }
  }
  if (input.allowed.size === 1) {
    return { ok: true, phone: [...input.allowed][0] as string }
  }
  return { ok: false, status: "phoneRequired" }
}

const toQueuedResult = (input: {
  conversationId: string
  window: ManagerCallbackQueueWindow
  now: Date
}): ManagerCallbackResult => {
  const callFrom = new Date(input.window.callFrom)
  const callUntil = new Date(input.window.callUntil)
  return {
    status: input.window.status,
    conversationId: input.conversationId,
    openNow: input.window.openNow,
    callFrom: input.window.callFrom,
    callUntil: input.window.callUntil,
    clientMessage: formatManagerCallbackClientMessage({
      now: input.now,
      openNow: input.window.openNow,
      callFrom,
      callUntil,
    }),
  }
}

const enqueueWithRetry = async (input: {
  env: NonNullable<ReturnType<typeof readManagerCallbackEnv>>
  requestId: string
  phone: string
  briefing: string
  importance: string
  conversationId: string
  contactId: string
  newRequestAllowed: boolean
}): Promise<ManagerCallbackQueueWindow> => {
  const body = {
    requestId: input.requestId,
    phone: input.phone,
    briefing: input.briefing,
    importance: input.importance,
    conversationId: input.conversationId,
    contactId: input.contactId,
    newRequestAllowed: input.newRequestAllowed,
  }
  try {
    return await postManagerCallbackRequest({ env: input.env, body })
  } catch (err) {
    if (err instanceof ManagerCallbackQueueError && err.retryable) {
      return await postManagerCallbackRequest({ env: input.env, body })
    }
    throw err
  }
}

class ManagerCallbackService {
  async request(
    input: ManagerCallbackRequestInput,
  ): Promise<ManagerCallbackResult> {
    const env = readManagerCallbackEnv()
    if (!env || env.workspaceId !== input.workspaceId) {
      return emptyResult(input.conversationId, "notConfigured")
    }

    const conversation = await conversationService.findByUncached({
      where: { id: input.conversationId, workspaceId: input.workspaceId },
    })
    if (!conversation) {
      throw notFoundException("Conversation not found")
    }

    const contact = await contactService.findById({
      workspaceId: input.workspaceId,
      id: conversation.contactId,
    })
    if (!contact) {
      throw notFoundException("Contact not found")
    }
    if (contact.blockedAt) {
      return emptyResult(input.conversationId, "blocked")
    }

    const allowed = await allowedPhonesForConversation({
      workspaceId: input.workspaceId,
      conversationId: conversation.id,
      contactPhone: contact.phoneNumber,
      conversationCreatedAt: conversation.createdAt,
    })
    const resolved = resolvePhone({
      requestedPhone: input.phone,
      contactPhone: contact.phoneNumber,
      allowed,
    })
    if (!resolved.ok) {
      return emptyResult(input.conversationId, resolved.status)
    }

    const briefing = buildManagerCallbackBriefing({
      purpose: input.purpose,
      clientTone: input.clientTone,
      importance: input.importance,
      advice: input.advice,
    })
    const now = new Date()

    try {
      return await distributedLock.runExclusive({
        key: managerCallbackLockKey(input.workspaceId, resolved.phone),
        timeoutInSeconds: MANAGER_CALLBACK_LOCK_TTL_SECONDS,
        fn: async () =>
          await this.enqueueLocked({
            env,
            workspaceId: input.workspaceId,
            conversationId: conversation.id,
            contactId: contact.id,
            phone: resolved.phone,
            briefing,
            importance: input.importance,
            now,
          }),
      })
    } catch (err) {
      logger.error(
        { err, conversationId: conversation.id },
        "Manager callback: queue request failed",
      )
      return emptyResult(input.conversationId, "unavailable")
    }
  }

  private async enqueueLocked(input: {
    env: NonNullable<ReturnType<typeof readManagerCallbackEnv>>
    workspaceId: string
    conversationId: string
    contactId: string
    phone: string
    briefing: string
    importance: ManagerCallbackImportance
    now: Date
  }): Promise<ManagerCallbackResult> {
    const requestKey = managerCallbackRequestIdKey(
      input.workspaceId,
      input.phone,
    )
    const existingRequestId = await distributedStore.get<string>(requestKey)
    const dailyKey = managerCallbackDailyKey(
      input.workspaceId,
      input.contactId,
      moscowDayKey(input.now),
    )
    const dailyCount = (await distributedStore.getNumber(dailyKey)) ?? 0
    const requestId = existingRequestId ?? createId()
    if (!existingRequestId) {
      await distributedStore.put(
        requestKey,
        requestId,
        MANAGER_CALLBACK_REQUEST_ID_TTL_SECONDS,
      )
    }

    const newRequestAllowed = dailyCount < MANAGER_CALLBACK_DAILY_NEW_LIMIT

    let window: ManagerCallbackQueueWindow
    try {
      window = await enqueueWithRetry({
        env: input.env,
        requestId,
        phone: input.phone,
        briefing: input.briefing,
        importance: input.importance,
        conversationId: input.conversationId,
        contactId: input.contactId,
        newRequestAllowed,
      })
    } catch (err) {
      if (!existingRequestId) {
        await distributedStore.delete(requestKey)
      }
      logger.error(
        { err, conversationId: input.conversationId },
        "Manager callback: n8n did not accept the request",
      )
      return emptyResult(input.conversationId, "unavailable")
    }

    if (window.status === "queued") {
      if (!newRequestAllowed) {
        return emptyResult(input.conversationId, "unavailable")
      }
      await distributedStore.incrWithWindow(
        dailyKey,
        MANAGER_CALLBACK_DAILY_TTL_SECONDS,
      )
    }

    const result = toQueuedResult({
      conversationId: input.conversationId,
      window,
      now: input.now,
    })

    try {
      await contactNoteService.create({
        workspaceId: input.workspaceId,
        contactId: input.contactId,
        createdById: null,
        text: `Обратный звонок менеджера: ${result.clientMessage}`,
      })
    } catch (err) {
      logger.error(
        { err, conversationId: input.conversationId },
        "Manager callback: unable to write the contact note",
      )
    }

    return result
  }
}

export const managerCallbackService = new ManagerCallbackService()
