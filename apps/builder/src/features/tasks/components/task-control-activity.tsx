"use client"

import type { TaskSystemEvent } from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { useFormatter, useTranslations } from "next-intl"
import { useWorkspaceMembers } from "@/features/users/provider/user-hook"

type ActivityTask = {
  id: string
  title: string
}

type ActivityRow = {
  id: string
  taskId: string
  createdAt: Date
  authorUserId: string | null
  authorLabel: string | null
  text: string | null
  systemEvent: TaskSystemEvent | null
  task: ActivityTask | null
}

type Props = {
  workspaceId: string
  rows: ActivityRow[]
  isPending: boolean
  isError: boolean
  onOpen: (taskId: string) => void
  onRetry: () => void
}

const asDate = (value: unknown) => {
  if (value instanceof Date) {
    return value
  }
  if (typeof value === "string" || typeof value === "number") {
    const date = new Date(value)
    return Number.isNaN(date.getTime()) ? null : date
  }
  return null
}

export const parseActivityRow = (row: Record<string, unknown>): ActivityRow => {
  const task =
    row.task && typeof row.task === "object"
      ? (row.task as { id?: unknown; title?: unknown })
      : null
  const event =
    row.systemEvent && typeof row.systemEvent === "object"
      ? (row.systemEvent as TaskSystemEvent)
      : null
  return {
    id: String(row.id ?? ""),
    taskId: String(row.taskId ?? task?.id ?? ""),
    createdAt: asDate(row.createdAt) ?? new Date(0),
    authorUserId:
      typeof row.authorUserId === "string" ? row.authorUserId : null,
    authorLabel: typeof row.authorLabel === "string" ? row.authorLabel : null,
    text: typeof row.text === "string" ? row.text : null,
    systemEvent: event,
    task:
      task && typeof task.id === "string" && typeof task.title === "string"
        ? { id: task.id, title: task.title }
        : null,
  }
}

export const TaskControlActivity = ({
  workspaceId,
  rows,
  isPending,
  isError,
  onOpen,
  onRetry,
}: Props) => {
  const t = useTranslations("tasks")
  const common = useTranslations()
  const formatter = useFormatter()
  const { data: members = [] } = useWorkspaceMembers(workspaceId)

  const authorName = (row: ActivityRow) =>
    members.find((member) => member.userId === row.authorUserId)?.user?.name ??
    row.authorLabel ??
    t("hidden")

  const eventValue = (value: string | null) => value ?? "—"

  if (isError) {
    return (
      <div className="space-y-2" role="alert">
        <p>{common("messages.unknownError")}</p>
        <Button onClick={onRetry} type="button">
          {common("actions.retry")}
        </Button>
      </div>
    )
  }

  return (
    <section className="space-y-3">
      <h2 className="font-semibold">{t("control.activity")}</h2>
      {isPending ? (
        <p className="text-muted-foreground text-sm">
          {common("actions.loading")}
        </p>
      ) : null}
      {!isPending && rows.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t("control.empty")}</p>
      ) : null}
      <ul className="space-y-2">
        {rows.map((row) => {
          const event = row.systemEvent
          return (
            <li className="rounded-md border p-3" key={row.id}>
              <Button
                className="h-auto w-full justify-start whitespace-normal px-0 text-left"
                onClick={() => onOpen(row.taskId)}
                type="button"
                variant="link"
              >
                {row.task?.title ?? t("notFound")}
              </Button>
              {event ? (
                <p className="text-muted-foreground text-sm">
                  {t("control.from")}: {eventValue(event.from)} ·{" "}
                  {t("control.to")}: {eventValue(event.to)}
                </p>
              ) : null}
              {row.text ? (
                <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">
                  {row.text}
                </p>
              ) : null}
              <p className="text-muted-foreground text-xs">
                {authorName(row)} ·{" "}
                {formatter.dateTime(row.createdAt, {
                  dateStyle: "medium",
                  timeStyle: "short",
                })}
              </p>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
