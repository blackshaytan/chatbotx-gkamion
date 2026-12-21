"use client"

import { useQuery } from "@tanstack/react-query"
import { useEffect } from "react"
import type { z } from "zod"
import { orpc } from "@/lib/orpc/query"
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
    const deadline = data.groups.find((group) => group.bucket === "today")
      ?.data[0]?.dueAt
    const boundary = deadline ?? data.tomorrowStart
    // Local clock is used only for elapsed time since receipt, not classification.
    const elapsed = Math.max(0, Date.now() - dataUpdatedAt)
    const delay = Math.max(
      100,
      boundary.getTime() - data.asOf.getTime() - elapsed + 50,
    )
    const timer = setTimeout(() => {
      refetch().catch(() => undefined)
    }, delay)
    return () => clearTimeout(timer)
  }, [data, dataUpdatedAt, refetch])
  return query
}
