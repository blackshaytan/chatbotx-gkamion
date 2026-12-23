"use client"

import { TASK_LIMITS } from "@chatbotx.io/database/partials"
import { SelectField } from "@chatbotx.io/ui/components/form/select-field"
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
import { useMutation, useQuery } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { useForm, useWatch } from "react-hook-form"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import { useInvalidateTasks } from "../hooks/use-invalidate-tasks"
import { extractApiErrorMessage } from "../lib/extract-api-error-message"
import {
  type CompletionMode,
  isTaskConflict,
  visibleCompletionModes,
} from "../lib/request-actions"
import type { SessionTask } from "../lib/task-actions"

type Props = {
  task: SessionTask
  workspaceId: string
  correction?: { messageId: string; text: string }
  onClose: () => void
  onReschedule?: (reason: string) => void
}

export const TaskCompleteDialog = ({
  task,
  workspaceId,
  correction,
  onClose,
  onReschedule,
}: Props) => {
  const t = useTranslations("tasks")
  const common = useTranslations()
  const invalidate = useInvalidateTasks()
  const modes: CompletionMode[] = correction
    ? ["complete"]
    : visibleCompletionModes(task)
  const form = useForm({
    defaultValues: { result: correction?.text ?? "", reviewerUserId: "" },
  })
  const text = useWatch({ control: form.control, name: "result" }).trim()
  const reviewerUserId = useWatch({
    control: form.control,
    name: "reviewerUserId",
  })
  const reviewers = useQuery(
    orpc.tasksAPI.reviewers.queryOptions({
      input: { workspaceId },
      enabled: modes.includes("review"),
    }),
  )
  const reviewerOptions = (reviewers.data?.data ?? [])
    .filter((reviewer) => reviewer.userId !== task.assigneeUserId)
    .map((reviewer) => ({ label: reviewer.name, value: reviewer.userId }))
  const onConflict = async () => {
    toast.error(t("request.conflict"))
    await invalidate()
    onClose()
  }
  const onSuccess = async () => {
    toast.success(t("toasts.updated"))
    await invalidate()
    onClose()
  }
  const onError = async (error: unknown) => {
    if (isTaskConflict(error)) {
      await onConflict()
    }
  }
  const complete = useMutation(
    orpc.tasksAPI.complete.mutationOptions({ onSuccess, onError }),
  )
  const correct = useMutation(
    orpc.tasksAPI.correctResult.mutationOptions({ onSuccess, onError }),
  )
  const review = useMutation(
    orpc.tasksAPI.submitRequest.mutationOptions({ onSuccess, onError }),
  )
  const pending = complete.isPending || correct.isPending || review.isPending
  const error = complete.error ?? correct.error ?? review.error
  let action = t("request.submitReview")
  if (correction) {
    action = t("workflow.correct")
  } else if (modes.includes("complete")) {
    action = t("actions.complete")
  }

  const handleComplete = () => {
    if (pending || !text) {
      return
    }
    const input = { id: task.id, workspaceId, result: text }
    if (correction) {
      correct.mutate({ ...input, messageId: correction.messageId })
      return
    }
    complete.mutate(input)
  }

  const handleReview = () => {
    if (pending || !text || !reviewerUserId) {
      return
    }
    review.mutate({
      id: task.id,
      workspaceId,
      kind: "review",
      reviewerUserId,
      text,
    })
  }

  const handleSubmit = () => {
    if (modes.includes("complete")) {
      handleComplete()
      return
    }
    handleReview()
  }

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!(open || pending)) {
          onClose()
        }
      }}
      open
    >
      <DialogContent className="max-h-[calc(100dvh-2rem)] min-w-0 overflow-hidden sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{action}</DialogTitle>
          <DialogDescription>{task.title}</DialogDescription>
        </DialogHeader>
        {modes.length === 0 && !correction ? (
          <p className="text-muted-foreground text-sm" role="status">
            {t("request.waiting")}
          </p>
        ) : (
          <Form {...form}>
            <form
              className="min-w-0 space-y-4"
              onSubmit={form.handleSubmit(handleSubmit)}
            >
              <TextareaField
                className="min-w-0"
                label={t("feed.system.result")}
                maxLength={TASK_LIMITS.maxCommentLength}
                name="result"
                required
                rows={4}
              />
              {!correction && (
                <div className="flex flex-wrap gap-2">
                  {[t("workflow.contacted"), t("workflow.quote")].map(
                    (label) => (
                      <Button
                        disabled={pending}
                        key={label}
                        onClick={() => form.setValue("result", label)}
                        size="sm"
                        type="button"
                        variant="outline"
                      >
                        {label}
                      </Button>
                    ),
                  )}
                </div>
              )}
              {modes.includes("review") &&
                (reviewerOptions.length === 0 && !reviewers.isPending ? (
                  <p className="text-muted-foreground text-sm" role="status">
                    {t("request.noReviewer")}
                  </p>
                ) : (
                  <SelectField
                    label={t("request.reviewer")}
                    name="reviewerUserId"
                    options={reviewerOptions}
                    required={!modes.includes("complete")}
                  />
                ))}
              {onReschedule && (
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="text-muted-foreground">
                    {t("workflow.reschedule")}:
                  </span>
                  {[t("workflow.noAnswer"), t("workflow.supplier")].map(
                    (label) => (
                      <Button
                        disabled={pending}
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
              {error && !isTaskConflict(error) && (
                <p className="text-destructive text-sm" role="alert">
                  {extractApiErrorMessage(
                    error,
                    common("messages.unknownError"),
                  )}
                </p>
              )}
              <DialogFooter className="flex-wrap">
                <Button
                  disabled={pending}
                  onClick={onClose}
                  type="button"
                  variant="outline"
                >
                  {common("actions.cancel")}
                </Button>
                {modes.includes("review") && modes.includes("complete") && (
                  <Button
                    disabled={
                      pending ||
                      !text ||
                      !reviewerUserId ||
                      reviewerOptions.length === 0
                    }
                    onClick={handleReview}
                    type="button"
                    variant="secondary"
                  >
                    {t("request.submitReview")}
                  </Button>
                )}
                <Button
                  disabled={
                    pending ||
                    !text ||
                    text === correction?.text ||
                    (modes.includes("review") &&
                      !modes.includes("complete") &&
                      (!reviewerUserId || reviewerOptions.length === 0))
                  }
                  type="submit"
                >
                  {action}
                </Button>
              </DialogFooter>
            </form>
          </Form>
        )}
      </DialogContent>
    </Dialog>
  )
}
