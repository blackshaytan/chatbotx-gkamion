import type { DatabaseClient } from "@chatbotx.io/database/client"
import {
  internalThreadRepository,
  taskRequestRepository as requests,
} from "@chatbotx.io/database/repositories"
import { ChatbotXException } from "../errors"
import { systemMessageRow } from "../internal-thread/message-rows"

// The caller holds the exclusive workspace control lock until commit.
export const handOffReviews = async (
  tx: DatabaseClient,
  workspaceId: string,
  userId: string,
  ownerId: string,
  byUserId: string | null,
) => {
  const tasks = await requests.listReviewerTasks(tx, workspaceId, userId)
  for (const { taskId, threadId, assigneeUserId } of tasks) {
    const current = await requests.lockActive(tx, workspaceId, taskId)
    if (!current || current.reviewerUserId !== userId) {
      continue
    }
    const next = await requests.advance(tx, current, {
      reviewerUserId: ownerId,
    })
    if (!next) {
      throw new ChatbotXException("Task request has changed", "CONFLICT", 409)
    }
    const needsReviewer =
      next.requesterUserId === ownerId ||
      assigneeUserId === ownerId ||
      (byUserId === null && assigneeUserId === userId)
    const action = needsReviewer ? "needsReviewer" : "redirect"
    const eventKey = `${next.id}:${next.revision}:${action}`
    const row = systemMessageRow({
      workspaceId,
      threadId,
      authorLabel: null,
      event: {
        type: "request",
        requestAction: action,
        requestId: next.id,
        revision: next.revision,
        byUserId,
        from: `user:${userId}`,
        to: `user:${ownerId}`,
      },
    })
    await internalThreadRepository.insertMessages({
      tx,
      rows: [{ ...row, dedupeKey: eventKey }],
    })
    await requests.enqueue(tx, {
      workspaceId,
      taskId,
      eventKey,
      recipientUserId: ownerId,
      kind: action,
    })
  }
  return tasks.map(({ taskId }) => taskId)
}
