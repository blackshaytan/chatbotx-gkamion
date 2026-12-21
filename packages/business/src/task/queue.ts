import type { DatabaseClient } from "@chatbotx.io/database/client"
import { type TaskBucket, taskBuckets } from "@chatbotx.io/database/partials"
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

export type QueuePage = {
  asOf: Date
  timezone: string
  tomorrowStart: Date
  nextDayStart: Date
  groups: QueueGroup[]
}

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
  const pages = await Promise.all(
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
        filter: { ...filter, ...window },
        limit: perPage,
        offset: (page - 1) * perPage,
        tx,
      })
      return { bucket, ...result }
    }),
  )
  const views = await input.toViews(pages.flatMap(({ rows }) => rows))
  const byId = new Map(views.map((view) => [view.id, view]))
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
  }
}
