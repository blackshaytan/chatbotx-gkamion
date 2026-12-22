"use client"

import {
  TASK_LIMITS,
  type TaskBucket,
  type TaskPriority,
  taskDueFilters,
  taskPriorities,
} from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@chatbotx.io/ui/components/ui/select"
import { Tabs, TabsList, TabsTrigger } from "@chatbotx.io/ui/components/ui/tabs"
import { useQuery } from "@tanstack/react-query"
import { XIcon } from "lucide-react"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { type ReactNode, useEffect, useState } from "react"
import { toast } from "sonner"
import { useDebounce } from "use-debounce"
import { useContactAssigneeOptions } from "@/features/users/provider/user-hook"
import { authClient } from "@/lib/auth/auth-client"
import { orpc } from "@/lib/orpc/query"
import { useTaskControlAccess } from "../hooks/use-task-control"
import {
  taskStatusFilters,
  useTaskSearchParams,
} from "../hooks/use-task-search-params"
import { nextRefreshDelay, requestClockTimes } from "../lib/request-actions"
import type { SessionTask } from "../lib/task-actions"
import { taskAssigneeValue } from "../lib/task-assignee"
import {
  bucketList,
  inboxHref,
  type QueuePages,
  saveTaskPosition,
  type TaskPosition,
} from "../lib/task-navigation"
import { type TaskTab, taskTabs } from "../schema/public"
import { CreateTaskDialog } from "./create-task-dialog"
import { TaskControlPage } from "./task-control-page"
import { TaskQueue } from "./task-queue"
import { TaskSheet } from "./task-sheet"
import { TasksTable } from "./tasks-table"

type TasksPageProps = {
  workspaceId: string
}

const CLEAR_VALUE = "__clear__"

const tabLabelKeyByTab = {
  mine: "tabs.mine",
  createdByMe: "tabs.createdByMe",
  watching: "tabs.watching",
  myTeams: "tabs.myTeams",
  all: "tabs.all",
} as const satisfies Record<TaskTab, string>

const statusLabelKeyByStatus = {
  open: "status.open",
  todo: "status.todo",
  in_progress: "status.in_progress",
  done: "status.done",
  canceled: "status.canceled",
} as const satisfies Record<(typeof taskStatusFilters)[number], string>

const priorityLabelKeyByPriority = {
  low: "priority.low",
  normal: "priority.normal",
  high: "priority.high",
  urgent: "priority.urgent",
} as const satisfies Record<TaskPriority, string>

const requestStateLabelKey = {
  review: "request.review",
  decision: "request.decision",
  clarification: "request.clarification",
  none: "request.none",
} as const

const dueLabelKeyByDue = {
  overdue: "due.overdue",
  today: "due.today",
  tomorrow: "due.tomorrow",
  week: "due.week",
  none: "due.none",
} as const satisfies Record<(typeof taskDueFilters.options)[number], string>

const isTaskTab = (value: string): value is TaskTab =>
  taskTabs.options.some((tab) => tab === value)

const isTaskStatusFilter = (
  value: string,
): value is (typeof taskStatusFilters)[number] =>
  taskStatusFilters.some((status) => status === value)

const isTaskPriority = (value: string): value is TaskPriority =>
  taskPriorities.options.some((priority) => priority === value)

const isTaskDueFilter = (
  value: string,
): value is (typeof taskDueFilters.options)[number] =>
  taskDueFilters.options.some((due) => due === value)

