// Browser-only adapters. No session, workspace or API traffic leaves the page.
const user = { id: "1", name: "Анна Соколова" }
const members = [{ userId: user.id, user }]
const options = [{ value: "u_1", label: user.name }]
const memberGroups = [{ heading: "Менеджеры", options }]
export const authClient = { useSession: () => ({ data: { user } }) }
export const useTenantSettings = () => ({
  storageUrl: "https://tasks.test/storage",
})
export const client = {
  contactsAPIs: {
    getGkamionCabinetLinkAuthenticatedAPI: () => {
      throw new Error("Unexpected fixture cabinet request")
    },
  },
}
export const useWorkspaceId = () => "1"
export const useWorkspaceMembers = () => ({ data: members })
export const useInboxTeams = () => ({ data: [] })
export const useContactAssigneeOptions = () => options
export const useContactAssigneeMultiSelectOptions = () => memberGroups
export const useSearchParams = () => new URLSearchParams(location.search)
export const usePathname = () => location.pathname
export const useRouter = () => ({
  push: (href) => {
    history.pushState(null, "", href)
    window.dispatchEvent(new PopStateEvent("popstate"))
  },
  back: () => history.back(),
})

const rows = [
  [
    "Подтвердить отгрузку тормозных дисков",
    "09:30",
    "urgent",
    "ООО «ТрансЛайн»",
  ],
  ["Уточнить остатки на складе", "10:40", "high"],
  ["Перезвонить по заявке на сцепление", "11:10", "normal", "Олег Смирнов"],
  ["Отправить предложение по VIN", "13:15", "high", "Иван Петров"],
  ["Согласовать доставку в Казань", "15:00", "normal", "ТК «Восток»"],
  ["Проверить оплату счёта № 1284", "17:30", "normal"],
  ["Уточнить срок поставки фильтров", "09:45", "normal", "Алексей Орлов"],
  ["Подготовить документы на возврат", "11:00", "low"],
  ["Обновить прайс поставщика", null, "low"],
  ["Подобрать аналоги для автопарка", null, "normal", "ООО «Магистраль»"],
  ["Архивная сверка поставок", null, "normal"],
  ["Назначить встречу на следующей неделе", "10:00", "normal"],
]
const tasks = rows.map(([title, time, priority, clientName], index) => {
  const id = String(index + 1)
  const scheduledDay = index >= 6 ? 22 : 21
  const day = index === 11 ? 28 : scheduledDay
  const channel = index % 2 ? "telegram" : "whatsapp"
  return {
    id,
    title,
    priority,
    workspaceId: "1",
    status: "todo",
    canModify: true,
    canTake: false,
    createdByUserId: "1",
    assigneeUserId: "1",
    assigneeTeamId: null,
    createdAt: new Date("2026-12-20T12:00:00+03:00"),
    dueAt: time ? new Date(`2026-12-${day}T${time}:00+03:00`) : null,
    description:
      index === 1
        ? "Сверить остатки с поставщиком и передать данные в отдел продаж."
        : null,
    remindAt: null,
    watcherUserIds: [],
    commentCount: 0,
    unreadCount: index === 0 ? 2 : 0,
    rescheduleCount: index === 3 ? 1 : 0,
    requiresReview: false,
    needsNewDue: false,
    request: null,
    reviewerUserId: null,
    respondBy: null,
    risk: false,
    needsClarification: false,
    executorOverdue: false,
    channel: clientName ? channel : null,
    callback: null,
    callbackContactsAmbiguous: false,
    targets: clientName
      ? [
          { type: "contact", id, label: clientName, hidden: false },
          { type: "conversation", id, label: clientName, hidden: false },
        ]
      : [],
  }
})
tasks[10].targets = [{ type: "conversation", id: null, hidden: true }]
const callback = {
  phoneNumber: "+70000000001",
  phoneRaw: "+70000000001",
  reason: "max_attempts",
  requestType: "after_hours",
  requestedAt: new Date("2026-12-21T09:00:00+03:00"),
  attempts: 3,
}
// Task 2: several contacts share the phone. Task 3: one linked contact.
tasks[1].callback = callback
tasks[1].callbackContactsAmbiguous = true
tasks[2].callback = callback
const queue = ({ asOf = new Date() }) => {
  const now = new Date(asOf)
  const midnight = new Date(now)
  midnight.setHours(24, 0, 0, 0)
  const next = new Date(midnight)
  next.setDate(next.getDate() + 1)
  const groups = {
    overdue: (d) => d && d < now,
    today: (d) => d >= now && d < midnight,
    tomorrow: (d) => d >= midnight && d < next,
    none: (d) => !d,
  }
  return {
    asOf: now,
    timezone: "Europe/Moscow",
    tomorrowStart: midnight,
    nextDayStart: next,
    groups: Object.entries(groups).map(([bucket, matches]) => {
      const data = tasks.filter((t) => t.status !== "done" && matches(t.dueAt))
      return { bucket, data, total: data.length, page: 1, pageCount: 1 }
    }),
    waiting: { data: [], total: 0, page: 1, pageCount: 0 },
  }
}
const query = (name, read) => ({
  queryOptions: ({ input, ...config }) => ({
    ...config,
    queryKey: ["tasks", name, input],
    queryFn: () => read(input),
  }),
})
const mutation = {
  mutationOptions: (config) => ({
    ...config,
    mutationFn: () => {
      throw new Error("Unexpected fixture write")
    },
  }),
}
let retry = false
export const orpc = {
  notificationsAPI: { key: () => ["notifications"] },
  tasksAPI: {
    key: () => ["tasks"],
    queue: query("queue", queue),
    get: query("get", ({ id }) => tasks.find((t) => t.id === id)),
    list: query("list", (input) => ({
      data: input.bucket
        ? queue(input).groups.find((g) => g.bucket === input.bucket).data
        : tasks,
      pageCount: 1,
    })),
    count: query("count", () => ({ total: 1 })),
    comments: {
      list: query("comments", () => ({ data: [], pageCount: 0 })),
      create: mutation,
    },
    attachments: { upload: mutation },
    take: mutation,
    update: mutation,
    create: mutation,
    markRead: mutation,
    addWatcher: mutation,
    removeWatcher: mutation,
    delete: mutation,
    correctResult: mutation,
    reviewers: query("reviewers", () => ({
      data: [{ userId: "2", name: "Игорь Руководителев" }],
    })),
    controlSummary: query("controlSummary", () => ({
      asOf: new Date("2026-12-21T12:00:00+03:00"),
      timezone: "Europe/Moscow",
      review: 1,
      decision: 1,
      executorOverdue: 2,
      controlled: 3,
      responseOverdue: 1,
    })),
    controlPerformance: query("controlPerformance", () => ({
      asOf: new Date("2026-12-21T12:00:00+03:00"),
      timezone: "Europe/Moscow",
      data: [
        {
          assigneeUserId: "1",
          assigneeTeamId: null,
          open: 4,
          inProgress: 1,
          executorOverdue: 2,
          withoutDue: 1,
          waiting: 1,
          doneToday: 0,
          lastActionAt: new Date("2026-12-21T11:00:00+03:00"),
          lastActionTaskId: "2",
        },
      ],
    })),
    controlItems: query("controlItems", () => ({
      asOf: new Date("2026-12-21T12:00:00+03:00"),
      timezone: "Europe/Moscow",
      data: [tasks[1]],
      total: 1,
      page: 1,
      pageCount: 1,
    })),
    controlActivity: query("controlActivity", () => ({
      asOf: new Date("2026-12-21T12:00:00+03:00"),
      timezone: "Europe/Moscow",
      data: [
        {
          id: "act-1",
          taskId: "2",
          createdAt: new Date("2026-12-21T11:00:00+03:00"),
          authorUserId: "1",
          authorLabel: null,
          text: "Нужно пояснение по сроку",
          systemEvent: {
            type: "control",
            from: "todo",
            to: "in_progress",
            byUserId: "1",
            controlAction: "explain",
          },
          task: { id: "2", title: tasks[1].title },
        },
      ],
      total: 1,
      page: 1,
      pageCount: 1,
    })),
    controlSettings: query("controlSettings", () => ({
      timezone: "Europe/Moscow",
      managerWeek: [
        null,
        [540, 1140],
        [540, 1140],
        [540, 1140],
        [540, 1140],
        [540, 1140],
        [660, 960],
      ],
      supervisorWeek: [
        null,
        [540, 1080],
        [540, 1080],
        [540, 1080],
        [540, 1080],
        [540, 1080],
        null,
      ],
      warningMinutes: 60,
      responseMinutes: 120,
    })),
    listTokenBindings: query("listTokenBindings", () => ({ data: [] })),
    updateControlSettings: mutation,
    setControlGrant: mutation,
    bindToken: mutation,
    unbindToken: mutation,
    intervene: mutation,
    submitRequest: mutation,
    claimRequest: mutation,
    replyRequest: mutation,
    supplementRequest: mutation,
    complete: {
      mutationOptions: (config) => ({
        ...config,
        mutationFn: ({ id, result }) => {
          if (!retry) {
            retry = true
            throw new Error(
              "Не удалось сохранить результат. Повторите попытку.",
            )
          }
          if (!result.trim()) {
            throw new Error("Empty result")
          }
          tasks.find((t) => t.id === id).status = "done"
        },
      }),
    },
  },
}
