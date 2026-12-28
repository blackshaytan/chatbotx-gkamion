"use client"

import { channelTypes, type TaskBucket } from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { CalendarClockIcon, MessageSquareIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { InboxIcon } from "@/features/inboxes/components/inbox-icon"
import type { SessionTask } from "../lib/task-actions"
import { taskClient } from "../lib/task-client"
import { visibleConversation } from "../lib/task-navigation"
import { TaskActions } from "./task-actions"
import { TaskAssigneeLabel } from "./task-assignee-label"
import { TaskDueLabel } from "./task-due-label"
import { TaskPriorityBadge } from "./task-priority-badge"
import { TaskUnreadBadge } from "./task-unread-badge"

type Props = {
  workspaceId: string
  task: SessionTask
  bucket?: TaskBucket
  timezone?: string
  onOpen: (task: SessionTask) => void
  onDetails: (id: string) => void
}

export const TaskQueueCard = ({
  workspaceId,
  task,
  bucket,
  timezone,
  onOpen,
  onDetails,
}: Props) => {
  const t = useTranslations("tasks")
  const chat = visibleConversation(task.targets)
  const channel =
    chat && channelTypes.options.find((value) => value === task.channel)
  const client = taskClient(task)
  return (
    <article
      className={cn(
        "relative min-w-0 rounded-lg border bg-card p-3 text-card-foreground text-sm shadow-xs transition-colors focus-within:border-primary hover:border-primary/50",
        bucket ? "space-y-3" : "space-y-2",
        (task.executorOverdue || bucket === "overdue") &&
          !task.request &&
          "border-s-4 border-s-red-600 dark:border-s-red-400",
        task.risk && "border-s-4 border-s-amber-600 dark:border-s-amber-400",
        !chat && "border-dashed",
      )}
      id={`staff-task-${task.id}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
        <TaskDueLabel
          bucket={task.request ? undefined : bucket}
          dueAt={task.dueAt}
          status={task.status}
          timezone={timezone}
        />
        <TaskUnreadBadge count={task.unreadCount} />
      </div>
      <div className="space-y-1">
        <button
          className="cursor-pointer text-start font-semibold leading-snug [overflow-wrap:anywhere] after:absolute after:inset-0 after:rounded-lg focus-visible:outline-2 focus-visible:outline-ring"
          onClick={() => onOpen(task)}
          type="button"
        >
          {task.title}
        </button>
        <div
          className={cn(
            "flex items-center gap-1.5 text-muted-foreground text-xs",
            client.phone && "flex-wrap",
          )}
        >
          {channel && (
            <InboxIcon
              channel={channel}
              size="small"
              wrapperClassName="shrink-0 gap-1"
            />
          )}
          {chat && !channel && (
            <>
              <MessageSquareIcon aria-hidden="true" className="size-3.5" />
              {t("fields.conversation")}
            </>
          )}
          {!chat && <span className="shrink-0">{t("views.noChat")}</span>}
          {client.name && (
            <span className="truncate border-s ps-1.5 text-foreground">
              {client.name}
            </span>
          )}
          {client.phone && (
            <span
              className="border-s ps-1.5 text-foreground [overflow-wrap:anywhere]"
              dir="ltr"
            >
              {client.phone}
            </span>
          )}
          {task.rescheduleCount > 0 && (
            <span
              className="ms-auto inline-flex items-center gap-1"
              title={t("views.reschedules")}
            >
              <CalendarClockIcon aria-hidden="true" className="size-3.5" />
              <span className="sr-only">{t("views.reschedules")}</span>
              {task.rescheduleCount}
            </span>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="min-w-0 truncate">
          <TaskAssigneeLabel
            assigneeTeamId={task.assigneeTeamId}
            assigneeUserId={task.assigneeUserId}
          />
        </span>
        <TaskPriorityBadge priority={task.priority} />
      </div>
      <div className="relative flex flex-wrap items-center justify-between gap-1 border-t pt-2">
        <Button
          className="px-0"
          onClick={() => onDetails(task.id)}
          size="sm"
          type="button"
          variant="link"
        >
          {t("workflow.details")}
        </Button>
        <TaskActions
          compact
          showStatus={!bucket}
          task={task}
          workspaceId={workspaceId}
        />
      </div>
    </article>
  )
}
