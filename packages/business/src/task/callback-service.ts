import { createHash } from "node:crypto"
import { db, isUniqueViolationError } from "@chatbotx.io/database/client"
import {
  OPEN_TASK_STATUSES,
  type TaskStatus,
} from "@chatbotx.io/database/partials"
import {
  TASK_CALLBACK_REQUEST_KEY,
  taskCallbackRepository,
  taskRepository,
} from "@chatbotx.io/database/repositories"
import { contactModel } from "@chatbotx.io/database/schema"
import type { WorkspaceModel } from "@chatbotx.io/database/types"
import { emitContactCreated } from "@chatbotx.io/events"
import { distributedLock } from "@chatbotx.io/redis"
import { createId } from "@chatbotx.io/utils"
import { BaseService } from "../base.service"
import { phoneCandidates } from "../contact/merge-same-client-rules"
import { normalizePhoneToE164 } from "../contact/phone"
import { notFoundException, validationException } from "../errors"
import { quotaEnforcementService } from "../quota-enforcement/service"
import { workspaceService } from "../workspace/service"
import type { TaskActor } from "./actor"
import { type TaskAccessScope, taskService } from "./service"
import type { TaskView } from "./view"

export const CALLBACK_TASK_TITLE = "Обратный звонок не выполнен"

const REPORT_MISSING_REASON = "report_missing"
const REPORT_MISSING_NOTE =
  "Звонок мог состояться: проверьте журнал Novofon перед перезвоном."
const LOCK_TIMEOUT_SECONDS = 30
/** Two matches are enough to know the phone is ambiguous. */
const PHONE_MATCH_LIMIT = 2

export type CreateCallbackTaskInput = {
  workspaceId: string
  actor: TaskActor
  accessScope?: TaskAccessScope
  /** Idempotency key: one task per request in a workspace. */
  externalRequestId: string
  phone: string
  assigneeUserId: string
  reason: string
  requestType: string
  requestedAt: Date
  attempts: number
  contactId?: string
  conversationId?: string
}

export type CallbackContactOutcome =
  | "provided"
  | "matched"
  | "created"
  | "ambiguous"
  | "unreadable"

export type CallbackContactResolution =
  | {
      outcome: "provided" | "matched" | "created"
      contactId: string
      conversationId?: string
    }
  | { outcome: "ambiguous" | "unreadable"; contactId: null }

export type CreateCallbackTaskResult =
  | { created: true; task: TaskView; contact: CallbackContactResolution }
  /** The request already had a task; nobody is notified again. */
  | { created: false; task: TaskView }

type ResolveContactInput = {
  workspace: Pick<WorkspaceModel, "id" | "ownerId">
  phoneRaw: string
  phoneNumber: string | null
  contactId?: string
  conversationId?: string
}

/**
 * The phone is hashed because lock errors carry the key into the logs, where a
 * client phone must not appear.
 */
const contactLockKey = (workspaceId: string, phone: string): string =>
  `task-callback-contact:${workspaceId}:${createHash("sha256").update(phone).digest("hex")}`

/** Every exact form the phone can be stored in, for an indexed `IN` lookup. */
const storedPhoneForms = (phoneRaw: string, phoneNumber: string): string[] => {
  const forms = new Set([
    phoneNumber,
    // Imported contacts may keep the same number without the plus.
    phoneNumber.replace("+", ""),
    phoneRaw.trim(),
    ...phoneCandidates(phoneRaw),
  ])
  // Russian contacts are often stored as 8XXXXXXXXXX rather than +7XXXXXXXXXX.
  if (phoneNumber.startsWith("+7") && phoneNumber.length === 12) {
    forms.add(`8${phoneNumber.slice(2)}`)
  }
  return [...forms]
}

