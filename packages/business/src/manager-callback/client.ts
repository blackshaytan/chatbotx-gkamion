import {
  MANAGER_CALLBACK_HTTP_TIMEOUT_MS,
  type ManagerCallbackEnv,
} from "./keys"

export type ManagerCallbackQueueStatus = "queued" | "alreadyQueued"

export type ManagerCallbackQueueWindow = {
  status: ManagerCallbackQueueStatus
  openNow: boolean
  callFrom: string
  callUntil: string
}

export type ManagerCallbackQueueRequest = {
  requestId: string
  phone: string
  briefing: string
  importance: string
  conversationId: string
  contactId: string
  newRequestAllowed: boolean
}

export class ManagerCallbackQueueError extends Error {
  readonly retryable: boolean

  constructor(message: string, retryable = false) {
    super(message)
    this.name = "ManagerCallbackQueueError"
    this.retryable = retryable
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null

const parseWindow = (payload: unknown): ManagerCallbackQueueWindow => {
  if (!isRecord(payload)) {
    throw new ManagerCallbackQueueError("Queue response is not an object")
  }
  const status = payload.status
  if (status !== "queued" && status !== "alreadyQueued") {
    throw new ManagerCallbackQueueError("Queue response has no accepted status")
  }
  if (
    typeof payload.openNow !== "boolean" ||
    typeof payload.callFrom !== "string" ||
    typeof payload.callUntil !== "string" ||
    payload.callFrom.length === 0 ||
    payload.callUntil.length === 0
  ) {
    throw new ManagerCallbackQueueError("Queue response has no call window")
  }
  const callFrom = new Date(payload.callFrom)
  const callUntil = new Date(payload.callUntil)
  if (Number.isNaN(callFrom.getTime()) || Number.isNaN(callUntil.getTime())) {
    throw new ManagerCallbackQueueError("Queue response has an invalid window")
  }
  return {
    status,
    openNow: payload.openNow,
    callFrom: payload.callFrom,
    callUntil: payload.callUntil,
  }
}

export const postManagerCallbackRequest = async (input: {
  env: ManagerCallbackEnv
  body: ManagerCallbackQueueRequest
  fetchImpl?: typeof fetch
}): Promise<ManagerCallbackQueueWindow> => {
  const fetchImpl = input.fetchImpl ?? fetch
  const controller = new AbortController()
  const timer = setTimeout(
    () => controller.abort(),
    MANAGER_CALLBACK_HTTP_TIMEOUT_MS,
  )
  try {
    const response = await fetchImpl(input.env.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${input.env.secret}`,
      },
      body: JSON.stringify({
        reason: "client_chat_request",
        request_id: input.body.requestId,
        phone: input.body.phone,
        briefing: input.body.briefing,
        importance: input.body.importance,
        conversation_id: input.body.conversationId,
        contact_id: input.body.contactId,
        new_request_allowed: input.body.newRequestAllowed,
      }),
      signal: controller.signal,
    })
    if (response.status === 401 || response.status === 403) {
      throw new ManagerCallbackQueueError("Queue rejected the callback secret")
    }
    if (!response.ok) {
      throw new ManagerCallbackQueueError(
        `Queue responded with status ${response.status}`,
        response.status >= 500,
      )
    }
    return parseWindow(await response.json())
  } catch (err) {
    if (err instanceof ManagerCallbackQueueError) {
      throw err
    }
    const retryable =
      err instanceof Error &&
      (err.name === "AbortError" || err.name === "TimeoutError")
    throw new ManagerCallbackQueueError("Queue request failed", retryable)
  } finally {
    clearTimeout(timer)
  }
}
