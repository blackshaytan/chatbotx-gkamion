"use client"

import { TASK_LIMITS } from "@chatbotx.io/database/partials"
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
import { useMutation, useQuery } from "@tanstack/react-query"
import { PaperclipIcon, XIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useRef, useState } from "react"
import { useForm, useWatch } from "react-hook-form"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import { useInvalidateTasks } from "../hooks/use-invalidate-tasks"
import { extractApiErrorMessage } from "../lib/extract-api-error-message"
import { isTaskConflict, type RequestReply } from "../lib/request-actions"
import type { SessionTask } from "../lib/task-actions"

const MAX_FILES = 10
const MAX_FILE_BYTES = 25 * 1024 * 1024

type UploadedAttachment = {
  key: string
  name: string
}

type DialogMode =
  | { kind: "decision" }
  | { kind: "supplement" }
  | { kind: "reply"; reply: RequestReply }

type Props = {
  task: SessionTask
  workspaceId: string
  mode: DialogMode
  onClose: () => void
}

export const TaskRequestDialog = ({
  task,
  workspaceId,
  mode,
  onClose,
}: Props) => {
  const t = useTranslations("tasks")
  const common = useTranslations()
  const invalidate = useInvalidateTasks()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [attachments, setAttachments] = useState<UploadedAttachment[]>([])
  const [dueAt, setDueAt] = useState<Date | undefined>()
  const [isUploading, setIsUploading] = useState(false)
  const form = useForm({
    defaultValues: { text: "", reviewerUserId: "" },
  })
  const text = useWatch({ control: form.control, name: "text" }).trim()
  const reviewerUserId = useWatch({
    control: form.control,
    name: "reviewerUserId",
  })
  const reviewers = useQuery(
    orpc.tasksAPI.reviewers.queryOptions({
      input: { workspaceId },
      enabled: mode.kind === "decision",
    }),
  )
  const reviewerOptions = (reviewers.data?.data ?? [])
    .filter((reviewer) => reviewer.userId !== task.assigneeUserId)
    .map((reviewer) => ({ label: reviewer.name, value: reviewer.userId }))
  const reply = mode.kind === "reply" ? mode.reply : undefined
  const textRequired =
    mode.kind !== "reply" || reply === "rework" || reply === "clarify"
  const titleKeyByReply = {
    accepted: "request.replies.accepted",
    rework: "request.replies.rework",
    approved: "request.replies.approved",
    declined: "request.replies.declined",
    clarify: "request.replies.clarify",
  } as const
  let titleKey:
    | "request.submitDecision"
    | "request.supplement"
    | (typeof titleKeyByReply)[RequestReply] =
    titleKeyByReply[reply ?? "accepted"]
  if (mode.kind === "decision") {
    titleKey = "request.submitDecision"
  } else if (mode.kind === "supplement") {
    titleKey = "request.supplement"
  }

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

  const submit = useMutation(
    orpc.tasksAPI.submitRequest.mutationOptions({ onSuccess, onError }),
  )
  const supplement = useMutation(
    orpc.tasksAPI.supplementRequest.mutationOptions({ onSuccess, onError }),
  )
  const replyMutation = useMutation(
    orpc.tasksAPI.replyRequest.mutationOptions({ onSuccess, onError }),
  )
  const upload = useMutation(orpc.tasksAPI.attachments.upload.mutationOptions())
  const pending =
    submit.isPending || supplement.isPending || replyMutation.isPending
  const error = submit.error ?? supplement.error ?? replyMutation.error
  const request = task.request

  const handleFiles = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ""
    if (files.length === 0) {
      return
    }
    if (attachments.length + files.length > MAX_FILES) {
      toast.error(t("feed.toasts.maxFiles"))
      return
    }
    if (files.some((file) => file.size > MAX_FILE_BYTES)) {
      toast.error(t("feed.toasts.fileTooLarge"))
      return
    }
    setIsUploading(true)
    try {
      const uploaded: UploadedAttachment[] = []
      for (const file of files) {
        const result = await upload.mutateAsync({
          file,
          id: task.id,
          workspaceId,
        })
        uploaded.push({ key: result.key, name: result.name })
      }
      setAttachments((current) => [...current, ...uploaded])
    } catch (uploadError) {
      toast.error(
        extractApiErrorMessage(uploadError, common("messages.unknownError")),
      )
    } finally {
      setIsUploading(false)
    }
  }

  const handleSubmit = () => {
    if (pending || isUploading) {
      return
    }
    if (textRequired && !text) {
      return
    }
    if (mode.kind === "decision") {
      if (!reviewerUserId) {
        return
      }
      submit.mutate({
        id: task.id,
        workspaceId,
        kind: "decision",
        reviewerUserId,
        text,
        attachments: attachments.map(({ key, name }) => ({ key, name })),
      })
      return
    }
    if (!request) {
      return
    }
    if (mode.kind === "supplement") {
      supplement.mutate({
        id: task.id,
        workspaceId,
        requestId: request.id,
        revision: request.revision,
        text,
        attachments: attachments.map(({ key, name }) => ({ key, name })),
      })
      return
    }
    if (reply === "rework") {
      if (!dueAt || dueAt <= new Date()) {
        return
      }
      replyMutation.mutate({
        id: task.id,
        workspaceId,
        requestId: request.id,
        revision: request.revision,
        reply,
        text,
        dueAt,
      })
      return
    }
    if (reply === "clarify") {
      replyMutation.mutate({
        id: task.id,
        workspaceId,
        requestId: request.id,
        revision: request.revision,
        reply,
        text,
      })
      return
    }
    if (reply === "approved" || reply === "declined") {
      replyMutation.mutate({
        id: task.id,
        workspaceId,
        requestId: request.id,
        revision: request.revision,
        reply,
        text: text || undefined,
      })
      return
    }
    replyMutation.mutate({
      id: task.id,
      workspaceId,
      requestId: request.id,
      revision: request.revision,
      reply: "accepted",
      text: text || undefined,
    })
  }

  const submitDisabled =
    pending ||
    isUploading ||
    (textRequired && !text) ||
    (mode.kind === "decision" &&
      (!reviewerUserId || reviewerOptions.length === 0)) ||
    (reply === "rework" && (!dueAt || dueAt <= new Date()))

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!(open || pending)) {
          onClose()
        }
      }}
      open
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t(titleKey)}</DialogTitle>
          <DialogDescription>{task.title}</DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form
            className="space-y-4"
            onSubmit={form.handleSubmit(handleSubmit)}
          >
            {mode.kind === "decision" && (
              <>
                {reviewers.isError ? (
                  <p className="text-destructive text-sm" role="alert">
                    {extractApiErrorMessage(
                      reviewers.error,
                      common("messages.unknownError"),
                    )}
                  </p>
                ) : null}
                {reviewerOptions.length === 0 && !reviewers.isPending ? (
                  <p className="text-muted-foreground text-sm" role="status">
                    {t("request.noReviewer")}
                  </p>
                ) : (
                  <SelectField
                    label={t("request.reviewer")}
                    name="reviewerUserId"
                    options={reviewerOptions}
                    required
                  />
                )}
              </>
            )}
            <TextareaField
              label={
                mode.kind === "decision"
                  ? t("request.question")
                  : t("feed.system.result")
              }
              maxLength={TASK_LIMITS.maxCommentLength}
              name="text"
              required={textRequired}
              rows={4}
            />
            {(mode.kind === "decision" || mode.kind === "supplement") && (
              <div className="space-y-2">
                <input
                  accept="*/*"
                  className="sr-only"
                  multiple
                  onChange={handleFiles}
                  ref={fileInputRef}
                  type="file"
                />
                <Button
                  disabled={pending || isUploading}
                  onClick={() => fileInputRef.current?.click()}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  <PaperclipIcon aria-hidden="true" />
                  {isUploading ? t("feed.uploading") : t("feed.attach")}
                </Button>
                {attachments.map((file) => (
                  <div
                    className="flex items-center justify-between gap-2 text-sm"
                    key={file.key}
                  >
                    <span className="truncate">{file.name}</span>
                    <Button
                      aria-label={t("feed.removeAttachment", {
                        name: file.name,
                      })}
                      onClick={() =>
                        setAttachments((current) =>
                          current.filter((item) => item.key !== file.key),
                        )
                      }
                      size="icon"
                      type="button"
                      variant="ghost"
                    >
                      <XIcon aria-hidden="true" />
                    </Button>
                  </div>
                ))}
              </div>
            )}
            {reply === "rework" && (
              <div className="space-y-2">
                <span className="text-sm">{t("fields.dueAt")}</span>
                <DateTimePicker
                  onChange={setDueAt}
                  placeholder={t("fields.dueAt")}
                  value={dueAt}
                />
              </div>
            )}
            {error && !isTaskConflict(error) && (
              <p className="text-destructive text-sm" role="alert">
                {extractApiErrorMessage(error, common("messages.unknownError"))}
              </p>
            )}
            <DialogFooter>
              <Button
                disabled={pending}
                onClick={onClose}
                type="button"
                variant="outline"
              >
                {common("actions.cancel")}
              </Button>
              <Button disabled={submitDisabled} type="submit">
                {t(titleKey)}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}
