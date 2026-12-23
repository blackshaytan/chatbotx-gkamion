"use client"

import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@chatbotx.io/ui/components/ui/avatar"
import { UsersIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import {
  useInboxTeams,
  useWorkspaceMembers,
} from "@/features/users/provider/user-hook"
import { useWorkspaceId } from "@/hooks/routing"
import { useUserAvatarUrl } from "@/lib/auth/avatar"

const nameSeparator = /\s+/

type TaskAssigneeLabelProps = {
  assigneeUserId: string | null
  assigneeTeamId: string | null
}

export const TaskAssigneeLabel = ({
  assigneeUserId,
  assigneeTeamId,
}: TaskAssigneeLabelProps) => {
  const t = useTranslations("tasks")
  const workspaceId = useWorkspaceId()
  const { data: workspaceMembers = [] } = useWorkspaceMembers(workspaceId)
  const { data: inboxTeams = [] } = useInboxTeams(workspaceId)

  const user = workspaceMembers.find(
    (member) => member.userId === assigneeUserId,
  )?.user
  const avatarUrl = useUserAvatarUrl(user?.image)
  const name = assigneeUserId
    ? user?.name
    : inboxTeams.find((team) => team.id === assigneeTeamId)?.name
  if (!name) {
    return <span className="text-muted-foreground">{t("hidden")}</span>
  }

  return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 align-middle">
      <Avatar aria-hidden="true" className="size-6">
        {avatarUrl && (
          <AvatarImage alt="" className="object-cover" src={avatarUrl} />
        )}
        <AvatarFallback className="bg-primary/10 font-semibold text-[10px] text-primary">
          {assigneeUserId ? (
            name
              .trim()
              .split(nameSeparator, 2)
              .map((part) => part.charAt(0))
              .join("")
              .toUpperCase()
          ) : (
            <UsersIcon className="size-3.5" />
          )}
        </AvatarFallback>
      </Avatar>
      <span className="truncate">{name}</span>
    </span>
  )
}
