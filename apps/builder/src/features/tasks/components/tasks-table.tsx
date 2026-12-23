"use client"

import { DataTable } from "@chatbotx.io/ui/components/data-table/data-table"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { useDataTable } from "@chatbotx.io/ui/hooks/use-data-table"
import type { ColumnDef } from "@tanstack/react-table"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useMemo } from "react"
import type { z } from "zod"
import type { taskPrivateResource } from "../schema/public"
import { TaskActions } from "./task-actions"
import { TaskAssigneeLabel } from "./task-assignee-label"
import { TaskDueLabel } from "./task-due-label"
import { TaskPriorityBadge } from "./task-priority-badge"
import { TaskQueueCard } from "./task-queue-card"
import { TaskUnreadBadge } from "./task-unread-badge"

type Task = z.infer<typeof taskPrivateResource>

type TasksTableProps = {
  workspaceId: string
  tasks: Task[]
  pageCount: number
  onTaskSelect: (task: Task) => void
  onDetails: (taskId: string) => void
  isPending: boolean
}

export const TasksTable = ({
  workspaceId,
  tasks,
  pageCount,
  onTaskSelect,
  onDetails,
  isPending,
}: TasksTableProps) => {
  const t = useTranslations("tasks")
  const commonT = useTranslations()

  const columns = useMemo<ColumnDef<Task>[]>(
    () => [
      {
        id: "status",
        header: commonT("fields.status.label"),
        cell: ({ row }) => (
          <TaskActions compact task={row.original} workspaceId={workspaceId} />
        ),
        enableSorting: false,
      },
      {
        id: "title",
        accessorKey: "title",
        header: t("fields.title"),
        cell: ({ row }) => (
          <Button
            className="h-auto max-w-72 justify-start whitespace-normal p-0 text-start"
            id={`staff-task-row-${row.original.id}`}
            onClick={() => onTaskSelect(row.original)}
            variant="link"
          >
            <span className="flex items-center gap-2">
              {row.original.title}
              <TaskUnreadBadge count={row.original.unreadCount} />
            </span>
          </Button>
        ),
        enableSorting: false,
      },
      {
        id: "assignee",
        header: t("fields.assignee"),
        cell: ({ row }) => (
          <TaskAssigneeLabel
            assigneeTeamId={row.original.assigneeTeamId}
            assigneeUserId={row.original.assigneeUserId}
          />
        ),
        enableSorting: false,
      },
      {
        id: "dueAt",
        header: t("fields.dueAt"),
        cell: ({ row }) => (
          <div className="space-y-1">
            <TaskDueLabel
              dueAt={row.original.dueAt}
              status={row.original.status}
            />
            {row.original.request && (
              <p className="text-muted-foreground text-xs">
                {row.original.request.kind === "review"
                  ? t("request.review")
                  : t("request.decision")}
                {row.original.needsClarification
                  ? ` · ${t("request.clarification")}`
                  : ` · ${t("request.waiting")}`}
              </p>
            )}
            {row.original.needsNewDue && (
              <p className="text-amber-700 text-xs dark:text-amber-400">
                {t("request.needsNewDue")}
              </p>
            )}
          </div>
        ),
        enableSorting: false,
      },
      {
        id: "priority",
        header: t("fields.priority"),
        cell: ({ row }) => (
          <TaskPriorityBadge priority={row.original.priority} />
        ),
        enableSorting: false,
      },
      {
        id: "contact",
        header: t("fields.contact"),
        cell: ({ row }) => {
          const contactTarget = row.original.targets.find(
            (target) => target.type === "contact",
          )
          const conversationTarget = row.original.targets.find(
            (target) => target.type === "conversation",
          )

          if (contactTarget?.hidden) {
            return <span className="text-muted-foreground">{t("hidden")}</span>
          }

          if (!contactTarget?.label) {
            return <span>—</span>
          }

          if (conversationTarget?.hidden || !conversationTarget?.id) {
            return <span>{contactTarget.label}</span>
          }

          return (
            <Button
              className="h-auto p-0"
              onClick={() => onTaskSelect(row.original)}
              variant="link"
            >
              {contactTarget.label}
            </Button>
          )
        },
        enableSorting: false,
      },
      {
        id: "details",
        header: t("workflow.details"),
        cell: ({ row }) => (
          <Button
            onClick={() => onDetails(row.original.id)}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("workflow.details")}
          </Button>
        ),
        enableSorting: false,
      },
    ],
    [commonT, onDetails, onTaskSelect, t, workspaceId],
  )

  const { table } = useDataTable({
    data: tasks,
    columns,
    pageCount,
    initialState: { pagination: { pageSize: 20, pageIndex: 0 } },
    getRowId: (task) => task.id,
    shallow: true,
    clearOnDefault: true,
  })

  if (isPending) {
    return (
      <div
        aria-label={commonT("actions.loading")}
        className="flex min-h-24 items-center justify-center"
        role="status"
      >
        <Loader2Icon aria-hidden="true" className="animate-spin" />
      </div>
    )
  }

  return (
    <DataTable
      labels={{ noResults: t("empty") }}
      mobileCard={({ original }) => (
        <TaskQueueCard
          onDetails={onDetails}
          onOpen={onTaskSelect}
          task={original}
          workspaceId={workspaceId}
        />
      )}
      table={table}
    />
  )
}
