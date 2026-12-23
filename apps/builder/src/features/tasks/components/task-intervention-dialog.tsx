"use client"

import {
  TASK_LIMITS,
  type TaskPriority,
  taskPriorities,
} from "@chatbotx.io/database/partials"
import { SelectField } from "@chatbotx.io/ui/components/form/select-field"
import { TextareaField } from "@chatbotx.io/ui/components/form/textarea-field"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { DateTimePicker } from "@chatbotx.io/ui/components/ui/date-picker"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Form } from "@chatbotx.io/ui/components/ui/form"
import { useMutation } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { useForm, useWatch } from "react-hook-form"
import { toast } from "sonner"
import { useContactAssigneeOptions } from "@/features/users/provider/user-hook"
import { orpc } from "@/lib/orpc/query"
import { useInvalidateTasks } from "../hooks/use-invalidate-tasks"
import { extractApiErrorMessage } from "../lib/extract-api-error-message"
import { isTaskConflict } from "../lib/request-actions"
import type { SessionTask } from "../lib/task-actions"

type InterventionAction =
  | "assign"
  | "priority"
  | "reschedule"
  | "explain"
  | "control"
  | "reopen"

type Props = {
  task: SessionTask
  workspaceId: string
  onClose: () => void
}

const actionTitleKey = {
  assign: "control.actions.assign",
  priority: "control.actions.priority",
  reschedule: "control.actions.reschedule",
  explain: "control.actions.explain",
  control: "control.actions.control",
  reopen: "control.actions.reopen",
} as const satisfies Record<InterventionAction, string>

const priorityLabelKey = {
  low: "priority.low",
  normal: "priority.normal",
  high: "priority.high",
  urgent: "priority.urgent",
} as const satisfies Record<TaskPriority, string>

export const TaskInterventionDialog = ({
  task,
  workspaceId,
  onClose,
}: Props) => {
  const t = useTranslations("tasks")
  const common = useTranslations()
  const invalidate = useInvalidateTasks()
  const assignees = useContactAssigneeOptions({ autoGroup: false })
  const open = task.status === "todo" || task.status === "in_progress"
  const actions: InterventionAction[] = open
    ? ["assign", "priority", "reschedule", "explain", "control"]
    : ["reopen"]
  const [action, setAction] = useState<InterventionAction>(
    actions[0] ?? "reopen",
  )
  const [dueAt, setDueAt] = useState<Date | undefined>(task.dueAt ?? undefined)
  const form = useForm({
    defaultValues: {
      assignee: "",
      priority: task.priority,
      text: "",
    },
  })
  const assignee = useWatch({ control: form.control, name: "assignee" })
  const priority = useWatch({ control: form.control, name: "priority" })
  const text = useWatch({ control: form.control, name: "text" }).trim()
  const intervene = useMutation(
    orpc.tasksAPI.intervene.mutationOptions({
      onError: async (error) => {
        if (isTaskConflict(error)) {
          toast.error(t("request.conflict"))
          await invalidate()
          return
        }
        toast.error(
          extractApiErrorMessage(error, common("messages.unknownError")),
        )
      },
      onSuccess: async () => {
        toast.success(t("toasts.updated"))
        await invalidate()
        onClose()
      },
    }),
  )

  const needsText = action === "explain" || action === "reopen"
  const needsDue = action === "reschedule" || action === "reopen"
  const futureDue = Boolean(dueAt && dueAt > new Date())
  const invalid =
    (action === "assign" && !assignee) ||
    (needsText && !text) ||
    (needsDue && !futureDue) ||
    intervene.isPending

  const handleSubmit = () => {
    if (invalid) {
      return
    }
    if (action === "assign") {
      intervene.mutate({
        workspaceId,
        id: task.id,
        action,
        assigneeUserId: assignee.startsWith("u_")
          ? assignee.slice(2)
          : undefined,
        assigneeTeamId: assignee.startsWith("t_")
          ? assignee.slice(2)
          : undefined,
      })
      return
    }
    if (action === "priority") {
      intervene.mutate({
        workspaceId,
        id: task.id,
        action,
        priority,
      })
      return
    }
    if (action === "reschedule" && dueAt) {
      intervene.mutate({
        workspaceId,
        id: task.id,
        action,
        dueAt,
        reason: text || undefined,
      })
      return
    }
    if (action === "explain") {
      intervene.mutate({
        workspaceId,
        id: task.id,
        action,
        text,
      })
      return
    }
    if (action === "control") {
      intervene.mutate({
        workspaceId,
        id: task.id,
        action,
        enabled: !task.requiresReview,
      })
      return
    }
    if (action === "reopen" && dueAt) {
      intervene.mutate({
        workspaceId,
        id: task.id,
        action,
        text,
        dueAt,
      })
    }
  }

  return (
    <Dialog onOpenChange={(next) => !next && onClose()} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("control.intervene")}</DialogTitle>
          <DialogDescription>{task.title}</DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault()
              handleSubmit()
            }}
          >
            <div className="flex flex-wrap gap-2">
              {actions.map((item) => (
                <Button
                  aria-pressed={action === item}
                  key={item}
                  onClick={() => setAction(item)}
                  size="sm"
                  type="button"
                  variant={action === item ? "default" : "outline"}
                >
                  {t(actionTitleKey[item])}
                </Button>
              ))}
            </div>
            {action === "assign" ? (
              <SelectField
                label={t("fields.assignee")}
                name="assignee"
                options={assignees}
                required
              />
            ) : null}
            {action === "priority" ? (
              <SelectField
                label={t("fields.priority")}
                name="priority"
                options={taskPriorities.options.map((value) => ({
                  label: t(priorityLabelKey[value]),
                  value,
                }))}
                required
              />
            ) : null}
            {needsDue ? (
              <fieldset className="space-y-2">
                <legend className="font-medium text-sm">
                  {t("fields.dueAt")}
                </legend>
                <DateTimePicker
                  onChange={(date) => setDueAt(date)}
                  onMonthChange={(date) => date}
                  placeholder={t("fields.dueAt")}
                  value={dueAt}
                />
              </fieldset>
            ) : null}
            {action === "control" ? (
              <p className="text-sm">
                {task.requiresReview
                  ? t("control.actions.disableControl")
                  : t("control.actions.enableControl")}
              </p>
            ) : null}
            {needsText || action === "reschedule" ? (
              <TextareaField
                label={
                  action === "reschedule"
                    ? t("workflow.reason")
                    : t("control.comment")
                }
                maxLength={TASK_LIMITS.maxCommentLength}
                name="text"
                required={needsText}
              />
            ) : null}
            {intervene.error && !isTaskConflict(intervene.error) ? (
              <p className="text-destructive text-sm" role="alert">
                {extractApiErrorMessage(
                  intervene.error,
                  common("messages.unknownError"),
                )}
              </p>
            ) : null}
            <DialogFooter>
              <Button onClick={onClose} type="button" variant="ghost">
                {common("actions.cancel")}
              </Button>
              <Button disabled={invalid} type="submit">
                {common("actions.confirm")}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}
