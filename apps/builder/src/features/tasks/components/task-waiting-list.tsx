"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { useQueries } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { orpc } from "@/lib/orpc/query"
import type { Queue, QueueFilter } from "../hooks/use-task-queue"
import type { SessionTask } from "../lib/task-actions"
import type { QueuePages, TaskPosition } from "../lib/task-navigation"
import { TaskQueueCard } from "./task-queue-card"

type Props = {
  filter: QueueFilter
  waiting?: Queue["waiting"]
  timezone?: string
  position?: TaskPosition
  onOpen: (task: SessionTask, pages: QueuePages) => void
  onDetails: (id: string) => void
}

export const TaskWaitingList = ({
  filter,
  waiting,
  timezone,
  onOpen,
  onDetails,
}: Props) => {
  const t = useTranslations("tasks")
  const common = useTranslations()
  const [pages, setPages] = useState(1)
  const extra = useQueries({
    queries: Array.from({ length: Math.max(0, pages - 1) }, (_, index) =>
      orpc.tasksAPI.list.queryOptions({
        input: {
          ...filter,
          waiting: true,
          status: "open",
          page: index + 2,
          perPage: 50,
        },
      }),
    ),
  })
  if (!waiting || waiting.total === 0) {
    return null
  }
  const rows = new Map(waiting.data.map((task) => [task.id, task]))
  for (const page of extra) {
    for (const task of page.data?.data ?? []) {
      rows.set(task.id, task)
    }
  }
  const failed = extra.find((page) => page.isError)
  const loading = extra.some((page) => page.isFetching)
  return (
    <div className="space-y-2 rounded-xl border bg-muted/20 p-3">
      <h2 className="font-semibold text-sm">
        {t("request.waitingList")}
        <span className="ms-2 rounded-md bg-background px-2 py-0.5 tabular-nums">
          {waiting.total}
        </span>
      </h2>
      {Array.from(rows.values(), (task) => (
        <TaskQueueCard
          key={task.id}
          onDetails={onDetails}
          onOpen={(item) => onOpen(item, {})}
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
        pages < (waiting.pageCount || 1) && (
          <Button
            className="w-full"
            disabled={loading}
            onClick={() => setPages((current) => current + 1)}
            type="button"
            variant="outline"
          >
            {loading ? common("actions.loading") : common("actions.loadMore")}
          </Button>
        )
      )}
    </div>
  )
}
