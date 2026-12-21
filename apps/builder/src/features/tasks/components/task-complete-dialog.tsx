"use client"

import { TASK_LIMITS } from "@chatbotx.io/database/partials"
import { TextareaField } from "@chatbotx.io/ui/components/form/textarea-field"
import { Button } from "@chatbotx.io/ui/components/ui/button"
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
import { useForm, useWatch } from "react-hook-form"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import { useInvalidateTasks } from "../hooks/use-invalidate-tasks"
import { extractApiErrorMessage } from "../lib/extract-api-error-message"

type Props = {
  taskId: string
  workspaceId: string
  title: string
  correction?: { messageId: string; text: string }
  onClose: () => void
  onReschedule?: (reason: string) => void
}

export const TaskCompleteDialog = ({
  taskId,
  workspaceId,
  title,
  correction,
  onClose,
  onReschedule,
}: Props) => {
  const t = useTranslations("tasks")
  const common = useTranslations()
  const invalidate = useInvalidateTasks()
  const form = useForm({ defaultValues: { result: correction?.text ?? "" } })
  const text = useWatch({ control: form.control, name: "result" }).trim()
  const onSuccess = async () => {
    toast.success(t("toasts.updated"))
    await invalidate()
    onClose()
  }
  const complete = useMutation(
    orpc.tasksAPI.complete.mutationOptions({ onSuccess }),
  )
  const correct = useMutation(
    orpc.tasksAPI.correctResult.mutationOptions({ onSuccess }),
  )
  const { isPending, error } = correction ? correct : complete
  const action = correction ? t("workflow.correct") : t("actions.complete")
  const handleSubmit = () => {
    if (isPending || !text) {
      return
    }
    const input = { id: taskId, workspaceId, result: text }
    if (correction) {
      correct.mutate({ ...input, messageId: correction.messageId })
      return
    }
    complete.mutate(input)
  }
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!(open || isPending)) {
          onClose()
        }
      }}
      open
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{action}</DialogTitle>
          <DialogDescription>{title}</DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form
            className="space-y-4"
            onSubmit={form.handleSubmit(handleSubmit)}
          >
            <TextareaField
              label={t("feed.system.result")}
              maxLength={TASK_LIMITS.maxCommentLength}
              name="result"
              required
              rows={4}
            />
            {!correction && (
              <div className="flex flex-wrap gap-2">
                {[t("workflow.contacted"), t("workflow.quote")].map((label) => (
                  <Button
                    disabled={isPending}
                    key={label}
                    onClick={() => form.setValue("result", label)}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    {label}
                  </Button>
                ))}
              </div>
            )}
            {onReschedule && (
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="text-muted-foreground">
                  {t("workflow.reschedule")}:
                </span>
                {[t("workflow.noAnswer"), t("workflow.supplier")].map(
                  (label) => (
                    <Button
                      disabled={isPending}
                      key={label}
                      onClick={() =>
                        onReschedule([label, text].filter(Boolean).join(": "))
                      }
                      size="sm"
                      type="button"
                      variant="secondary"
                    >
                      {label}
                    </Button>
                  ),
                )}
              </div>
            )}
            {error && (
              <p className="text-destructive text-sm" role="alert">
                {extractApiErrorMessage(error, common("messages.unknownError"))}
              </p>
            )}
            <DialogFooter>
              <Button
                disabled={isPending}
                onClick={onClose}
                type="button"
                variant="outline"
              >
                {common("actions.cancel")}
              </Button>
              <Button
                disabled={isPending || !text || text === correction?.text}
                type="submit"
              >
                {action}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}
