"use client"

import {
  type TaskStatus,
  taskStatusValues,
} from "@chatbotx.io/database/partials"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@chatbotx.io/ui/components/ui/select"
import { useMutation } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import { useInvalidateTasks } from "../hooks/use-invalidate-tasks"
import { extractApiErrorMessage } from "../lib/extract-api-error-message"
import { type SessionTask, statusAction } from "../lib/task-actions"

type TaskStatusSelectProps = {
  task: SessionTask
  workspaceId: string
  onComplete: () => void
}

const statusLabelKeyByStatus = {
  todo: "status.todo",
  in_progress: "status.in_progress",
  done: "status.done",
  canceled: "status.canceled",
} as const satisfies Record<TaskStatus, string>

const isTaskStatus = (value: string): value is TaskStatus =>
  taskStatusValues.some((status) => status === value)

export const TaskStatusSelect = ({
  task,
  workspaceId,
  onComplete,
}: TaskStatusSelectProps) => {
  const t = useTranslations("tasks")
  const commonT = useTranslations()
  const invalidateTasks = useInvalidateTasks()
  const statusItems = taskStatusValues.map((status) => ({
    label: t(statusLabelKeyByStatus[status]),
    value: status,
  }))
  const updateTaskMutation = useMutation(
    orpc.tasksAPI.update.mutationOptions({
      onError: (error) => {
        toast.error(
          extractApiErrorMessage(error, commonT("messages.unknownError")),
        )
      },
      onSuccess: async () => {
        toast.success(t("toasts.updated"))
        await invalidateTasks()
      },
    }),
  )

  const handleStatusChange = (value: unknown) => {
    if (
      !(typeof value === "string" && isTaskStatus(value)) ||
      value === task.status
    ) {
      return
    }

    if (statusAction(value) === "result") {
      onComplete()
      return
    }
    updateTaskMutation.mutate({
      id: task.id,
      status: value,
      workspaceId,
    })
  }

  if (!task.canModify) {
    return (
      <span className="text-sm">{t(statusLabelKeyByStatus[task.status])}</span>
    )
  }

  return (
    <Select
      disabled={updateTaskMutation.isPending}
      items={statusItems}
      onValueChange={handleStatusChange}
      value={task.status}
    >
      <SelectTrigger aria-label={t("title")}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {taskStatusValues.map((status) => (
          <SelectItem key={status} value={status}>
            {t(statusLabelKeyByStatus[status])}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
