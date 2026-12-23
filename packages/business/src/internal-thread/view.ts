import type {
  InternalMessageAttachment,
  InternalMessageMentions,
  TaskSystemEvent,
} from "@chatbotx.io/database/partials"
import type { InternalMessageModel } from "@chatbotx.io/database/types"

export type InternalMessageAttachmentView = {
  index: number
  name: string
  size: number
  mimeType: string
}

export type InternalMessageView = Pick<
  InternalMessageModel,
  | "id"
  | "kind"
  | "authorUserId"
  | "authorLabel"
  | "systemEvent"
  | "editedAt"
  | "createdAt"
> & {
  text: string | null
  deleted: boolean
  mentions: InternalMessageMentions
  attachments: InternalMessageAttachmentView[]
}

export type TaskMessageView = Omit<InternalMessageView, "systemEvent"> & {
  systemEvent: TaskSystemEvent | null
}

export const toTaskMessageView = (
  message: InternalMessageModel,
): TaskMessageView => {
  const view = toInternalMessageView(message)
  return {
    ...view,
    systemEvent:
      view.systemEvent?.type === "assistantFailed" ? null : view.systemEvent,
  }
}

const toAttachmentViews = (
  attachments: InternalMessageAttachment[],
): InternalMessageAttachmentView[] =>
  attachments.map((attachment, index) => ({
    index,
    name: attachment.name,
    size: attachment.size,
    mimeType: attachment.mimeType,
  }))

const visibleEvent = (event: InternalMessageModel["systemEvent"]) => {
  if (!(event && "byTokenId" in event)) {
    return event
  }
  const { byTokenId: _byTokenId, ...visible } = event
  return visible
}

export const toInternalMessageView = (
  message: InternalMessageModel,
): InternalMessageView => ({
  id: message.id,
  kind: message.kind,
  authorUserId: message.authorUserId,
  authorLabel: message.authorLabel,
  text: message.deletedAt ? null : message.text,
  systemEvent: visibleEvent(message.systemEvent),
  editedAt: message.editedAt,
  createdAt: message.createdAt,
  deleted: message.deletedAt !== null,
  mentions: message.deletedAt ? { userIds: [], teamIds: [] } : message.mentions,
  attachments: message.deletedAt ? [] : toAttachmentViews(message.attachments),
})
