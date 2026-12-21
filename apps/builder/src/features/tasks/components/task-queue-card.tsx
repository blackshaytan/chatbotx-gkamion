"use client"

import type { TaskBucket } from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { CalendarClockIcon, MessageSquareIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import type { SessionTask } from "../lib/task-actions"
import { visibleConversation } from "../lib/task-navigation"
import { TaskActions } from "./task-actions"
import { TaskAssigneeLabel } from "./task-assignee-label"
import { TaskDueLabel } from "./task-due-label"
import { TaskPriorityBadge } from "./task-priority-badge"
import { TaskUnreadBadge } from "./task-unread-badge"

type Props = {
  workspaceId: string
  task: SessionTask
  bucket: TaskBucket
  timezone: string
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
  const client = task.targets.find(
    (target) => target.type === "contact" && !target.hidden,
  )?.label
  return (
    <article
      className={cn(
        "relative space-y-3 rounded-lg border bg-card p-3 text-card-foreground text-sm shadow-xs transition-colors focus-within:border-primary hover:border-primary/50",
        !chat && "border-dashed",
      )}
      id={`staff-task-${task.id}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
        <TaskDueLabel
          bucket={bucket}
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
        {client && <p className="truncate text-muted-foreground">{client}</p>}
        <p className="flex items-center gap-1.5 text-muted-foreground text-xs">
          {chat ? (
            <>
              <MessageSquareIcon aria-hidden="true" className="size-3.5" />
              {task.channel ?? t("fields.conversation")}
            </>
          ) : (
            t("views.noChat")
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
        </p>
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
          showStatus={false}
          task={task}
          workspaceId={workspaceId}
        />
      </div>
    </article>
  )
}
