import type { TaskCallbackModel } from "../../types"

const callbackColumns = {
  phoneNumber: true,
  phoneRaw: true,
  reason: true,
  requestType: true,
  requestedAt: true,
  attempts: true,
} as const

/** The callback request fields a task view may expose. */
export type TaskCallbackSummary = Pick<
  TaskCallbackModel,
  keyof typeof callbackColumns
>

/** Relations loaded for every task that is rendered as a view. */
export const taskWithRelations = {
  watchers: { columns: { userId: true }, orderBy: { id: "asc" } },
  targets: {
    orderBy: { id: "asc" },
    with: { contact: { columns: { fullName: true } } },
  },
  callback: { columns: callbackColumns },
} as const
