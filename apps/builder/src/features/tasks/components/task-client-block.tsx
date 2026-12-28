"use client"

import Link from "next/link"
import { useTranslations } from "next-intl"
import { GkamionCabinetButton } from "@/features/contacts/components/gkamion-cabinet-button"
import type { SessionTask } from "../lib/task-actions"
import { taskClient } from "../lib/task-client"
import { visibleConversation } from "../lib/task-navigation"

type TaskClientBlockProps = {
  workspaceId: string
  task: SessionTask
}

export const TaskClientBlock = ({
  workspaceId,
  task,
}: TaskClientBlockProps) => {
  const t = useTranslations("tasks")
  const client = taskClient(task)
  // A hidden contact reveals neither its conversation nor its cabinet.
  const conversationId = client.hidden
    ? undefined
    : visibleConversation(task.targets)

  return (
    <section
      aria-label={t("client.title")}
      className="space-y-2 rounded-lg border bg-card p-3 text-sm"
      data-slot="task-client"
    >
      <h2 className="text-muted-foreground">{t("client.title")}</h2>
      {client.hidden && <p>{t("hidden")}</p>}
      {client.name && (
        <p className="font-medium [overflow-wrap:anywhere]">{client.name}</p>
      )}
      {client.phone && (
        <p>
          <span className="text-muted-foreground">{t("client.phone")}: </span>
          <bdi className="[overflow-wrap:anywhere]" dir="ltr">
            {client.phone}
          </bdi>
        </p>
      )}
      {task.callbackContactsAmbiguous && (
        <p className="text-amber-700 dark:text-amber-400">
          {t("client.ambiguous")}
        </p>
      )}
      {(conversationId || client.contactId) && (
        <div className="flex flex-wrap items-center gap-3">
          {conversationId && (
            <Link
              className="text-primary underline-offset-4 hover:underline"
              href={`/space/${workspaceId}/inbox?conversationId=${conversationId}`}
            >
              {t("actions.openConversation")}
            </Link>
          )}
          {client.contactId && (
            <GkamionCabinetButton
              contactId={client.contactId}
              phoneNumber={client.phone}
              workspaceId={workspaceId}
            />
          )}
        </div>
      )}
    </section>
  )
}
