"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { useMutation } from "@tanstack/react-query"
import { useFormatter, useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import { useWorkspaceMembers } from "@/features/users/provider/user-hook"
import { orpc } from "@/lib/orpc/query"
import { useInvalidateTasks } from "../hooks/use-invalidate-tasks"
import { extractApiErrorMessage } from "../lib/extract-api-error-message"
import {
  isTaskConflict,
  type RequestReply,
  replyActions,
} from "../lib/request-actions"
import type { SessionTask } from "../lib/task-actions"
import { TaskRequestDialog } from "./task-request-dialog"

type Props = {
  task: SessionTask
  workspaceId: string
  compact?: boolean
}

const kindLabelKey = {
  review: "request.review",
  decision: "request.decision",
} as const

const respondByClass = (overdue: boolean, warning: boolean) => {
  if (overdue) {
    return "font-medium text-destructive"
  }
  if (warning) {
    return "font-medium text-amber-700 dark:text-amber-400"
  }
  return "text-muted-foreground"
}

const respondBySuffix = (
  overdue: boolean,
  warning: boolean,
  overdueLabel: string,
  warningLabel: string,
) => {
  if (overdue) {
    return ` · ${overdueLabel}`
  }
  if (warning) {
    return ` · ${warningLabel}`
  }
  return null
}

const replyLabelKey = {
  accepted: "request.replies.accepted",
  rework: "request.replies.rework",
  approved: "request.replies.approved",
  declined: "request.replies.declined",
  clarify: "request.replies.clarify",
} as const satisfies Record<RequestReply, string>

export const TaskRequestPanel = ({
  task,
  workspaceId,
  compact = false,
}: Props) => {
  const t = useTranslations("tasks")
  const common = useTranslations()
  const formatter = useFormatter()
  const invalidate = useInvalidateTasks()
  const { data: members = [] } = useWorkspaceMembers(workspaceId)
  const [dialog, setDialog] = useState<
    | { kind: "decision" }
    | { kind: "supplement" }
    | { kind: "reply"; reply: RequestReply }
    | null
  >(null)
  const request = task.request
  const allowed = task.allowedActions
  const reviewerName =
    members.find((member) => member.userId === request?.reviewerUserId)?.user
      ?.name ?? t("hidden")
  const warning =
    request?.phase === "waiting" &&
    request.warningAt &&
    request.warningAt.getTime() <= Date.now()
  const overdue =
    request?.phase === "waiting" &&
    request.respondBy &&
    request.respondBy.getTime() <= Date.now()

  const claim = useMutation(
    orpc.tasksAPI.claimRequest.mutationOptions({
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
      },
    }),
  )

  if (
    !(
      request ||
      task.needsNewDue ||
      task.needsClarification ||
      allowed?.submitDecision
    )
  ) {
    return null
  }

  return (
    <div className="space-y-2 text-sm">
      {request && (
        <div className="space-y-1">
          <p className="font-medium">
            {t(kindLabelKey[request.kind])}
            {request.phase === "clarification"
              ? ` · ${t("request.clarification")}`
              : ` · ${t("request.waiting")}`}
          </p>
          {!compact && (
            <p className="text-muted-foreground">
              {t("request.reviewer")}: {reviewerName}
            </p>
          )}
          {request.respondBy && (
            <p className={respondByClass(Boolean(overdue), Boolean(warning))}>
              {t("request.respondBy")}:{" "}
              {formatter.dateTime(request.respondBy, {
                dateStyle: "medium",
                timeStyle: "short",
              })}
              {respondBySuffix(
                Boolean(overdue),
                Boolean(warning),
                t("request.overdue"),
                t("request.warning"),
              )}
            </p>
          )}
          {task.risk && <p className="text-destructive">{t("request.risk")}</p>}
        </div>
      )}
      {task.needsNewDue && (
        <p className="text-amber-700 dark:text-amber-400">
          {t("request.needsNewDue")}
          {task.initialDueAt
            ? ` · ${t("request.originalDue")}: ${formatter.dateTime(
                task.initialDueAt,
                { dateStyle: "medium", timeStyle: "short" },
              )}`
            : null}
        </p>
      )}
      <div className="flex flex-wrap gap-1">
        {allowed?.submitDecision && (
          <Button
            onClick={() => setDialog({ kind: "decision" })}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("request.submitDecision")}
          </Button>
        )}
        {allowed?.claim && request && (
          <Button
            disabled={claim.isPending}
            onClick={() =>
              claim.mutate({
                id: task.id,
                workspaceId,
                requestId: request.id,
                revision: request.revision,
              })
            }
            size="sm"
            type="button"
            variant="outline"
          >
            {t("request.claim")}
          </Button>
        )}
        {allowed?.supplement && (
          <Button
            onClick={() => setDialog({ kind: "supplement" })}
            size="sm"
            type="button"
          >
            {t("request.supplement")}
          </Button>
        )}
        {allowed?.reply &&
          request &&
          replyActions(request.kind).map((reply) => (
            <Button
              key={reply}
              onClick={() => setDialog({ kind: "reply", reply })}
              size="sm"
              type="button"
              variant={
                reply === "rework" || reply === "declined"
                  ? "outline"
                  : "default"
              }
            >
              {t(replyLabelKey[reply])}
            </Button>
          ))}
      </div>
      {dialog && (
        <TaskRequestDialog
          mode={dialog}
          onClose={() => setDialog(null)}
          task={task}
          workspaceId={workspaceId}
        />
      )}
    </div>
  )
}
