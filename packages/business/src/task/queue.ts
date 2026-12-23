import type { DatabaseClient } from "@chatbotx.io/database/client"
import {
  OPEN_TASK_STATUSES,
  type TaskBucket,
  taskBuckets,
} from "@chatbotx.io/database/partials"
import {
  type TaskListFilter,
  type TaskWithRelations,
  taskRepository,
} from "@chatbotx.io/database/repositories"
import { queueWindow, tomorrowWindow } from "./due-window"
import type { ListTasksInput } from "./service"
import type { TaskView } from "./view"

export type TaskQueueInput = Omit<
  ListTasksInput,
  "status" | "due" | "q" | "priority"
> & {
  asOf?: string
  viewerUserId?: string
}

type QueueGroup = {
  bucket: TaskBucket
  page: number
  pageCount: number
  total: number
  data: TaskView[]
}

type WaitingGroup = {
  page: number
  pageCount: number
  total: number
  data: TaskView[]
}

export type QueuePage = {
  asOf: Date
  timezone: string
  tomorrowStart: Date
  nextDayStart: Date
  groups: QueueGroup[]
  waiting: WaitingGroup
}

const emptyWaiting = (page: number): WaitingGroup => ({
  page,
  pageCount: 0,
  total: 0,
  data: [],
})

export const loadTaskQueue = async (input: {
  filter: TaskListFilter | null
  asOf: Date
  timezone: string
  bucket?: TaskBucket
  page: number
  perPage: number
  tx: DatabaseClient
  toViews: (tasks: TaskWithRelations[]) => Promise<TaskView[]>
}): Promise<QueuePage> => {
  const { asOf, timezone, filter, tx, page, perPage } = input
  const buckets = input.bucket ? [input.bucket] : taskBuckets.options
  const tomorrow = tomorrowWindow(asOf, timezone)
  // Paging a deadline group keeps the waiting strip on its first page.
  const waitingPage = input.bucket ? 1 : page
  const [pages, waitingResult] = await Promise.all([
    Promise.all(
      buckets.map(async (bucket) => {
        if (!filter) {
          return { bucket, rows: [], total: 0 }
        }
        // The shared filter already restricts every bucket to open statuses.
        const { openOnly: _openOnly, ...window } = queueWindow(
          bucket,
          asOf,
          timezone,
        )
        const result = await taskRepository.list({
          filter: { ...filter, ...window, excludeWaiting: true },
          limit: perPage,
          offset: (page - 1) * perPage,
          tx,
        })
        return { bucket, ...result }
      }),
    ),
    filter
      ? taskRepository.list({
          filter: {
            ...filter,
            statuses: [...OPEN_TASK_STATUSES],
            waiting: true,
          },
          limit: perPage,
          offset: (waitingPage - 1) * perPage,
          tx,
        })
      : Promise.resolve({ rows: [], total: 0 }),
  ])
  const views = await input.toViews([
    ...pages.flatMap(({ rows }) => rows),
    ...waitingResult.rows,
  ])
  const byId = new Map(views.map((view) => [view.id, view]))
  const waiting = filter
    ? {
        page: waitingPage,
        pageCount: Math.ceil(waitingResult.total / perPage),
        total: waitingResult.total,
        data: waitingResult.rows.flatMap(({ id }) => byId.get(id) ?? []),
      }
    : emptyWaiting(waitingPage)
  return {
    asOf,
    timezone,
    tomorrowStart: tomorrow.dueFrom,
    nextDayStart: tomorrow.dueBefore,
    groups: pages.map(({ bucket, rows, total }) => ({
      bucket,
      total,
      page,
      pageCount: Math.ceil(total / perPage),
      data: rows.flatMap(({ id }) => byId.get(id) ?? []),
    })),
    waiting,
  }
}
