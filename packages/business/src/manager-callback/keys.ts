const LOCK_TTL_SECONDS = 15
const REQUEST_ID_TTL_SECONDS = 15 * 60
const DAILY_TTL_SECONDS = 2 * 24 * 60 * 60
const HTTP_TIMEOUT_MS = 10_000
const DAILY_NEW_LIMIT = 3
const MESSAGE_SCAN_LIMIT = 200

export const MANAGER_CALLBACK_LOCK_TTL_SECONDS = LOCK_TTL_SECONDS
export const MANAGER_CALLBACK_REQUEST_ID_TTL_SECONDS = REQUEST_ID_TTL_SECONDS
export const MANAGER_CALLBACK_DAILY_TTL_SECONDS = DAILY_TTL_SECONDS
export const MANAGER_CALLBACK_HTTP_TIMEOUT_MS = HTTP_TIMEOUT_MS
export const MANAGER_CALLBACK_DAILY_NEW_LIMIT = DAILY_NEW_LIMIT
export const MANAGER_CALLBACK_MESSAGE_SCAN_LIMIT = MESSAGE_SCAN_LIMIT

export type ManagerCallbackEnv = {
  url: string
  secret: string
  workspaceId: string
}

/** Returns null when the live-manager callback queue is not configured. */
export const readManagerCallbackEnv = (): ManagerCallbackEnv | null => {
  const url = process.env.MANAGER_CALLBACK_URL?.trim()
  const secret = process.env.MANAGER_CALLBACK_SECRET?.trim()
  const workspaceId = process.env.MANAGER_CALLBACK_WORKSPACE_ID?.trim()
  if (!(url && secret && workspaceId)) {
    return null
  }
  return { url, secret, workspaceId }
}

export const managerCallbackLockKey = (
  workspaceId: string,
  phone: string,
): string => `manager-callback:lock:${workspaceId}:${phone}`

export const managerCallbackRequestIdKey = (
  workspaceId: string,
  phone: string,
): string => `manager-callback:request:${workspaceId}:${phone}`

export const managerCallbackDailyKey = (
  workspaceId: string,
  contactId: string,
  day: string,
): string => `manager-callback:daily:${workspaceId}:${contactId}:${day}`
