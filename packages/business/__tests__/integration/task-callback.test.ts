// @vitest-environment node

import { and, db, eq, inArray } from "@chatbotx.io/database/client"
import {
  contactModel,
  internalThreadModel,
  taskCallbackModel,
  taskModel,
  taskTargetModel,
  userModel,
  userQuotaModel,
  workspaceMemberModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { createId } from "@chatbotx.io/utils"
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest"
import {
  type CreateCallbackTaskResult,
  callbackTaskService,
} from "../../src/task/callback-service"
import { taskService } from "../../src/task/service"

const ALLOWED_TEST_HOSTNAMES = new Set([
  "localhost",
  "127.0.0.1",
  "postgres",
  "db",
  "test-db",
])

const canRunTaskTransitionDbTests = (): boolean => {
  if (process.env.RUN_TASK_TRANSITION_DB_TESTS !== "1") {
    return false
  }
  const url = process.env.DATABASE_URL
  if (!url) {
    return false
  }
  try {
    const parsed = new URL(url)
    if (parsed.port === "1") {
      return false
    }
    if (!ALLOWED_TEST_HOSTNAMES.has(parsed.hostname.toLowerCase())) {
      return false
    }
    return parsed.pathname === "/chatbotx_task_test" && !parsed.search
  } catch {
    return false
  }
}

const { lockTails } = vi.hoisted(() => ({
  lockTails: new Map<string, Promise<unknown>>(),
}))

vi.mock("@chatbotx.io/redis", async (importOriginal) => {
  // The uniqueness job has no Redis. Skip env validation before the real module loads.
  process.env.SKIP_ENV_CHECK = "true"
  const actual = await importOriginal<typeof import("@chatbotx.io/redis")>()
  return {
    ...actual,
    distributedLock: {
      runExclusive: async ({
        key,
        fn,
      }: {
        key: string
        fn: () => Promise<unknown>
      }) => {
        const previous = lockTails.get(key) ?? Promise.resolve()
        const current = previous.catch(() => undefined).then(fn)
        lockTails.set(key, current)
        return await current
      },
    },
    invalidateCacheByTags: vi.fn().mockResolvedValue(undefined),
    // Cache reads go straight to PostgreSQL.
    withCache: async (_key: string, fn: () => Promise<unknown>) => await fn(),
  }
})

vi.mock("../../src/quota-enforcement/service", () => ({
  quotaEnforcementService: {
    // Keep the real contact insert. Quota counters live in Redis, which this job
    // does not start.
    createContactWithoutMac: async ({
      create,
    }: {
      create: (tx: unknown) => Promise<unknown>
    }) => {
      const { db } = await import("@chatbotx.io/database/client")
      return await db.transaction(async (tx) => await create(tx))
    },
  },
}))

vi.mock("../../src/platform/realtime-broadcast", () => ({
  publishToWorkspaceParty: vi.fn(),
}))

vi.mock("../../src/audit/dispatcher", () => ({
  dispatchAuditRecord: vi.fn().mockResolvedValue(undefined),
  dispatchAuditRecordSafely: vi.fn().mockResolvedValue(undefined),
}))

vi.mock("../../src/notification/service", () => ({
  notificationService: {
    deleteForTask: vi.fn().mockResolvedValue(undefined),
    notifyTask: vi.fn().mockResolvedValue(undefined),
  },
  notifyTaskSafeLazy: vi.fn(),
  formatCommentExcerpt: (text: string) => text,
}))

vi.mock("@chatbotx.io/worker-config", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@chatbotx.io/worker-config")>()
  return {
    ...actual,
    // Vitest already keeps queues fake. This only records the callback enqueue.
    enqueueLinkCallbackContactToGkamion: vi.fn().mockResolvedValue(undefined),
  }
})

vi.mock("@chatbotx.io/events", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@chatbotx.io/events")>()
  return {
    ...actual,
    emitContactCreated: vi.fn().mockResolvedValue(undefined),
  }
})

