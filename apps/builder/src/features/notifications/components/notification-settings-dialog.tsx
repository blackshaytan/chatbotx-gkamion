"use client"

import type {
  ChatNotificationType,
  TaskNotificationType,
} from "@chatbotx.io/database/partials"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import type { NotificationPreferences } from "../schema/resource"

const preferenceTypes = [
  "taskAssigned",
  "taskMentioned",
  "taskCommented",
  "taskStatusChanged",
  "taskDueChanged",
  "taskReminder",
  "taskOverdue",
  "taskRequestAssigned",
  "taskRequestTaken",
  "taskRequestOverdue",
  "taskRequestAnswered",
  "taskRequestClarification",
  "taskRequestSupplement",
  "taskIntervention",
  "chatMessage",
] as const satisfies readonly (TaskNotificationType | ChatNotificationType)[]

type NotificationPreferenceType = (typeof preferenceTypes)[number]

const preferenceLabelKeyByType = {
  taskAssigned: "taskAssigned.label",
  taskMentioned: "taskMentioned.label",
  taskCommented: "taskCommented.label",
  taskStatusChanged: "taskStatusChanged.label",
  taskDueChanged: "taskDueChanged.label",
  taskReminder: "taskReminder.label",
  taskOverdue: "taskOverdue.label",
  taskRequestAssigned: "taskRequestAssigned.label",
  taskRequestTaken: "taskRequestTaken.label",
  taskRequestOverdue: "taskRequestOverdue.label",
  taskRequestAnswered: "taskRequestAnswered.label",
  taskRequestClarification: "taskRequestClarification.label",
  taskRequestSupplement: "taskRequestSupplement.label",
  taskIntervention: "taskIntervention.label",
  chatMessage: "chatMessage.label",
} as const satisfies Record<NotificationPreferenceType, string>

const preferenceDescriptionKeyByType = {
  taskAssigned: "taskAssigned.description",
  taskMentioned: "taskMentioned.description",
  taskCommented: "taskCommented.description",
  taskStatusChanged: "taskStatusChanged.description",
  taskDueChanged: "taskDueChanged.description",
  taskReminder: "taskReminder.description",
  taskOverdue: "taskOverdue.description",
  taskRequestAssigned: "taskRequestAssigned.description",
  taskRequestTaken: "taskRequestTaken.description",
  taskRequestOverdue: "taskRequestOverdue.description",
  taskRequestAnswered: "taskRequestAnswered.description",
  taskRequestClarification: "taskRequestClarification.description",
  taskRequestSupplement: "taskRequestSupplement.description",
  taskIntervention: "taskIntervention.description",
  chatMessage: "chatMessage.description",
} as const satisfies Record<NotificationPreferenceType, string>

type NotificationSettingsDialogProps = {
  onOpenChange: (open: boolean) => void
  open: boolean
  workspaceId: string
}

export const NotificationSettingsDialog = ({
  onOpenChange,
  open,
  workspaceId,
}: NotificationSettingsDialogProps) => {
  const t = useTranslations("notifications.settings")
  const commonT = useTranslations()
  const queryClient = useQueryClient()
  const preferencesQuery = orpc.notificationsAPI.getPreferences.queryOptions({
    input: { workspaceId },
    enabled: open,
  })
  const { data: preferences } = useQuery(preferencesQuery)
  const updateMutation = useMutation(
    orpc.notificationsAPI.updatePreferences.mutationOptions({
      onError: (_error, _variables, context) => {
        const previous = (
          context as { previous?: NotificationPreferences } | undefined
        )?.previous
        if (previous) {
          queryClient.setQueryData(preferencesQuery.queryKey, previous)
        }
        toast.error(t("saveFailed"))
      },
      onMutate: async (variables) => {
        await queryClient.cancelQueries({ queryKey: preferencesQuery.queryKey })
        const previous = queryClient.getQueryData<NotificationPreferences>(
          preferencesQuery.queryKey,
        )
        queryClient.setQueryData<NotificationPreferences>(
          preferencesQuery.queryKey,
          (current) =>
            ({
              ...(current ?? previous),
              ...variables.patch,
            }) as NotificationPreferences,
        )
        return { previous }
      },
      onSettled: async () => {
        await queryClient.invalidateQueries({
          queryKey: orpc.notificationsAPI.key(),
        })
      },
    }),
  )

  const handleToggle = (type: NotificationPreferenceType, checked: boolean) => {
    updateMutation.mutate({
      workspaceId,
      patch: { [type]: checked },
    })
  }

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        <div className="divide-y">
          {preferenceTypes.map((type) => (
            <div className="flex items-center gap-4 py-3" key={type}>
              <div className="min-w-0 flex-1">
                <p className="font-medium">
                  {t(preferenceLabelKeyByType[type])}
                </p>
                <p className="text-muted-foreground text-sm">
                  {t(preferenceDescriptionKeyByType[type])}
                </p>
              </div>
              <Switch
                aria-label={t(preferenceLabelKeyByType[type])}
                checked={preferences?.[type] ?? true}
                disabled={!preferences}
                onCheckedChange={(checked) => handleToggle(type, checked)}
              />
            </div>
          ))}
        </div>
        <p className="rounded-md bg-muted p-3 text-muted-foreground text-sm">
          {t("channelNotice")}
        </p>
        {preferences ? null : (
          <span className="sr-only">{commonT("actions.loading")}</span>
        )}
      </DialogContent>
    </Dialog>
  )
}