const buildDescription = (
  input: Pick<
    CreateCallbackTaskInput,
    "reason" | "requestType" | "requestedAt" | "attempts"
  > & { phone: string },
): string => {
  const requestedAt = input.requestedAt.toLocaleString("ru-RU", {
    timeZone: "Europe/Moscow",
  })
  return [
    `Причина: ${input.reason}`,
    `Тип заявки: ${input.requestType}`,
    `Телефон клиента: ${input.phone}`,
    `Время заявки (МСК): ${requestedAt}`,
    `Попыток: ${input.attempts}`,
    ...(input.reason === REPORT_MISSING_REASON ? [REPORT_MISSING_NOTE] : []),
  ].join("\n")
}

const isOpenStatus = (status: TaskStatus): boolean =>
  (OPEN_TASK_STATUSES as readonly TaskStatus[]).includes(status)

class CallbackTaskService extends BaseService {
  /**
   * One staff task per failed callback request. A repeated request returns its
   * task and refreshes the reason and attempts while the task is open.
   */
  async create(
    input: CreateCallbackTaskInput,
  ): Promise<CreateCallbackTaskResult> {
    const { workspaceId, actor, accessScope, reason, requestType } = input
    const externalRequestId = input.externalRequestId.trim()
    if (!externalRequestId) {
      throw validationException(
        "externalRequestId",
        "externalRequestId is required",
      )
    }
    const request = { ...input, externalRequestId }

    const existing = await this.repeat(request)
    if (existing) {
      return existing
    }

    const assignee = { type: "user", userId: input.assigneeUserId } as const
    // Checked again inside the task transaction; here it keeps a request that
    // cannot become a task from leaving a contact behind.
    await taskService.assertAssignable(workspaceId, assignee)

    const workspace = await workspaceService.findById({ id: workspaceId })
    const phoneRaw = input.phone
    const phoneNumber = normalizePhoneToE164(
      phoneRaw.trim(),
      workspace.targetCountry,
    )
    const contact = await distributedLock.runExclusive({
      key: contactLockKey(workspaceId, phoneNumber ?? phoneRaw),
      timeoutInSeconds: LOCK_TIMEOUT_SECONDS,
      fn: async () => {
        // A concurrent call may have finished this request while we waited.
        const raced = await taskCallbackRepository.findByRequestId({
          workspaceId,
          externalRequestId,
        })
        return raced
          ? null
          : await this.resolveContact({
              workspace,
              phoneRaw,
              phoneNumber,
              contactId: input.contactId,
              conversationId: input.conversationId,
            })
      },
    })

    if (contact) {
      try {
        const task = await taskService.create({
          workspaceId,
          actor,
          ...(accessScope ? { accessScope } : {}),
          title: CALLBACK_TASK_TITLE,
          description: buildDescription({
            reason,
            requestType,
            requestedAt: input.requestedAt,
            attempts: input.attempts,
            phone: phoneNumber ?? phoneRaw,
          }),
          priority: "high",
          assignee,
          ...(contact.contactId
            ? {
                targets: {
                  contactId: contact.contactId,
                  conversationId: contact.conversationId,
                },
              }
            : {}),
          callback: {
            externalRequestId,
            phoneRaw,
            phoneNumber,
            reason,
            requestType,
            requestedAt: input.requestedAt,
            attempts: input.attempts,
          },
        })
        return { created: true, task, contact }
      } catch (error) {
        // The losing transaction rolled back whole, before any notification.
        if (!isUniqueViolationError(error, TASK_CALLBACK_REQUEST_KEY)) {
          throw error
        }
      }
    }

    const winner = await this.repeat(request)
    if (!winner) {
      throw notFoundException("Task not found")
    }
    return winner
  }

