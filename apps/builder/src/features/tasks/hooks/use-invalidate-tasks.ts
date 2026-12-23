"use client"

import { useQueryClient } from "@tanstack/react-query"
import { useCallback } from "react"
import { useInvalidateNotifications } from "@/features/notifications/hooks/use-invalidate-notifications"
import { orpc } from "@/lib/orpc/query"

export const useInvalidateTasks = () => {
  const queryClient = useQueryClient()
  const invalidateNotifications = useInvalidateNotifications()

  return useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: orpc.tasksAPI.key() }),
      invalidateNotifications(),
    ])
  }, [queryClient, invalidateNotifications])
}
