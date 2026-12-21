"use client"

import { TASK_LIMITS } from "@chatbotx.io/database/partials"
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
import { orpc } from "@/lib/orpc/query"
import { useInvalidateTasks } from "../hooks/use-invalidate-tasks"
import { extractApiErrorMessage } from "../lib/extract-api-error-message"
import { type SessionTask, scheduleChange } from "../lib/task-actions"
import { TaskDeadlinePresets } from "./task-deadline-presets"

type Props = {
  task: SessionTask
  workspaceId: string
  initialReason: string
  onClose: () => void
}

export const TaskRescheduleDialog = ({
  task,
  workspaceId,
  initialReason,
  onClose,
}: Props) => {
  const t = useTranslations("tasks")
  const common = useTranslations()
  const invalidate = useInvalidateTasks()
  const [dueAt, setDueAt] = useState(task.dueAt)
  const [override, setOverride] = useState<Date | null>()
  const form = useForm({ defaultValues: { reason: initialReason } })
  const reason = useWatch({ control: form.control, name: "reason" }).trim()
  const now = new Date()
  const change = scheduleChange(task, dueAt, now)
  const reminder = override === undefined ? change.reminder : override
  const past =
    reminder &&
    reminder <= now &&
    (override !== undefined || Boolean(task.dueAt && change.changed))
  const late = reminder && dueAt && reminder > dueAt
  const invalid =
    !change.changed ||
    Boolean(past || late) ||
    (change.reasonRequired && !reason) ||
    (Boolean(initialReason) && (!dueAt || dueAt <= now))
  const update = useMutation(
    orpc.tasksAPI.update.mutationOptions({
      onSuccess: async () => {
        toast.success(t("toasts.updated"))
        await invalidate()
        onClose()
      },
    }),
  )
  const handleDateChange = (date?: Date) => {
    if (override && dueAt) {
      setOverride(
        scheduleChange({ dueAt, remindAt: override }, date ?? null, new Date())
          .reminder,
      )
    }
    setDueAt(date ?? null)
  }
  const handleSubmit = () => {
    if (invalid || update.isPending) {
      return
    }
    update.mutate({
      workspaceId,
      id: task.id,
      dueAt,
      reason: reason || undefined,
      remindAt: override,
    })
  }
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!(open || update.isPending)) {
          onClose()
        }
      }}
      open
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("workflow.reschedule")}</DialogTitle>
          <DialogDescription>{task.title}</DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form
            className="space-y-4"
            onSubmit={form.handleSubmit(handleSubmit)}
          >
            <fieldset className="space-y-2" disabled={update.isPending}>
              <legend className="font-medium text-sm">
                {t("fields.dueAt")}
              </legend>
              <DateTimePicker
                onChange={handleDateChange}
                onMonthChange={(date) => date}
                placeholder={t("fields.dueAt")}
                value={dueAt ?? undefined}
              />
              <TaskDeadlinePresets onChange={handleDateChange} />
              {task.dueAt && !initialReason && (
                <Button
                  onClick={() => handleDateChange()}
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  {t("due.none")}
                </Button>
              )}
            </fieldset>
            {change.removeReminder ? (
              <p className="text-muted-foreground text-sm" role="status">
                {t("workflow.reminderRemoved")}
              </p>
            ) : (
              <fieldset className="space-y-2" disabled={update.isPending}>
                <legend className="font-medium text-sm">
                  {t("fields.remindAt")}
                </legend>
                <DateTimePicker
                  onChange={(date) => setOverride(date ?? null)}
                  onMonthChange={(date) => date}
                  placeholder={t("fields.remindAt")}
                  value={reminder ?? undefined}
                />
                {reminder && (
                  <Button
                    onClick={() => setOverride(null)}
                    size="sm"
                    type="button"
                    variant="ghost"
                  >
                    {common("actions.clear")}
                  </Button>
                )}
                {past && (
                  <p className="text-destructive text-sm" role="alert">
                    {t("workflow.reminderPast")}
                  </p>
                )}
                {late && (
                  <p className="text-destructive text-sm" role="alert">
                    {t("flowStep.validation.remindAfterDue")}
                  </p>
                )}
              </fieldset>
            )}
            <TextareaField
              label={t("workflow.reason")}
              maxLength={TASK_LIMITS.maxCommentLength}
              name="reason"
              required={change.reasonRequired}
            />
            {update.error && (
              <p className="text-destructive text-sm" role="alert">
                {extractApiErrorMessage(
                  update.error,
                  common("messages.unknownError"),
                )}
              </p>
            )}
            <DialogFooter>
              <Button
                disabled={update.isPending}
                onClick={onClose}
                type="button"
                variant="outline"
              >
                {common("actions.cancel")}
              </Button>
              <Button disabled={invalid || update.isPending} type="submit">
                {t("actions.save")}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}
