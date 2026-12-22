"use client"

import type { TaskBucket } from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { useTranslations } from "next-intl"
import { useEffect, useState } from "react"
import { type QueueFilter, useTaskQueue } from "../hooks/use-task-queue"
import type { SessionTask } from "../lib/task-actions"
import type { QueuePages, TaskPosition } from "../lib/task-navigation"
import { bucketColor, bucketLabel } from "./task-due-label"
import { TaskQueueColumn } from "./task-queue-column"
import { TaskWaitingList } from "./task-waiting-list"

type Props = {
  filter: QueueFilter
  position?: TaskPosition
  onOpen: (task: SessionTask, pages: QueuePages, active: TaskBucket) => void
  onDetails: (id: string) => void
  onAll: (bucket: TaskBucket) => void
}

export const TaskQueue = ({
  filter,
  position,
  onOpen,
  onDetails,
  onAll,
}: Props) => {
  const t = useTranslations("tasks")
  const common = useTranslations()
  const { data, isError, refetch, isFetchedAfterMount } = useTaskQueue(filter)
  const [selected, setSelected] = useState<TaskBucket>()
  const [loaded, setLoaded] = useState<{
    snapshot: number
    pages: QueuePages
  }>()
  useEffect(() => {
    if (data && position?.pages && !loaded && isFetchedAfterMount) {
      setLoaded({ snapshot: data.asOf.getTime(), pages: position.pages })
    }
  }, [data, position, loaded, isFetchedAfterMount])
  if (isError) {
    return (
      <div className="space-y-3 py-8 text-center" role="alert">
        <p>{common("messages.unknownError")}</p>
        <Button onClick={() => refetch()} type="button" variant="outline">
          {common("actions.retry")}
        </Button>
      </div>
    )
  }
  if (!data) {
    return (
      <p className="py-8 text-center text-muted-foreground" role="status">
        {common("actions.loading")}
      </p>
    )
  }
  const snapshot = data.asOf.getTime()
  const pages = loaded?.snapshot === snapshot ? loaded.pages : {}
  const active =
    selected ??
    position?.active ??
    data.groups.find((g) => g.total > 0)?.bucket ??
    "today"
  return (
    <>
      <TaskWaitingList
        filter={filter}
        onDetails={onDetails}
        onOpen={(task, pages) => onOpen(task, pages, active)}
        timezone={data.timezone}
        waiting={data.waiting}
      />
      <div className="grid grid-cols-2 gap-1 sm:grid-cols-4 lg:hidden">
        {data.groups.map(({ bucket, total }) => (
          <Button
            aria-pressed={active === bucket}
            className={cn("justify-between px-2 text-xs", bucketColor[bucket])}
            key={bucket}
            onClick={() => setSelected(bucket)}
            type="button"
            variant={active === bucket ? "secondary" : "outline"}
          >
            {t(bucketLabel[bucket])}
            <span className="tabular-nums">{total}</span>
          </Button>
        ))}
      </div>
      <div className="grid items-start gap-3 lg:grid-cols-4">
        {data.groups.map((group) => (
          <TaskQueueColumn
            active={active === group.bucket}
            asOf={data.asOf.toISOString()}
            filter={filter}
            group={group}
            key={group.bucket}
            onAll={() => onAll(group.bucket)}
            onDetails={onDetails}
            onMore={() =>
              setLoaded({
                snapshot,
                pages: {
                  ...pages,
                  [group.bucket]: (pages[group.bucket] ?? 1) + 1,
                },
              })
            }
            onOpen={(task) => onOpen(task, pages, group.bucket)}
            pages={pages[group.bucket] ?? 1}
            timezone={data.timezone}
          />
        ))}
      </div>
    </>
  )
}
