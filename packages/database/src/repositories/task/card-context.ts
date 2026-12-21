import {
  and,
  type DatabaseClient,
  db,
  eq,
  inArray,
  isNull,
  sql,
} from "../../client"
import {
  contactInboxModel,
  conversationModel,
  inboxModel,
  internalMessageModel,
} from "../../schema"

type CardContextInput = {
  workspaceId: string
  threadIds: string[]
  conversationIds: string[]
  tx?: DatabaseClient
}

const threadStats = async ({
  workspaceId,
  threadIds,
  tx = db,
}: CardContextInput) => {
  const m = internalMessageModel
  const due = sql`${m.kind} = 'system' AND ${m.systemEvent}->>'type' = 'due'`
  // A first assignment (null -> date) is not a move. Removal still counts.
  const rows = await tx
    .select({
      threadId: m.threadId,
      commentCount: sql<number>`(count(*) FILTER (WHERE ${m.kind} = 'comment'))::int`,
      rescheduleCount: sql<number>`(count(*) FILTER (WHERE ${due} AND ${m.systemEvent}->>'from' IS NOT NULL))::int`,
      initial: sql<string | null>`(array_agg(
        coalesce(${m.systemEvent}->>'from', ${m.systemEvent}->>'to')
        ORDER BY ${m.createdAt}, ${m.id}
      ) FILTER (WHERE ${due}))[1]`,
    })
    .from(m)
    .where(
      and(
        eq(m.workspaceId, workspaceId),
        inArray(m.threadId, threadIds),
        isNull(m.deletedAt),
      ),
    )
    .groupBy(m.threadId)
  return new Map(
    rows.map(
      ({ threadId, initial, ...counts }) =>
        [
          threadId,
          { ...counts, initialDueAt: initial ? new Date(initial) : null },
        ] as const,
    ),
  )
}

const conversationChannels = async ({
  workspaceId,
  conversationIds,
  tx = db,
}: CardContextInput) => {
  if (!conversationIds.length) {
    return new Map<string, string>()
  }
  const rows = await tx
    .select({
      id: conversationModel.id,
      channel: sql<string>`min(${inboxModel.channel})`,
    })
    .from(conversationModel)
    .innerJoin(
      contactInboxModel,
      eq(contactInboxModel.contactId, conversationModel.contactId),
    )
    .innerJoin(inboxModel, eq(inboxModel.id, contactInboxModel.inboxId))
    .where(
      and(
        eq(conversationModel.workspaceId, workspaceId),
        eq(inboxModel.workspaceId, workspaceId),
        isNull(inboxModel.ownerUserId),
        inArray(conversationModel.id, conversationIds),
      ),
    )
    .groupBy(conversationModel.id)
    .having(sql`count(distinct ${inboxModel.channel}) = 1`)
  return new Map(rows.map(({ id, channel }) => [id, channel] as const))
}

export const getCardContext = async (input: CardContextInput) => {
  const [byThread, byConversation] = await Promise.all([
    threadStats(input),
    conversationChannels(input),
  ])
  return { byThread, byConversation }
}
