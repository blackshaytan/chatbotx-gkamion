import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { NuqsAdapter } from "nuqs/adapters/react"
import { useSyncExternalStore } from "react"
import { createRoot } from "react-dom/client"
import { FormOptionalLabelBridge } from "@/components/form-optional-label-bridge"
import { UiLabelsBridge } from "@/components/ui-labels-bridge"
import { ConversationTaskBar } from "@/features/tasks/components/conversation-task-bar"
import { TasksPage } from "@/features/tasks/components/tasks-page"
import messages from "../../messages/ru.json"

const client = new QueryClient({
  defaultOptions: { queries: { retry: false } },
})
const subscribe = (listener) => {
  window.addEventListener("popstate", listener)
  return () => window.removeEventListener("popstate", listener)
}
const Screen = () => {
  const path = useSyncExternalStore(subscribe, () => location.pathname)
  if (path.endsWith("/inbox")) {
    return (
      <ConversationTaskBar
        conversationId={new URLSearchParams(location.search).get(
          "conversationId",
        )}
        workspaceId="1"
      />
    )
  }
  return (
    <main className="p-4 md:p-6">
      <TasksPage workspaceId="1" />
    </main>
  )
}
createRoot(document.getElementById("root")).render(
  <NextIntlClientProvider
    locale="ru"
    messages={messages}
    timeZone="Europe/Moscow"
  >
    <QueryClientProvider client={client}>
      <FormOptionalLabelBridge>
        <UiLabelsBridge>
          <NuqsAdapter>
            <Screen />
          </NuqsAdapter>
        </UiLabelsBridge>
      </FormOptionalLabelBridge>
    </QueryClientProvider>
  </NextIntlClientProvider>,
)
