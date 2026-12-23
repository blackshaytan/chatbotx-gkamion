"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { useMutation } from "@tanstack/react-query"
import {
  CheckIcon,
  Clock3Icon,
  ShieldAlertIcon,
  UserCheckIcon,
} from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import { useInvalidateTasks } from "../hooks/use-invalidate-tasks"
import { extractApiErrorMessage } from "../lib/extract-api-error-message"
import { visibleCompletionModes } from "../lib/request-actions"
import type { SessionTask } from "../lib/task-actions"
import { TaskCompleteDialog } from "./task-complete-dialog"
import { TaskInterventionDialog } from "./task-intervention-dialog"
import { TaskRequestPanel } from "./task-request-panel"
import { TaskRescheduleDialog } from "./task-reschedule-dialog"
import { TaskStatusSelect } from "./task-status-select"

type Props = {
  task: SessionTask
  workspaceId: string
  compact?: boolean
  showStatus?: boolean
}
type DialogState =
  | { kind: "complete" }
  | { kind: "reschedule"; reason: string }
  | { kind: "intervene" }

export const TaskActions = ({
  task,
  workspaceId,
  compact = false,
  showStatus = true,
}: Props) => {
  const t = useTranslations("tasks")
  const common = useTranslations()
  const invalidate = useInvalidateTasks()
  const [dialog, setDialog] = useState<DialogState | null>(null)
  const modes = visibleCompletionModes(task)
  const take = useMutation(
    orpc.tasksAPI.take.mutationOptions({
      onError: (err) => {
        toast.error(
          extractApiErrorMessage(err, common("messages.unknownError")),
        )
      },
      onSuccess: () => {
        toast.success(t("toasts.taken"))
      },
      onSettled: () => invalidate(),
    }),
  )
  const handleClose = () => setDialog(null)
  const handleComplete = () => setDialog({ kind: "complete" })
  const handleReschedule = (reason = "") =>
    setDialog({ kind: "reschedule", reason })
  const open = task.status === "todo" || task.status === "in_progress"
  const completeLabel = modes.includes("complete")
    ? t("actions.complete")
    : t("request.submitReview")
  return (
    <div className="flex flex-col items-stretch gap-2">
      <div className="flex flex-wrap items-center gap-1">
        {showStatus && (
          <TaskStatusSelect
            onComplete={handleComplete}
            task={task}
            workspaceId={workspaceId}
          />
        )}
        {task.canTake && (
          <Button
            aria-label={t("actions.take")}
            disabled={take.isPending}
            onClick={() => take.mutate({ workspaceId, id: task.id })}
            size="sm"
            title={t("actions.take")}
            type="button"
            variant="outline"
          >
            <UserCheckIcon aria-hidden="true" />
            {!compact && t("actions.take")}
          </Button>
        )}
        {task.canModify && open && (
          <Button
            aria-label={t("workflow.reschedule")}
            onClick={() => handleReschedule()}
            size="sm"
            title={t("workflow.reschedule")}
            type="button"
            variant="outline"
          >
            <Clock3Icon aria-hidden="true" />
            {!compact && t("workflow.reschedule")}
          </Button>
        )}
        {task.allowedActions?.intervene && (
          <Button
            aria-label={t("control.intervene")}
            onClick={() => setDialog({ kind: "intervene" })}
            size="sm"
            title={t("control.intervene")}
            type="button"
            variant="outline"
          >
            <ShieldAlertIcon aria-hidden="true" />
            {!compact && t("control.intervene")}
          </Button>
        )}
        {modes.length > 0 && (
          <Button
            aria-label={completeLabel}
            onClick={handleComplete}
            size="sm"
            title={completeLabel}
            type="button"
          >
            <CheckIcon aria-hidden="true" />
            {!compact && completeLabel}
          </Button>
        )}
        {dialog?.kind === "complete" && (
          <TaskCompleteDialog
            onClose={handleClose}
            onReschedule={handleReschedule}
            task={task}
            workspaceId={workspaceId}
          />
        )}
        {dialog?.kind === "reschedule" && (
          <TaskRescheduleDialog
            initialReason={dialog.reason}
            onClose={handleClose}
            task={task}
            workspaceId={workspaceId}
          />
        )}
        {dialog?.kind === "intervene" && (
          <TaskInterventionDialog
            onClose={handleClose}
            task={task}
            workspaceId={workspaceId}
          />
        )}
      </div>
      <TaskRequestPanel
        compact={compact}
        task={task}
        workspaceId={workspaceId}
      />
    </div>
  )
}
