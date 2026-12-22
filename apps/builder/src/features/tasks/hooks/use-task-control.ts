"use client"

import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect } from "react"
import { orpc } from "@/lib/orpc/query"
import { isTaskForbidden } from "../lib/request-actions"
import type { ControlMetric } from "../schema/control"

export type { ControlMetric }

type ControlFilter = {
  workspaceId: string
  metric: ControlMetric
  page: number
  assigneeUserId?: string
  assigneeTeamId?: string
  repeatedMoves?: boolean
  returned?: boolean
  unclaimed?: boolean
  responseOverdue?: boolean
  withoutDue?: boolean
}

const controlProcedureKeys = [
  "controlSummary",
  "controlPerformance",
  "controlItems",
  "controlActivity",
  "controlSettings",
  "listTokenBindings",
] as const

export const useTaskControlAccess = (workspaceId: string) => {
  const queryClient = useQueryClient()
  const summary = useQuery(
    orpc.tasksAPI.controlSummary.queryOptions({
      input: { workspaceId },
      retry: false,
      refetchOnWindowFocus: "always",
    }),
  )
  const owner = useQuery(
    orpc.tasksAPI.listTokenBindings.queryOptions({
      input: { workspaceId },
      enabled: summary.isSuccess,
      retry: false,
    }),
  )
  const lostAccess = summary.isError && isTaskForbidden(summary.error)

  useEffect(() => {
    if (!lostAccess) {
      return
    }
    for (const procedure of controlProcedureKeys) {
      queryClient.removeQueries({
        queryKey: orpc.tasksAPI[procedure].key(),
      })
    }
  }, [lostAccess, queryClient])

  return {
    canManage: summary.isSuccess,
    isOwner: owner.isSuccess,
    lostAccess,
    summary,
  }
}

export const useTaskControlBoard = (
  filter: ControlFilter,
  enabled: boolean,
) => {
  const summary = useQuery(
    orpc.tasksAPI.controlSummary.queryOptions({
      input: { workspaceId: filter.workspaceId },
      enabled,
      retry: false,
      refetchOnWindowFocus: "always",
    }),
  )
  const performance = useQuery(
    orpc.tasksAPI.controlPerformance.queryOptions({
      input: { workspaceId: filter.workspaceId },
      enabled,
      retry: false,
      refetchOnWindowFocus: "always",
    }),
  )
  const items = useQuery(
    orpc.tasksAPI.controlItems.queryOptions({
      input: {
        workspaceId: filter.workspaceId,
        metric: filter.metric,
        page: filter.page,
        perPage: 20,
        assigneeUserId: filter.assigneeUserId,
        assigneeTeamId: filter.assigneeTeamId,
        repeatedMoves: filter.repeatedMoves,
        returned: filter.returned,
        unclaimed: filter.unclaimed,
        responseOverdue: filter.responseOverdue,
        withoutDue: filter.withoutDue,
      },
      enabled,
      retry: false,
      refetchOnWindowFocus: "always",
    }),
  )
  const activity = useQuery(
    orpc.tasksAPI.controlActivity.queryOptions({
      input: { workspaceId: filter.workspaceId, page: 1, perPage: 20 },
      enabled,
      retry: false,
      refetchOnWindowFocus: "always",
    }),
  )
  const settings = useQuery(
    orpc.tasksAPI.controlSettings.queryOptions({
      input: { workspaceId: filter.workspaceId },
      enabled,
      retry: false,
    }),
  )

  return { summary, performance, items, activity, settings }
}
