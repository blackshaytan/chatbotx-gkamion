"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { useQuery } from "@tanstack/react-query"
import { ArrowLeftIcon, MessageSquareIcon } from "lucide-react"
import { useRouter, useSearchParams } from "next/navigation"
import { useTranslations } from "next-intl"
import { useEffect, useState } from "react"
import { authClient } from "@/lib/auth/auth-client"
import { orpc } from "@/lib/orpc/query"
import type { SessionTask } from "../lib/task-actions"
import {
  compareTasks,
  isOpenConversationTask,
  takeInboxOrigin,
} from "../lib/task-navigation"
import { TaskActions } from "./task-actions"
import { TaskAssigneeLabel } from "./task-assignee-label"
import { TaskDueLabel } from "./task-due-label"
import { TaskPriorityBadge } from "./task-priority-badge"

type Props = { workspaceId: string; conversationId: string }

const isMissing = (err: unknown) =>
  err instanceof Error &&
  "code" in err &&
  (err.code === "NOT_FOUND" || err.code === "notFound")

const useNextTask = (
  { workspaceId, conversationId }: Props,
  enabled: boolean,
) => {
  const input = {
    workspaceId,
    conversationId,
    page: 1,
    perPage: 1,
    status: "open" as const,
  }
  const mine = useQuery(
    orpc.tasksAPI.list.queryOptions({
      input: { ...input, tab: "mine" },
      enabled,
      refetchOnMount: "always",
    }),
  )
  const teams = useQuery(
    orpc.tasksAPI.list.queryOptions({
      input: { ...input, tab: "myTeams" },
      enabled,
      refetchOnMount: "always",
    }),
  )
  if (
    !enabled ||
    mine.isPending ||
    teams.isPending ||
    mine.isError ||
    teams.isError
  ) {
    return
  }
  return [mine.data?.data[0], teams.data?.data[0]]
    .filter((item): item is SessionTask =>
      Boolean(item && isOpenConversationTask(item, conversationId)),
    )
    .sort(compareTasks)[0]
}

export const ConversationTaskBar = ({ workspaceId, conversationId }: Props) => {
  const router = useRouter()
  const t = useTranslations("tasks")
  const search = useSearchParams()
  const { data: session } = authClient.useSession()
  const userId = session?.user.id
  const [fromTasks, setFromTasks] = useState(false)
  const taskId =
    search.get("conversationId") === conversationId ? search.get("task") : null
  const selected = useQuery(
    orpc.tasksAPI.get.queryOptions({
      input: { workspaceId, id: taskId ?? "" },
      enabled: Boolean(taskId),
      refetchOnMount: "always",
      retry: false,
    }),
  )
  const count = useQuery(
    orpc.tasksAPI.count.queryOptions({
      input: { workspaceId, conversationId, status: "open", tab: "all" },
    }),
  )
  const linked =
    taskId &&
    selected.data &&
    isOpenConversationTask(selected.data, conversationId)
  const fallback = useNextTask(
    { workspaceId, conversationId },
    !taskId && Boolean(count.data?.total),
  )
  const task =
    linked && selected.isFetchedAfterMount && !selected.isError
      ? selected.data
      : fallback

  useEffect(() => {
    if (userId) {
      setFromTasks(takeInboxOrigin(workspaceId, userId))
    }
  }, [userId, workspaceId])

  useEffect(() => {
    if (!taskId || selected.isFetching || !selected.isFetchedAfterMount) {
      return
    }
    if (linked && !selected.isError) {
      return
    }
    if (selected.isError && !isMissing(selected.error)) {
      return
    }
    const url = new URL(window.location.href)
    if (
      url.searchParams.get("conversationId") !== conversationId ||
      url.searchParams.get("task") !== taskId
    ) {
      return
    }
    url.searchParams.delete("task")
    const origin = window.history.state?.taskOrigin
    window.history.replaceState(
      origin ? { taskOrigin: origin } : null,
      "",
      `${url.pathname}${url.search}${url.hash}`,
    )
  }, [
    taskId,
    conversationId,
    linked,
    selected.isError,
    selected.error,
    selected.isFetchedAfterMount,
    selected.isFetching,
  ])

  if (!(task || fromTasks)) {
    return null
  }
  const handleBack = () => {
    if (fromTasks) {
      router.back()
      return
    }
    router.push(`/space/${workspaceId}/tasks`)
  }
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b bg-muted/30 px-3 py-2 text-xs">
      {task && (
        <>
          <div className="min-w-0 flex-1 basis-44">
            <p className="truncate font-medium text-sm" title={task.title}>
              {task.title}
            </p>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
              <TaskDueLabel dueAt={task.dueAt} status={task.status} />
              <TaskAssigneeLabel
                assigneeTeamId={task.assigneeTeamId}
                assigneeUserId={task.assigneeUserId}
              />
              <TaskPriorityBadge priority={task.priority} />
              <span
                className="inline-flex items-center gap-1"
                title={t("views.comments")}
              >
                <MessageSquareIcon aria-hidden="true" className="size-3.5" />
                <span className="sr-only">{t("views.comments")}</span>
                {task.commentCount}
              </span>
            </div>
          </div>
          <TaskActions
            compact
            key={task.id}
            showStatus={false}
            task={task}
            workspaceId={workspaceId}
          />
        </>
      )}
      <Button onClick={handleBack} size="sm" type="button" variant="ghost">
        <ArrowLeftIcon aria-hidden="true" className="rtl:rotate-180" />
        {t("views.back")}
      </Button>
    </div>
  )
}
