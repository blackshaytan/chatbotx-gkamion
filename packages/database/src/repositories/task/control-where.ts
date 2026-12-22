import { type SQL, sql } from "../../client"

export type TaskRequestState = "review" | "decision" | "clarification" | "none"

export type TaskControlListFilter = {
  asOf?: Date
  requestState?: TaskRequestState
  waiting?: boolean
  excludeWaiting?: boolean
  controlled?: boolean
  executorOverdue?: boolean
  responseOverdue?: boolean
  repeatedMoves?: boolean
  returned?: boolean
  unclaimed?: boolean
  inProgress?: boolean
  doneFrom?: Date
  doneBefore?: Date
}

export type TaskControlFacts = {
  open: boolean
  controlled: boolean
  waiting: boolean
  pastDue: boolean
  needsNewDue: boolean
}

export const taskControlIndicators = (task: TaskControlFacts) => ({
  controlled: task.open && task.controlled,
  risk: task.open && task.waiting && task.pastDue,
  executorOverdue:
    task.open && !task.waiting && task.pastDue && !task.needsNewDue,
})

type TaskWhere = Record<string, unknown>

type TaskTable = {
  id: unknown
  workspaceId: unknown
  status: unknown
  dueAt: unknown
  needsNewDue: unknown
  requiresReview: unknown
  assigneeUserId: unknown
  assigneeTeamId: unknown
  threadId: unknown
  completedAt: unknown
}

const raw = (build: (table: TaskTable) => SQL): TaskWhere => ({
  RAW: (table: TaskTable) => build(table),
})

const requestExists = (match: SQL): TaskWhere =>
  raw(
    (table) => sql`exists (
      select 1 from "TaskRequest" as r
      where r."workspaceId" = ${table.workspaceId}
        and r."taskId" = ${table.id}
        and ${match}
    )`,
  )

const requestMissing = (match: SQL): TaskWhere =>
  raw(
    (table) => sql`not exists (
      select 1 from "TaskRequest" as r
      where r."workspaceId" = ${table.workspaceId}
        and r."taskId" = ${table.id}
        and ${match}
    )`,
  )

const waitingMatch = sql`r."phase" = 'waiting'`
const activeMatch = sql`r."phase" in ('waiting', 'clarification')`

const requestStateWhere = (state: TaskRequestState): TaskWhere => {
  if (state === "none") {
    return requestMissing(activeMatch)
  }
  if (state === "clarification") {
    return requestExists(sql`r."phase" = 'clarification'`)
  }
  return requestExists(sql`r."kind" = ${state} and r."phase" = 'waiting'`)
}

const feedCount = (table: TaskTable, match: SQL) => sql`(
  select count(*) from "InternalMessage" as m
  where m."workspaceId" = ${table.workspaceId}
    and m."threadId" = ${table.threadId}
    and m."deletedAt" is null
    and ${match}
)`

/** Adds control predicates to a list/count where. Count and page share this builder. */
export const applyTaskControlWhere = (
  where: TaskWhere,
  filter: TaskControlListFilter,
): void => {
  const clauses: TaskWhere[] = []
  if (filter.excludeWaiting) {
    clauses.push(requestMissing(waitingMatch))
  }
  if (filter.waiting) {
    clauses.push(requestExists(waitingMatch))
  }
  if (filter.requestState) {
    clauses.push(requestStateWhere(filter.requestState))
  }
  if (filter.controlled) {
    clauses.push({ requiresReview: true })
  }
  if (filter.inProgress) {
    clauses.push({ status: "in_progress" })
  }
  if (filter.unclaimed) {
    clauses.push({ assigneeUserId: { isNull: true } })
    clauses.push({ assigneeTeamId: { isNotNull: true } })
  }
  if (filter.doneFrom || filter.doneBefore) {
    const completedAt: Record<string, Date> = {}
    if (filter.doneFrom) {
      completedAt.gte = filter.doneFrom
    }
    if (filter.doneBefore) {
      completedAt.lt = filter.doneBefore
    }
    clauses.push({ status: "done", completedAt })
  }
  const asOf = filter.asOf
  if (filter.executorOverdue && asOf) {
    clauses.push(requestMissing(waitingMatch))
    clauses.push(
      raw(
        (table) =>
          sql`${table.dueAt} < ${asOf} and ${table.needsNewDue} = false`,
      ),
    )
  }
  if (filter.responseOverdue && asOf) {
    clauses.push(
      requestExists(sql`r."phase" = 'waiting' and r."respondBy" <= ${asOf}`),
    )
  }
  if (filter.repeatedMoves) {
    clauses.push(
      raw(
        (table) =>
          sql`${feedCount(
            table,
            sql`m."kind" = 'system' and m."systemEvent"->>'type' = 'due' and m."systemEvent"->>'from' is not null`,
          )} >= 2`,
      ),
    )
  }
  if (filter.returned) {
    clauses.push(
      raw(
        (table) =>
          sql`${feedCount(
            table,
            sql`(
            (m."systemEvent"->>'type' = 'request' and m."systemEvent"->>'requestAction' = 'rework')
            or (m."systemEvent"->>'type' = 'control' and m."systemEvent"->>'controlAction' = 'reopen')
            or (m."systemEvent"->>'type' = 'status' and m."systemEvent"->>'from' = 'done')
          )`,
          )} >= 1`,
      ),
    )
  }
  if (!clauses.length) {
    return
  }
  const existing = where.AND as TaskWhere | TaskWhere[] | undefined
  let prior: TaskWhere[] = []
  if (Array.isArray(existing)) {
    prior = existing
  } else if (existing) {
    prior = [existing]
  }
  where.AND = [...prior, ...clauses]
}
