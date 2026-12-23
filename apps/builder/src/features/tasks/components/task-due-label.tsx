"use client"

import {
  OPEN_TASK_STATUSES,
  type TaskBucket,
  type TaskStatus,
} from "@chatbotx.io/database/partials"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { isPast, isToday, isTomorrow } from "date-fns"
import { ClockAlertIcon } from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"

type TaskDueLabelProps = {
  dueAt: Date | null
  status: TaskStatus
  bucket?: TaskBucket
  timezone?: string
}

export const bucketColor = {
  overdue: "text-destructive",
  today: "text-emerald-700 dark:text-emerald-400",
  tomorrow: "text-blue-700 dark:text-blue-400",
  none: "text-muted-foreground",
} as const

export const bucketLabel = {
  overdue: "due.overdue",
  today: "due.today",
  tomorrow: "due.tomorrow",
  none: "due.none",
} as const

const localBucket = (dueAt: Date, status: TaskStatus) => {
  if (!OPEN_TASK_STATUSES.some((value) => value === status)) {
    return
  }
  if (isPast(dueAt)) {
    return "overdue"
  }
  if (isToday(dueAt)) {
    return "today"
  }
  if (isTomorrow(dueAt)) {
    return "tomorrow"
  }
}

export const TaskDueLabel = ({
  dueAt,
  status,
  bucket,
  timezone,
}: TaskDueLabelProps) => {
  const t = useTranslations("tasks")
  const formatter = useFormatter()

  if (!dueAt) {
    return <span className="text-muted-foreground">{t("due.none")}</span>
  }

  const group = bucket ?? localBucket(dueAt, status)

  return (
    <time
      className={cn(
        "font-medium",
        group && bucketColor[group],
        group === "overdue" &&
          "inline-flex max-w-full items-center gap-1 rounded-md bg-red-50 px-1.5 py-1 align-middle font-semibold text-red-800 dark:bg-red-950/60 dark:text-red-200",
      )}
      dateTime={dueAt.toISOString()}
    >
      {group === "overdue" && (
        <ClockAlertIcon aria-hidden="true" className="size-3.5 shrink-0" />
      )}
      {group && `${t(bucketLabel[group])} · `}
      {formatter.dateTime(dueAt, {
        dateStyle:
          group === "today" || group === "tomorrow" ? undefined : "medium",
        timeStyle: "short",
        timeZone: timezone,
      })}
    </time>
  )
}