const ownerId = createId()
const member1Id = createId()
const userIds = [ownerId, member1Id]
const workspaceId = createId()

describe.skipIf(!canRunTaskTransitionDbTests())(
  "task callback integration (real PostgreSQL)",
  () => {
    beforeAll(async () => {
      await db.insert(userModel).values([
        {
          id: ownerId,
          email: `callback-test-owner-${ownerId}@example.test`,
          name: "Callback Test Owner",
        },
        {
          id: member1Id,
          email: `callback-test-m1-${member1Id}@example.test`,
          name: "Callback Test Member 1",
        },
      ])

      await db.insert(userQuotaModel).values({
        userId: ownerId,
        planName: "Trial",
        planStatus: "trial",
        contactsUsed: 0,
        workspacesUsed: 0,
        channelsUsed: 0,
        teamMembersUsed: 0,
        macUsed: 0,
        botMessagesUsed: 0,
        monthlyBotMessagesUsed: 0,
        botMessagesTopUpGranted: 0,
        whiteLabel: false,
        ssoSaml: false,
        saasMode: false,
      })

      await db.insert(workspaceModel).values({
        id: workspaceId,
        name: `Callback Test WS ${workspaceId}`,
        ownerId,
        targetCountry: "RU",
      })

      await db.insert(workspaceMemberModel).values([
        {
          workspaceId,
          userId: member1Id,
          role: "agent" as const,
          permissions: {
            superAdmin: false,
            analytics: false,
            flows: false,
            contacts: false,
            onlyAssignedContacts: false,
            emailAndPhone: false,
            broadcast: false,
            ecommerce: false,
          },
          notificationChannels: {
            messenger: false,
            email: false,
            telegram: false,
            browser: false,
          },
          notificationTypes: {
            notifyAdmin: false,
            newMessageToHuman: false,
            newOrder: false,
          },
        },
        {
          workspaceId,
          userId: ownerId,
          role: "owner" as const,
          permissions: {
            superAdmin: true,
            analytics: true,
            flows: true,
            contacts: true,
            onlyAssignedContacts: false,
            emailAndPhone: true,
            broadcast: true,
            ecommerce: true,
          },
          notificationChannels: {
            messenger: false,
            email: false,
            telegram: false,
            browser: false,
          },
          notificationTypes: {
            notifyAdmin: false,
            newMessageToHuman: false,
            newOrder: false,
          },
        },
      ])
    })

    afterAll(async () => {
      if (!canRunTaskTransitionDbTests()) {
        return
      }
      await db
        .delete(taskCallbackModel)
        .where(eq(taskCallbackModel.workspaceId, workspaceId))
      await db.delete(taskModel).where(eq(taskModel.workspaceId, workspaceId))
      await db
        .delete(contactModel)
        .where(eq(contactModel.workspaceId, workspaceId))
      await db
        .delete(internalThreadModel)
        .where(eq(internalThreadModel.workspaceId, workspaceId))
      await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
      await db.delete(userModel).where(inArray(userModel.id, userIds))
    })

    beforeEach(() => {
      lockTails.clear()
    })

    test("two concurrent create() calls with the SAME externalRequestId produce one TaskCallback row and one task", async () => {
      const externalRequestId = `novofon-callback:same-${createId()}`
      const phone = "+70000000010"

      const [first, second] = await Promise.all([
        callbackTaskService.create({
          workspaceId,
          actor: { kind: "api", label: "n8n" },
          externalRequestId,
          phone,
          assigneeUserId: member1Id,
          reason: "max_attempts",
          requestType: "after_hours",
          requestedAt: new Date("2026-12-25T07:00:00.000Z"),
          attempts: 3,
        }),
        callbackTaskService.create({
          workspaceId,
          actor: { kind: "api", label: "n8n" },
          externalRequestId,
          phone,
          assigneeUserId: member1Id,
          reason: "max_attempts",
          requestType: "after_hours",
          requestedAt: new Date("2026-12-25T07:00:00.000Z"),
          attempts: 3,
        }),
      ])

      expect(first.task.id).toBe(second.task.id)
      expect([first.created, second.created].sort()).toEqual([false, true])

      const callbacks = await db
        .select()
        .from(taskCallbackModel)
        .where(
          and(
            eq(taskCallbackModel.workspaceId, workspaceId),
            eq(taskCallbackModel.externalRequestId, externalRequestId),
          ),
        )
      expect(callbacks).toHaveLength(1)
      expect(callbacks[0].taskId).toBe(first.task.id)

      const tasks = await db
        .select()
        .from(taskModel)
        .where(eq(taskModel.id, first.task.id))
      expect(tasks).toHaveLength(1)
    })

    test("two concurrent create() calls with DIFFERENT externalRequestId and the SAME new phone +70000000002 produce one contact and two tasks linked to it", async () => {
      const phone = "+70000000002"
      const req1 = `novofon-callback:diff-1-${createId()}`
      const req2 = `novofon-callback:diff-2-${createId()}`

      const [first, second] = await Promise.all([
        callbackTaskService.create({
          workspaceId,
          actor: { kind: "api", label: "n8n" },
          externalRequestId: req1,
          phone,
          assigneeUserId: member1Id,
          reason: "max_attempts",
          requestType: "after_hours",
          requestedAt: new Date("2026-12-25T07:00:00.000Z"),
          attempts: 3,
        }),
        callbackTaskService.create({
          workspaceId,
          actor: { kind: "api", label: "n8n" },
          externalRequestId: req2,
          phone,
          assigneeUserId: member1Id,
          reason: "max_attempts",
          requestType: "after_hours",
          requestedAt: new Date("2026-12-25T07:00:00.000Z"),
          attempts: 3,
        }),
      ])

      expect(first.created).toBe(true)
      expect(second.created).toBe(true)
      expect(first.task.id).not.toBe(second.task.id)

      const contacts = await db
        .select()
        .from(contactModel)
        .where(
          and(
            eq(contactModel.workspaceId, workspaceId),
            eq(contactModel.phoneNumber, phone),
          ),
        )
      expect(contacts).toHaveLength(1)
      const contactId = contacts[0].id

      expect(first.contact.contactId).toBe(contactId)
      expect(second.contact.contactId).toBe(contactId)

      const targets = await db
        .select()
        .from(taskTargetModel)
        .where(
          and(
            inArray(taskTargetModel.taskId, [first.task.id, second.task.id]),
            eq(taskTargetModel.contactId, contactId),
          ),
        )
      expect(targets).toHaveLength(2)
      expect(new Set(targets.map((t) => t.taskId))).toEqual(
        new Set([first.task.id, second.task.id]),
      )
    })

    test("create() with phone forms 70000000001, +70000000001 and 8 000 000-00-01 matches existing contact stored as +70000000001", async () => {
      const existingContactId = createId()
      await db.insert(contactModel).values({
        id: existingContactId,
        workspaceId,
        phoneNumber: "+70000000001",
        firstName: "TestClient",
      })

      const phoneForms = ["70000000001", "+70000000001", "8 000 000-00-01"]
      const results: CreateCallbackTaskResult[] = []

      for (const form of phoneForms) {
        const result = await callbackTaskService.create({
          workspaceId,
          actor: { kind: "api", label: "n8n" },
          externalRequestId: `novofon-callback:form-${createId()}`,
          phone: form,
          assigneeUserId: member1Id,
          reason: "operators_no_answer",
          requestType: "client_chat_request",
          requestedAt: new Date("2026-12-25T08:00:00.000Z"),
          attempts: 1,
        })
        results.push(result)
      }

      for (const result of results) {
        expect(result.created).toBe(true)
        expect(result.contact.outcome).toBe("matched")
        expect(result.contact.contactId).toBe(existingContactId)
        expect(
          result.task.targets.some(
            (t) => t.type === "contact" && t.id === existingContactId,
          ),
        ).toBe(true)
      }

      const allContactsForPhone = await db
        .select()
        .from(contactModel)
        .where(
          and(
            eq(contactModel.workspaceId, workspaceId),
            eq(contactModel.phoneNumber, "+70000000001"),
          ),
        )
      expect(allContactsForPhone).toHaveLength(1)
    })

    test("repeat on an open task updates reason/attempts; repeat on a closed task changes nothing", async () => {
      const externalRequestId = `novofon-callback:repeat-${createId()}`
      const phone = "+70000000003"

      const initial = await callbackTaskService.create({
        workspaceId,
        actor: { kind: "api", label: "n8n" },
        externalRequestId,
        phone,
        assigneeUserId: member1Id,
        reason: "window_missed",
        requestType: "after_hours",
        requestedAt: new Date("2026-12-25T07:00:00.000Z"),
        attempts: 1,
      })

      expect(initial.created).toBe(true)
      const taskId = initial.task.id

      const openRepeat = await callbackTaskService.create({
        workspaceId,
        actor: { kind: "api", label: "n8n" },
        externalRequestId,
        phone,
        assigneeUserId: member1Id,
        reason: "max_attempts",
        requestType: "after_hours",
        requestedAt: new Date("2026-12-25T07:00:00.000Z"),
        attempts: 4,
      })

      expect(openRepeat.created).toBe(false)
      expect(openRepeat.task.id).toBe(taskId)

      const [callbackAfterOpen] = await db
        .select()
        .from(taskCallbackModel)
        .where(
          and(
            eq(taskCallbackModel.workspaceId, workspaceId),
            eq(taskCallbackModel.taskId, taskId),
          ),
        )
      expect(callbackAfterOpen.reason).toBe("max_attempts")
      expect(callbackAfterOpen.attempts).toBe(4)

      await taskService.complete({
        workspaceId,
        id: taskId,
        actor: {
          kind: "user",
          userId: member1Id,
          isOwner: false,
          isWorkspaceAdmin: false,
        },
        result: "Callback resolved",
      })

      const closedTask = await taskService.get({ workspaceId, id: taskId })
      expect(closedTask.status).toBe("done")

      const closedRepeat = await callbackTaskService.create({
        workspaceId,
        actor: { kind: "api", label: "n8n" },
        externalRequestId,
        phone,
        assigneeUserId: member1Id,
        reason: "ignored_reason",
        requestType: "after_hours",
        requestedAt: new Date("2026-12-25T07:00:00.000Z"),
        attempts: 99,
      })

      expect(closedRepeat.created).toBe(false)
      expect(closedRepeat.task.id).toBe(taskId)

      const [callbackAfterClosed] = await db
        .select()
        .from(taskCallbackModel)
        .where(
          and(
            eq(taskCallbackModel.workspaceId, workspaceId),
            eq(taskCallbackModel.taskId, taskId),
          ),
        )
      expect(callbackAfterClosed.reason).toBe("max_attempts")
      expect(callbackAfterClosed.attempts).toBe(4)
    })

    test("taskService.get returns callback.phoneNumber without Contact.phoneNumber on view, and list q finds task by callback phone", async () => {
      const phone = "+70000000004"
      const externalRequestId = `novofon-callback:view-${createId()}`

      const result = await callbackTaskService.create({
        workspaceId,
        actor: { kind: "api", label: "n8n" },
        externalRequestId,
        phone,
        assigneeUserId: member1Id,
        reason: "operators_no_answer",
        requestType: "after_hours",
        requestedAt: new Date("2026-12-25T09:00:00.000Z"),
        attempts: 2,
      })

      const taskId = result.task.id

      const view = await taskService.get({ workspaceId, id: taskId })
      expect(view.callback).toBeDefined()
      expect(view.callback?.phoneNumber).toBe(phone)
      expect(view.callback?.phoneRaw).toBe(phone)

      expect(view).not.toHaveProperty("phoneNumber")
      for (const target of view.targets) {
        expect(target).not.toHaveProperty("phoneNumber")
      }

      const restrictedView = await taskService.get({
        workspaceId,
        id: taskId,
        accessScope: { restrictToAssignedUserId: ownerId },
      })
      expect(restrictedView.callback?.phoneNumber).toBe(phone)
      const contactTarget = restrictedView.targets.find(
        (t) => t.type === "contact",
      )
      expect(contactTarget).toBeDefined()
      expect(contactTarget?.hidden).toBe(true)
      expect(contactTarget?.id).toBeNull()
      expect(contactTarget?.label).toBeNull()

      const listByFullPhone = await taskService.list({
        workspaceId,
        page: 1,
        perPage: 10,
        q: "+70000000004",
      })
      expect(listByFullPhone.data.map((t) => t.id)).toContain(taskId)

      const listByPartialPhone = await taskService.list({
        workspaceId,
        page: 1,
        perPage: 10,
        q: "70000000004",
      })
      expect(listByPartialPhone.data.map((t) => t.id)).toContain(taskId)
    })

    test("two contacts with one phone leave the task without a contact", async () => {
      const phone = "+70000000005"
      await db.insert(contactModel).values([
        { id: createId(), workspaceId, phoneNumber: phone, firstName: "One" },
        { id: createId(), workspaceId, phoneNumber: phone, firstName: "Two" },
      ])

      const result = await callbackTaskService.create({
        workspaceId,
        actor: { kind: "api", label: "n8n" },
        externalRequestId: `novofon-callback:ambig-${createId()}`,
        phone,
        assigneeUserId: member1Id,
        reason: "operators_no_answer",
        requestType: "after_hours",
        requestedAt: new Date("2026-12-25T10:00:00.000Z"),
        attempts: 1,
      })

      expect(result.created).toBe(true)
      expect(result.contact.outcome).toBe("ambiguous")
      expect(result.contact.contactId).toBeNull()
      expect(
        result.task.targets.some((target) => target.type === "contact"),
      ).toBe(false)
      expect(result.task.callback?.phoneNumber).toBe(phone)
      expect(result.task.callbackContactsAmbiguous).toBe(true)
    })

    test("an unreadable phone still creates the task and stores the number as it came", async () => {
      const phone = "скрыт"
      const result = await callbackTaskService.create({
        workspaceId,
        actor: { kind: "api", label: "n8n" },
        externalRequestId: `novofon-callback:unread-${createId()}`,
        phone,
        assigneeUserId: member1Id,
        reason: "operators_no_answer",
        requestType: "after_hours",
        requestedAt: new Date("2026-12-25T10:00:00.000Z"),
        attempts: 1,
      })

      expect(result.created).toBe(true)
      expect(result.contact.outcome).toBe("unreadable")
      expect(result.contact.contactId).toBeNull()
      expect(result.task.callback?.phoneRaw).toBe(phone)
      expect(result.task.callback?.phoneNumber).toBeNull()
      expect(
        result.task.targets.some((target) => target.type === "contact"),
      ).toBe(false)
    })

    test("a missing contactId falls back to the phone and links the matching contact", async () => {
      const phone = "+70000000006"
      const existingContactId = createId()
      await db.insert(contactModel).values({
        id: existingContactId,
        workspaceId,
        phoneNumber: phone,
        firstName: "Fallback",
      })

      const result = await callbackTaskService.create({
        workspaceId,
        actor: { kind: "api", label: "n8n" },
        externalRequestId: `novofon-callback:stale-${createId()}`,
        phone,
        contactId: createId(),
        assigneeUserId: member1Id,
        reason: "operators_no_answer",
        requestType: "after_hours",
        requestedAt: new Date("2026-12-25T10:00:00.000Z"),
        attempts: 1,
      })

      expect(result.created).toBe(true)
      expect(result.contact.outcome).toBe("matched")
      expect(result.contact.contactId).toBe(existingContactId)
    })
  },
)