  /** The task this request already has, refreshed only while it is open. */
  private async repeat(
    input: CreateCallbackTaskInput,
  ): Promise<{ created: false; task: TaskView } | null> {
    const { workspaceId, externalRequestId, accessScope } = input
    const callback = await taskCallbackRepository.findByRequestId({
      workspaceId,
      externalRequestId,
    })
    if (!callback) {
      return null
    }
    const { taskId } = callback
    await db.transaction(async (tx) => {
      // Locks the task so it cannot be closed between the check and the write.
      const task = await taskRepository.findById({
        workspaceId,
        id: taskId,
        tx,
        forUpdate: true,
      })
      if (task && isOpenStatus(task.status)) {
        await taskCallbackRepository.updateByTaskId({
          workspaceId,
          taskId,
          set: { reason: input.reason, attempts: input.attempts },
          tx,
        })
      }
    })
    const task = await taskService.get({
      workspaceId,
      id: taskId,
      ...(accessScope ? { accessScope } : {}),
    })
    return { created: false, task }
  }

  /** Must run under the contact lock: it creates the contact it does not find. */
  private async resolveContact(
    input: ResolveContactInput,
  ): Promise<CallbackContactResolution> {
    const { workspace, phoneRaw, phoneNumber } = input
    const workspaceId = workspace.id

    const provided = await this.findProvidedContact({
      workspaceId,
      contactId: input.contactId,
      conversationId: input.conversationId,
    })
    if (provided) {
      return {
        outcome: "provided",
        contactId: provided.contactId,
        conversationId:
          provided.conversationId ??
          (await taskCallbackRepository.findLatestConversationId({
            workspaceId,
            contactId: provided.contactId,
          })),
      }
    }

    if (!phoneNumber) {
      return { outcome: "unreadable", contactId: null }
    }
    const [match, another] =
      await taskCallbackRepository.listContactIdsByPhones({
        workspaceId,
        phoneNumbers: storedPhoneForms(phoneRaw, phoneNumber),
        limit: PHONE_MATCH_LIMIT,
      })
    if (another) {
      return { outcome: "ambiguous", contactId: null }
    }
    if (match) {
      return {
        outcome: "matched",
        contactId: match,
        conversationId: await taskCallbackRepository.findLatestConversationId({
          workspaceId,
          contactId: match,
        }),
      }
    }
    return {
      outcome: "created",
      contactId: await this.createContact(workspace, phoneNumber),
    }
  }

  /**
   * The contact the caller named. An id that no longer exists counts as not
   * given: a merged or deleted contact must not block the callback.
   */
  private async findProvidedContact(input: {
    workspaceId: string
    contactId?: string
    conversationId?: string
  }): Promise<{ contactId: string; conversationId?: string } | null> {
    const { workspaceId, contactId, conversationId } = input
    const [contact, conversation] = await Promise.all([
      contactId
        ? taskRepository.findContact({ workspaceId, contactId })
        : undefined,
      conversationId
        ? taskRepository.findConversation({ workspaceId, conversationId })
        : undefined,
    ])
    if (contact && conversationId && conversation?.contactId !== contact.id) {
      throw validationException(
        "conversationId",
        "Conversation belongs to another contact",
      )
    }
    const resolvedContactId = contact?.id ?? conversation?.contactId
    return resolvedContactId
      ? { contactId: resolvedContactId, conversationId: conversation?.id }
      : null
  }

  /** A phone-only contact: no channel, no conversation, no MAC. */
  private async createContact(
    workspace: ResolveContactInput["workspace"],
    phoneNumber: string,
  ): Promise<string> {
    const workspaceId = workspace.id
    const contactId = createId()
    await quotaEnforcementService.createContactWithoutMac({
      ownerId: workspace.ownerId,
      workspaceId,
      create: async (tx) => {
        await tx.insert(contactModel).values({
          id: contactId,
          workspaceId,
          emailOptIn: false,
          phoneNumber,
        })
      },
    })
    await this.invalidateCacheTags([
      "contacts",
      `contacts:${workspaceId}`,
      `contacts:${contactId}`,
    ])
    await emitContactCreated(workspaceId, contactId, undefined, phoneNumber)
    return contactId
  }
}

export const callbackTaskService = new CallbackTaskService()
