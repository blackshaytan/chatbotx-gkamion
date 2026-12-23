"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@chatbotx.io/ui/components/ui/table"
import { useFormatter, useTranslations } from "next-intl"
import { useState } from "react"
import {
  useInboxTeams,
  useWorkspaceMembers,
} from "@/features/users/provider/user-hook"
import { useTaskControlBoard } from "../hooks/use-task-control"
import { useTaskSearchParams } from "../hooks/use-task-search-params"
import type { ControlMetric } from "../schema/control"
import { parseActivityRow, TaskControlActivity } from "./task-control-activity"
import { TaskControlMetrics } from "./task-control-metrics"
import { TaskWorkSchedule } from "./task-work-schedule"

type Props = {
  workspaceId: string
  isOwner: boolean
}

const problemFlags = [
  "repeatedMoves",
  "returned",
  "withoutDue",
  "unclaimed",
  "responseOverdue",
] as const

const problemLabelKey = {
  repeatedMoves: "control.metrics.repeatedMoves",
  returned: "control.metrics.returned",
  withoutDue: "control.metrics.withoutDue",
  unclaimed: "control.metrics.unclaimed",
  responseOverdue: "control.metrics.responseOverdue",
} as const satisfies Record<(typeof problemFlags)[number], string>

const performanceMetrics = [
  "open",
  "inProgress",
  "executorOverdue",
  "withoutDue",
  "waiting",
  "doneToday",
  "lastAction",
] as const

const performanceLabelKey = {
  open: "control.metrics.open",
  inProgress: "control.metrics.inProgress",
  executorOverdue: "control.metrics.executorOverdue",
  withoutDue: "control.metrics.withoutDue",
  waiting: "control.metrics.waiting",
  doneToday: "control.metrics.doneToday",
  lastAction: "control.metrics.lastAction",
} as const satisfies Record<(typeof performanceMetrics)[number], string>

type PerformanceRow = {
  assigneeUserId: string | null
  assigneeTeamId: string | null
  open: number
  inProgress: number
  executorOverdue: number
  withoutDue: number
  waiting: number
  doneToday: number
  lastActionAt: Date | null
  lastActionTaskId: string | null
}

