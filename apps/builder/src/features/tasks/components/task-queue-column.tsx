"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { useQueries } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { orpc } from "@/lib/orpc/query"
import type { Queue, QueueFilter } from "../hooks/use-task-queue"
import type { SessionTask } from "../lib/task-actions"
import { bucketColor, bucketLabel } from "./task-due-label"
import { TaskQueueCard } from "./task-queue-card"

type Props = {
  asOf: string
  filter: QueueFilter
  group: Queue["groups"][number]
  timezone: string
  active: boolean
  pages: number
  onMore: () => void
  onAll: () => void
  onOpen: (task: SessionTask) => void
  onDetails: (id: string) => void
}

export const TaskQueueColumn = ({
  asOf,
  filter,
  group,
  timezone,
  active,
  pages,
  onMore,
  onAll,
  onOpen,
  onDetails,
}: Props) => {
  const t = useTranslations("tasks")
  const common = useTranslations()
  const { bucket, total, pageCount } = group
  const loaded = Math.min(pageCount, pages)
  const extra = useQueries({
    queries: Array.from({ length: Math.max(0, loaded - 1) }, (_, i) =>
      orpc.tasksAPI.queue.queryOptions({
        input: { ...filter, asOf, bucket, page: i + 2, perPage: 50 },
        staleTime: 0,
        refetchOnWindowFocus: false,
      }),
    ),
  })
  const rows = new Map(group.data.map((task) => [task.id, task]))
  for (const page of extra) {
    for (const task of page.data?.groups[0]?.data ?? []) {
      rows.set(task.id, task)
    }
  }
  const failed = extra.find((page) => page.isError)
  const loading = extra.some((page) => page.isFetching)
  return (
    <section
      className={cn(
        "min-w-0 space-y-2 rounded-xl bg-muted/40 p-2 lg:block",
        !active && "hidden",
      )}
    >
      <div className="flex items-center justify-between gap-2 px-1">
        <h2
          className={cn(
            "flex items-center gap-2 font-semibold text-sm",
            bucketColor[bucket],
          )}
        >
          {t(bucketLabel[bucket])}
          <span className="rounded-md bg-background px-2 py-0.5 tabular-nums">
            {total}
          </span>
        </h2>
        <Button onClick={onAll} size="sm" type="button" variant="ghost">
          {t("tabs.all")}
        </Button>
      </div>
      {total === 0 && (
        <p className="p-5 text-center text-muted-foreground text-sm">
          {t("empty")}
        </p>
      )}
      {Array.from(rows.values(), (task) => (
        <TaskQueueCard
          bucket={bucket}
          key={task.id}
          onDetails={onDetails}
          onOpen={onOpen}
          task={task}
          timezone={timezone}
          workspaceId={filter.workspaceId}
        />
      ))}
      {failed ? (
        <div className="text-center text-sm" role="alert">
          <p>{common("messages.unknownError")}</p>
          <Button
            onClick={() => failed.refetch()}
            type="button"
            variant="outline"
          >
            {common("actions.retry")}
          </Button>
        </div>
      ) : (
        (loaded < pageCount || loading) && (
          <Button
            className="w-full"
            disabled={loading}
            onClick={onMore}
            type="button"
            variant="outline"
          >
            {loading ? common("actions.loading") : common("actions.loadMore")}
          </Button>
        )
      )}
    </section>
  )
}
