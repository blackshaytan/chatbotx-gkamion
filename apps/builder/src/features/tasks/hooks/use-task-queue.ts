"use client"

import { useQuery } from "@tanstack/react-query"
import { useEffect } from "react"
import type { z } from "zod"
import { orpc } from "@/lib/orpc/query"
import { nextRefreshDelay, requestClockTimes } from "../lib/request-actions"
import type { queueTasksPrivateResponse, TaskTab } from "../schema/public"

export type Queue = z.infer<typeof queueTasksPrivateResponse>
export type QueueFilter = {
  workspaceId: string
  tab: TaskTab
  conversationId?: string
  contactId?: string
}

export const useTaskQueue = (filter: QueueFilter) => {
  const query = useQuery(
    orpc.tasksAPI.queue.queryOptions({
      input: { ...filter, page: 1, perPage: 50 },
      refetchOnWindowFocus: "always",
      refetchOnMount: "always",
    }),
  )
  const { data, refetch, dataUpdatedAt } = query
  useEffect(() => {
    if (!data) {
      return
    }
    const points = [
      ...requestClockTimes([
        ...data.groups.flatMap((group) => group.data),
        ...(data.waiting?.data ?? []),
      ]),
      data.tomorrowStart,
      data.nextDayStart,
    ]
    const delay = nextRefreshDelay(data.asOf, dataUpdatedAt, points)
    if (delay === null) {
      return
    }
    const timer = setTimeout(() => {
      refetch().catch(() => undefined)
    }, delay)
    return () => clearTimeout(timer)
  }, [data, dataUpdatedAt, refetch])
  return query
}