export const TaskControlPage = ({ workspaceId, isOwner }: Props) => {
  const t = useTranslations("tasks")
  const common = useTranslations()
  const formatter = useFormatter()
  const [
    {
      metric,
      page,
      assigneeUserId,
      assigneeTeamId,
      repeatedMoves,
      returned,
      unclaimed,
      responseOverdue,
      withoutDue,
    },
    setSearchParams,
  ] = useTaskSearchParams()
  const selectedMetric = metric ?? "review"
  const board = useTaskControlBoard(
    {
      workspaceId,
      metric: selectedMetric,
      page,
      assigneeUserId: assigneeUserId ?? undefined,
      assigneeTeamId: assigneeTeamId ?? undefined,
      repeatedMoves: repeatedMoves ?? undefined,
      returned: returned ?? undefined,
      unclaimed: unclaimed ?? undefined,
      responseOverdue: responseOverdue ?? undefined,
      withoutDue: withoutDue ?? undefined,
    },
    true,
  )
  const { data: members = [] } = useWorkspaceMembers(workspaceId)
  const { data: teams = [] } = useInboxTeams(workspaceId)
  const [expanded, setExpanded] = useState<string | null>(null)

  const rowName = (row: PerformanceRow) => {
    if (row.assigneeUserId) {
      return (
        members.find((member) => member.userId === row.assigneeUserId)?.user
          ?.name ?? t("hidden")
      )
    }
    if (row.assigneeTeamId) {
      return (
        teams.find((team) => team.id === row.assigneeTeamId)?.name ??
        t("hidden")
      )
    }
    return t("control.unassigned")
  }

  const handleMetric = async (next: ControlMetric) => {
    await setSearchParams({
      view: "control",
      metric: next,
      page: 1,
    })
  }

  const handleProblem = async (flag: (typeof problemFlags)[number]) => {
    const current = {
      repeatedMoves,
      returned,
      withoutDue,
      unclaimed,
      responseOverdue,
    }[flag]
    await setSearchParams({
      [flag]: current ? null : true,
      page: 1,
    })
  }

  const metricValue = (
    item: (typeof performanceMetrics)[number],
    row: PerformanceRow,
  ) => {
    if (item !== "lastAction") {
      return row[item]
    }
    if (!row.lastActionAt) {
      return "—"
    }
    return formatter.dateTime(row.lastActionAt, {
      dateStyle: "short",
      timeStyle: "short",
    })
  }

  const handlePerformance = async (
    next: ControlMetric,
    row: PerformanceRow,
  ) => {
    if (next === "lastAction" && row.lastActionTaskId) {
      await setSearchParams({ task: row.lastActionTaskId })
      return
    }
    await setSearchParams({
      view: "control",
      metric: next,
      page: 1,
      assigneeUserId: row.assigneeUserId,
      assigneeTeamId: row.assigneeTeamId,
    })
  }

  const summary = board.summary.data
  const items = board.items.data
  const performance = board.performance.data?.data ?? []
  const activityRows = (board.activity.data?.data ?? []).map(parseActivityRow)

  return (
    <div className="space-y-6">
      {board.summary.isError ? (
        <div className="space-y-2" role="alert">
          <p>{common("messages.unknownError")}</p>
          <Button onClick={() => board.summary.refetch()} type="button">
            {common("actions.retry")}
          </Button>
        </div>
      ) : null}
      {summary ? (
        <TaskControlMetrics
          onSelect={handleMetric}
          selected={selectedMetric}
          summary={summary}
        />
      ) : null}

      <div className="flex flex-wrap gap-2">
        {problemFlags.map((flag) => {
          const active = Boolean(
            {
              repeatedMoves,
              returned,
              withoutDue,
              unclaimed,
              responseOverdue,
            }[flag],
          )
          return (
            <Button
              aria-pressed={active}
              key={flag}
              onClick={() => handleProblem(flag)}
              size="sm"
              type="button"
              variant={active ? "default" : "outline"}
            >
              {t(problemLabelKey[flag])}
            </Button>
          )
        })}
      </div>

      <section className="space-y-3">
        <h2 className="font-semibold">{t("control.performance")}</h2>
        {board.performance.isError ? (
          <div className="space-y-2" role="alert">
            <p>{common("messages.unknownError")}</p>
            <Button onClick={() => board.performance.refetch()} type="button">
              {common("actions.retry")}
            </Button>
          </div>
        ) : null}
        <div className="hidden overflow-x-auto md:block">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("control.employee")}</TableHead>
                {performanceMetrics.map((item) => (
                  <TableHead key={item}>
                    {t(performanceLabelKey[item])}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {performance.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={8}>{t("control.empty")}</TableCell>
                </TableRow>
              ) : (
                performance.map((row) => (
                  <TableRow
                    key={`${row.assigneeUserId ?? "u"}-${row.assigneeTeamId ?? "t"}`}
                  >
                    <TableCell>{rowName(row)}</TableCell>
                    {performanceMetrics.map((item) => (
                      <TableCell key={item}>
                        <Button
                          className="h-auto px-1"
                          onClick={() => handlePerformance(item, row)}
                          type="button"
                          variant="link"
                        >
                          {metricValue(item, row)}
                        </Button>
                      </TableCell>
                    ))}
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
        <div className="space-y-2 md:hidden">
          {performance.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              {t("control.empty")}
            </p>
          ) : (
            performance.map((row) => {
              const id = `${row.assigneeUserId ?? "u"}-${row.assigneeTeamId ?? "t"}`
              const open = expanded === id
              return (
                <div className="rounded-md border p-3" key={id}>
                  <Button
                    aria-expanded={open}
                    className="h-auto w-full justify-between px-0"
                    onClick={() => setExpanded(open ? null : id)}
                    type="button"
                    variant="ghost"
                  >
                    <span>{rowName(row)}</span>
                    <span>{row.open}</span>
                  </Button>
                  {open ? (
                    <div className="mt-2 grid grid-cols-2 gap-2">
                      {performanceMetrics.map((item) => (
                        <Button
                          className="h-auto justify-between"
                          key={item}
                          onClick={() => handlePerformance(item, row)}
                          type="button"
                          variant="outline"
                        >
                          <span>{t(performanceLabelKey[item])}</span>
                          <span>{metricValue(item, row)}</span>
                        </Button>
                      ))}
                    </div>
                  ) : null}
                </div>
              )
            })
          )}
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="font-semibold">{t("control.items")}</h2>
        {board.items.isError ? (
          <div className="space-y-2" role="alert">
            <p>{common("messages.unknownError")}</p>
            <Button onClick={() => board.items.refetch()} type="button">
              {common("actions.retry")}
            </Button>
          </div>
        ) : null}
        {board.items.isPending ? (
          <p className="text-muted-foreground text-sm">
            {common("actions.loading")}
          </p>
        ) : null}
        {items && items.data.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t("control.empty")}</p>
        ) : null}
        <ul className="space-y-2">
          {(items?.data ?? []).map((task) => (
            <li key={task.id}>
              <Button
                className="h-auto w-full flex-col items-start gap-1 py-3"
                id={`staff-task-control-${task.id}`}
                onClick={() => setSearchParams({ task: task.id })}
                type="button"
                variant="outline"
              >
                <span className="font-medium">{task.title}</span>
                <span className="text-muted-foreground text-xs">
                  {task.dueAt
                    ? formatter.dateTime(task.dueAt, {
                        dateStyle: "medium",
                        timeStyle: "short",
                      })
                    : t("due.none")}
                </span>
              </Button>
            </li>
          ))}
        </ul>
        {items && items.pageCount > 1 ? (
          <div className="flex gap-2">
            <Button
              disabled={page <= 1}
              onClick={() => setSearchParams({ page: page - 1 })}
              type="button"
              variant="outline"
            >
              {common("actions.prev")}
            </Button>
            <Button
              disabled={page >= items.pageCount}
              onClick={() => setSearchParams({ page: page + 1 })}
              type="button"
              variant="outline"
            >
              {common("actions.next")}
            </Button>
          </div>
        ) : null}
      </section>

      <TaskControlActivity
        isError={board.activity.isError}
        isPending={board.activity.isPending}
        onOpen={(taskId) => setSearchParams({ task: taskId })}
        onRetry={() => board.activity.refetch()}
        rows={activityRows}
        workspaceId={workspaceId}
      />

      {board.settings.data ? (
        <TaskWorkSchedule
          editable={isOwner}
          settings={board.settings.data}
          workspaceId={workspaceId}
        />
      ) : null}
      {board.settings.isError ? (
        <div className="space-y-2" role="alert">
          <p>{common("messages.unknownError")}</p>
          <Button onClick={() => board.settings.refetch()} type="button">
            {common("actions.retry")}
          </Button>
        </div>
      ) : null}
    </div>
  )
}