export const TasksPage = ({ workspaceId }: TasksPageProps) => {
  const t = useTranslations("tasks")
  const commonT = useTranslations()
  const router = useRouter()
  const { data: session } = authClient.useSession()
  const userId = session?.user.id
  const [
    {
      view,
      tab,
      status,
      priority,
      due,
      bucket,
      q,
      assigneeUserId,
      assigneeTeamId,
      contactId,
      conversationId,
      requestState,
      page,
      perPage,
    },
    setSearchParams,
  ] = useTaskSearchParams()
  const list = view === "list"
  const control = view === "control"
  const access = useTaskControlAccess(workspaceId)
  const [search] = useDebounce(q?.trim() || undefined, 250)
  const [position, setPosition] = useState<TaskPosition>()
  const assignees = useContactAssigneeOptions({
    autoGroup: false,
    enabled: list,
  })
  const filter = {
    workspaceId,
    tab,
    contactId: contactId ?? undefined,
    conversationId: conversationId ?? undefined,
  }
  const filterKey = JSON.stringify(filter)

  useEffect(() => {
    const saved: TaskPosition | undefined = window.history.state?.taskPosition
    if (
      !saved ||
      saved.workspaceId !== workspaceId ||
      saved.userId !== userId
    ) {
      return
    }
    setPosition(saved)
    window.history.replaceState(
      { ...window.history.state, taskPosition: undefined },
      "",
      window.location.href,
    )
    const restore = () => {
      const element = ["staff-task", "staff-task-row", "staff-task-control"]
        .map((prefix) => document.getElementById(`${prefix}-${saved.taskId}`))
        .find((node) => node?.getClientRects().length)
      if (!element) {
        return false
      }
      element.scrollIntoView({ block: "center" })
      return true
    }
    if (restore()) {
      return
    }
    const observer = new MutationObserver(() => {
      if (restore()) {
        observer.disconnect()
      }
    })
    observer.observe(document.body, { childList: true, subtree: true })
    const timeout = setTimeout(() => observer.disconnect(), 8000)
    return () => {
      observer.disconnect()
      clearTimeout(timeout)
    }
  }, [workspaceId, userId])

  const statusItems = [
    { label: t("filters.any"), value: CLEAR_VALUE },
    ...taskStatusFilters.map((statusFilter) => ({
      label: t(statusLabelKeyByStatus[statusFilter]),
      value: statusFilter,
    })),
  ]
  const priorityItems = [
    { label: t("filters.any"), value: CLEAR_VALUE },
    ...taskPriorities.options.map((taskPriority) => ({
      label: t(priorityLabelKeyByPriority[taskPriority]),
      value: taskPriority,
    })),
  ]
  const dueItems = [
    { label: t("filters.any"), value: CLEAR_VALUE },
    ...taskDueFilters.options.map((dueFilter) => ({
      label: t(dueLabelKeyByDue[dueFilter]),
      value: dueFilter,
    })),
  ]
  const { data, isPending, isError, refetch, dataUpdatedAt } = useQuery(
    orpc.tasksAPI.list.queryOptions({
      enabled: list,
      refetchOnWindowFocus: "always",
      input: {
        ...filter,
        status:
          bucket && (status === "done" || status === "canceled")
            ? "open"
            : status,
        bucket: bucket ?? undefined,
        q: search,
        assigneeUserId: assigneeUserId ?? undefined,
        assigneeTeamId: assigneeTeamId ?? undefined,
        priority: priority ?? undefined,
        due: bucket ? undefined : (due ?? undefined),
        requestState: requestState ?? undefined,
        page,
        perPage,
      },
    }),
  )
  useEffect(() => {
    if (!(list && data)) {
      return
    }
    const delay = nextRefreshDelay(
      new Date(dataUpdatedAt),
      dataUpdatedAt,
      requestClockTimes(data.data),
    )
    if (delay === null) {
      return
    }
    const timer = setTimeout(() => {
      refetch().catch(() => undefined)
    }, delay)
    return () => clearTimeout(timer)
  }, [data, dataUpdatedAt, list, refetch])

  const handleTabChange = async (value: unknown) => {
    if (!(typeof value === "string" && isTaskTab(value))) {
      return
    }

    setPosition(undefined)
    await setSearchParams({
      tab: value,
      page: 1,
      assigneeUserId: null,
      assigneeTeamId: null,
    })
  }

  const handleStatusChange = async (value: unknown) => {
    if (value === CLEAR_VALUE) {
      await setSearchParams({ status: null, page: 1 })
      return
    }

    if (!(typeof value === "string" && isTaskStatusFilter(value))) {
      return
    }

    await setSearchParams({
      status: value,
      page: 1,
      bucket: value === "done" || value === "canceled" ? null : bucket,
    })
  }

  const handlePriorityChange = async (value: unknown) => {
    if (value === CLEAR_VALUE) {
      await setSearchParams({ page: 1, priority: null })
      return
    }

    if (!(typeof value === "string" && isTaskPriority(value))) {
      return
    }

    await setSearchParams({ priority: value, page: 1 })
  }

  const handleDueChange = async (value: unknown) => {
    if (value === CLEAR_VALUE) {
      await setSearchParams({ due: null, bucket: null, page: 1 })
      return
    }

    if (!(typeof value === "string" && isTaskDueFilter(value))) {
      return
    }

    await setSearchParams({ due: value, bucket: null, page: 1 })
  }

  const handleClearTarget = async () => {
    setPosition(undefined)
    await setSearchParams({
      contactId: null,
      conversationId: null,
      page: 1,
    })
  }

  const handleDetails = async (taskId: string) => {
    await setSearchParams({ task: taskId })
  }

  const handleOpen = (
    task: SessionTask,
    pages?: QueuePages,
    active?: TaskBucket,
  ) => {
    const href = inboxHref(workspaceId, task.id, task.targets)
    if (!href) {
      return handleDetails(task.id)
    }
    if (userId) {
      saveTaskPosition(href, {
        userId,
        workspaceId,
        taskId: task.id,
        pages,
        active,
      })
    }
    router.push(href)
  }
  const handleAssignee = async (value: unknown) => {
    if (typeof value !== "string") {
      return
    }
    await setSearchParams({
      tab: tab === "mine" && value !== CLEAR_VALUE ? "all" : tab,
      assigneeUserId: value.startsWith("u_") ? value.slice(2) : null,
      assigneeTeamId: value.startsWith("t_") ? value.slice(2) : null,
      page: 1,
    })
  }
  const handleView = async (value: unknown) => {
    if (value !== "queue" && value !== "list" && value !== "control") {
      return
    }
    if (value === "control" && !access.canManage) {
      return
    }
    setPosition(undefined)
    await setSearchParams({ view: value, page: 1 })
  }

  useEffect(() => {
    if (!control) {
      return
    }
    if (access.summary.isPending) {
      return
    }
    if (access.canManage || !access.lostAccess) {
      return
    }
    toast.error(t("control.lostAccess"))
    setSearchParams({
      view: "queue",
      tab: "mine",
      page: 1,
      metric: null,
      repeatedMoves: null,
      returned: null,
      unclaimed: null,
      responseOverdue: null,
      withoutDue: null,
      assigneeUserId: null,
      assigneeTeamId: null,
    }).catch(() => undefined)
  }, [
    access.canManage,
    access.lostAccess,
    access.summary.isPending,
    control,
    setSearchParams,
    t,
  ])
  const targetFilter = (conversationId || contactId) && (
    <Button onClick={handleClearTarget} size="sm" variant="outline">
      {conversationId ? t("fields.conversation") : t("fields.contact")}
      <XIcon aria-hidden="true" />
    </Button>
  )

  let body: ReactNode
  if (control && access.canManage) {
    body = (
      <TaskControlPage isOwner={access.isOwner} workspaceId={workspaceId} />
    )
  } else if (control && access.summary.isError && !access.lostAccess) {
    body = (
      <div className="space-y-2" role="alert">
        <p>{commonT("messages.unknownError")}</p>
        <Button onClick={() => access.summary.refetch()}>
          {commonT("actions.retry")}
        </Button>
      </div>
    )
  } else if (control) {
    body = (
      <p className="text-muted-foreground text-sm">
        {commonT("actions.loading")}
      </p>
    )
  } else if (list) {
    body = null
  } else {
    body = (
      <TaskQueue
        filter={filter}
        key={filterKey}
        onAll={(group) => setSearchParams(bucketList(tab, group))}
        onDetails={handleDetails}
        onOpen={handleOpen}
        position={position}
      />
    )
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="font-bold text-xl">{t("title")}</h1>
        <Tabs onValueChange={handleView} value={view}>
          <TabsList className="px-4 [&>div]:gap-4 [&_button]:py-2">
            <TabsTrigger value="queue">{t("views.queue")}</TabsTrigger>
            <TabsTrigger value="list">{t("views.list")}</TabsTrigger>
            {access.canManage ? (
              <TabsTrigger value="control">{t("views.control")}</TabsTrigger>
            ) : null}
          </TabsList>
        </Tabs>
        <CreateTaskDialog workspaceId={workspaceId} />
      </div>

      {control ? null : (
        <Tabs onValueChange={handleTabChange} value={tab}>
          <TabsList className="max-w-full px-4 [&>div]:flex-wrap [&>div]:gap-x-4 [&>div]:gap-y-0 [&_button]:py-2">
            {taskTabs.options.map((taskTab) => (
              <TabsTrigger key={taskTab} value={taskTab}>
                {t(tabLabelKeyByTab[taskTab])}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      )}

      {control ? null : targetFilter}
      {body}
      {list && !control ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              aria-label={commonT("actions.search")}
              className="w-full sm:max-w-56"
              maxLength={TASK_LIMITS.maxTitleLength}
              onChange={(event) =>
                setSearchParams({ q: event.target.value || null, page: 1 })
              }
              placeholder={commonT("actions.search")}
              type="search"
              value={q ?? ""}
            />
            <Select
              items={[
                { label: t("fields.assignee"), value: CLEAR_VALUE },
                ...assignees,
              ]}
              onValueChange={handleAssignee}
              value={
                taskAssigneeValue({ assigneeTeamId, assigneeUserId }) ||
                CLEAR_VALUE
              }
            >
              <SelectTrigger aria-label={t("fields.assignee")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={CLEAR_VALUE}>
                  {t("fields.assignee")}
                </SelectItem>
                {assignees.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select
              items={statusItems}
              onValueChange={handleStatusChange}
              value={status ?? CLEAR_VALUE}
            >
              <SelectTrigger aria-label={commonT("fields.status.label")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {statusItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select
              items={priorityItems}
              onValueChange={handlePriorityChange}
              value={priority ?? CLEAR_VALUE}
            >
              <SelectTrigger aria-label={t("fields.priority")}>
                <SelectValue>
                  {priority
                    ? t(priorityLabelKeyByPriority[priority])
                    : t("fields.priority")}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {priorityItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select
              items={dueItems}
              onValueChange={handleDueChange}
              value={due ?? CLEAR_VALUE}
            >
              <SelectTrigger aria-label={t("fields.dueAt")}>
                <SelectValue>
                  {due ? t(dueLabelKeyByDue[due]) : t("fields.dueAt")}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {dueItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select
              items={[
                { label: t("filters.any"), value: CLEAR_VALUE },
                { label: t("request.review"), value: "review" },
                { label: t("request.decision"), value: "decision" },
                {
                  label: t("request.clarification"),
                  value: "clarification",
                },
                { label: t("request.none"), value: "none" },
              ]}
              onValueChange={async (value) => {
                if (value === CLEAR_VALUE) {
                  await setSearchParams({ requestState: null, page: 1 })
                  return
                }
                if (
                  value === "review" ||
                  value === "decision" ||
                  value === "clarification" ||
                  value === "none"
                ) {
                  await setSearchParams({ requestState: value, page: 1 })
                }
              }}
              value={requestState ?? CLEAR_VALUE}
            >
              <SelectTrigger aria-label={t("request.state")}>
                <SelectValue>
                  {requestState
                    ? t(requestStateLabelKey[requestState])
                    : t("request.state")}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={CLEAR_VALUE}>{t("filters.any")}</SelectItem>
                <SelectItem value="review">{t("request.review")}</SelectItem>
                <SelectItem value="decision">
                  {t("request.decision")}
                </SelectItem>
                <SelectItem value="clarification">
                  {t("request.clarification")}
                </SelectItem>
                <SelectItem value="none">{t("request.none")}</SelectItem>
              </SelectContent>
            </Select>

            {bucket && (
              <Button
                onClick={() => setSearchParams({ bucket: null, page: 1 })}
                size="sm"
                variant="secondary"
              >
                {t("views.queue")} · {t(dueLabelKeyByDue[bucket])}
                <XIcon aria-hidden="true" />
              </Button>
            )}
          </div>

          {isError ? (
            <div className="space-y-2" role="alert">
              <p>{commonT("messages.unknownError")}</p>
              <Button onClick={() => refetch()}>
                {commonT("actions.retry")}
              </Button>
            </div>
          ) : (
            <TasksTable
              isPending={isPending}
              onDetails={handleDetails}
              onTaskSelect={handleOpen}
              pageCount={data?.pageCount ?? 0}
              tasks={data?.data ?? []}
              workspaceId={workspaceId}
            />
          )}
        </>
      ) : null}
      <TaskSheet workspaceId={workspaceId} />
    </div>
  )
}
