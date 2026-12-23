"use client"

import { usePathname, useSearchParams } from "next/navigation"
import { changeConversation } from "@/features/tasks/lib/task-navigation"

/**
 * Reads and writes the `conversationId` query param that deep-links the
 * inbox to a conversation.
 *
 * Selecting a conversation and clearing the selection both need to keep this
 * param in sync — otherwise `initActiveConversationFromUrl` re-derives a
 * stale selection from the URL on the next mount of `ConversationList`,
 * which on the mobile single-pane layout happens every time the user goes
 * back to the list.
 *
 * Uses `window.history.replaceState` instead of `router.replace`: Next.js
 * patches `replaceState`/`pushState` so `usePathname`/`useSearchParams` stay
 * in sync with the browser URL, but — unlike `router.replace` — it never
 * triggers an App Router navigation. `router.replace` here re-ran the whole
 * `InboxContent` RSC tree (the server seed: conversations list, messages,
 * contact) on every conversation click for no reason, since `ChatStoreProvider`
 * keeps its store across the re-render and discards the new seed anyway.
 */
export function useConversationIdParam() {
  const pathname = usePathname()
  const searchParams = useSearchParams()

  const update = (conversationId: string | null) => {
    const current = searchParams.toString()
    const queryString = changeConversation(current, conversationId)
    if (current === queryString) {
      return
    }
    // Let Next copy its own internal keys so useSearchParams gets the change.
    const origin = window.history.state?.taskOrigin
    window.history.replaceState(
      origin ? { taskOrigin: origin } : null,
      "",
      queryString ? `${pathname}?${queryString}` : pathname,
    )
  }

  return {
    set: (conversationId: string) => update(conversationId),
    clear: () => update(null),
  }
}
