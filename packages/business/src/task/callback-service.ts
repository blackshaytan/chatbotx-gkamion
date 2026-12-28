import { createHash } from "node:crypto"
import {
  type DatabaseClient,
  db,
  isUniqueViolationError,
  toLoggableDatabaseError,
} from "@chatbotx.io/database/client"
import {
  OPEN_TASK_STATUSES,
  type TaskStatus,
} from "@chatbotx.io/database/partials"
import {
  TASK_CALLBACK_REQUEST_KEY,
  type TaskTargetInsert,
  taskCallbackRepository,
  taskRepository,
} from "@chatbotx.io/database/repositories"
import { contactModel } from "@chatbotx.io/database/schema"
import type { WorkspaceModel } from "@chatbotx.io/database/types"
import { emitContactCreated } from "@chatbotx.io/events"
import { distributedLock } from "@chatbotx.io/redis"
import { createId } from "@chatbotx.io/utils"
import { enqueueLinkCallbackContactToGkamion } from "@chatbotx.io/worker-config"
import { dispatchAuditRecordSafely } from "../audit/dispatcher"
import { BaseService } from "../base.service"
import { phoneCandidates } from "../contact/merge-same-client-rules"
import { normalizePhoneToE164 } from "../contact/phone"
import { notFoundException, validationException } from "../errors"
import { logger } from "../logger"
import { quotaEnforcementService } from "../quota-enforcement/service"
import { workspaceService } from "../workspace/service"
import type { TaskActor } from "./actor"
import {
  buildCallbackDescription,
  parseCallbackDescription,
} from "./callback-description"
import { type TaskAccessScope, taskService } from "./service"
import type { TaskView } from "./view"

export const CALLBACK_TASK_TITLE = "Обратный звонок не выполнен"

const LOCK_TIMEOUT_SECONDS = 30
/** Two matches are enough to know the phone is ambiguous. */
const PHONE_MATCH_LIMIT = 2
/** Stored for a relinked task whose description no longer says. */
const UNKNOWN_CALLBACK_VALUE = "unknown"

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

/** `missing`: nobody has the phone yet, so a card can be created for it. */
type ContactLookup =
  | CallbackContactResolution
  | { outcome: "missing"; phoneNumber: string }

export type CallbackRelinkOutcome =
  | CallbackContactOutcome
  /** The description has no phone line; nothing is written. */
  | "missing_phone"
  /** The task was closed, renamed or linked after it was listed. */
  | "skipped"
  | "failed"

export type CallbackRelinkResult = {
  dryRun: boolean
  total: number
  counters: Record<CallbackRelinkOutcome, number>
  items: { taskId: string; outcome: CallbackRelinkOutcome }[]
}

type RelinkState = {
  description: string | null
  createdAt: Date
  hasCallback: boolean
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

const emptyRelinkCounters = (): Record<CallbackRelinkOutcome, number> => ({
  provided: 0,
  matched: 0,
  created: 0,
  ambiguous: 0,
  unreadable: 0,
  missing_phone: 0,
  skipped: 0,
  failed: 0,
})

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
          description: buildCallbackDescription({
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
        if (contact.contactId) {
          await this.queueGkamionLink(workspaceId, contact.contactId)
        }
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

  /**
   * Gives open callback tasks made before `create` existed their callback row
   * and contact. A dry run only reads. Each task is written on its own, so one
   * failure does not undo the others.
   */
  async relinkContacts(input: {
    workspaceId: string
    dryRun: boolean
  }): Promise<CallbackRelinkResult> {
    const { workspaceId, dryRun } = input
    return await distributedLock.runExclusive({
      key: `task-callback-relink:${workspaceId}`,
      timeoutInSeconds: LOCK_TIMEOUT_SECONDS,
      fn: async () => {
        const workspace = await workspaceService.findById({ id: workspaceId })
        const taskIds = await taskCallbackRepository.listOpenUnlinkedTaskIds({
          workspaceId,
          title: CALLBACK_TASK_TITLE,
        })
        const items: CallbackRelinkResult["items"] = []
        const counters = emptyRelinkCounters()
        // Phones a dry run would have made a card for by now.
        const plannedPhones = new Set<string>()

        for (const taskId of taskIds) {
          let outcome: CallbackRelinkOutcome
          try {
            outcome = await this.relinkTask({
              workspace,
              taskId,
              dryRun,
              plannedPhones,
            })
          } catch (error) {
            logger.error(
              { err: toLoggableDatabaseError(error), workspaceId, taskId },
              "callback task relink failed",
            )
            outcome = "failed"
          }
          counters[outcome] += 1
          items.push({ taskId, outcome })
        }

        return { dryRun, total: items.length, counters, items }
      },
    })
  }

  private async relinkTask(input: {
    workspace: Pick<WorkspaceModel, "id" | "ownerId" | "targetCountry">
    taskId: string
    dryRun: boolean
    plannedPhones: Set<string>
  }): Promise<CallbackRelinkOutcome> {
    const { workspace, taskId, dryRun, plannedPhones } = input
    const workspaceId = workspace.id

    const state = await this.findRelinkState({ workspaceId, taskId })
    if (!state) {
      return "skipped"
    }
    const parsed = parseCallbackDescription(state.description)
    const phoneRaw = parsed.phone
    if (!phoneRaw) {
      return "missing_phone"
    }
    const phoneNumber = normalizePhoneToE164(phoneRaw, workspace.targetCountry)
    const resolveInput: ResolveContactInput = {
      workspace,
      phoneRaw,
      phoneNumber,
      contactId: state.contactId,
      // Names the contact of a task that has a conversation but no contact.
      conversationId: state.contactId ? undefined : state.conversationId,
    }

    if (dryRun) {
      const found = await this.lookupContact(resolveInput)
      if (found.outcome !== "missing") {
        return found.outcome
      }
      if (plannedPhones.has(found.phoneNumber)) {
        return "matched"
      }
      plannedPhones.add(found.phoneNumber)
      return "created"
    }

    const contact = await distributedLock.runExclusive({
      key: contactLockKey(workspaceId, phoneNumber ?? phoneRaw),
      timeoutInSeconds: LOCK_TIMEOUT_SECONDS,
      fn: async () => await this.resolveContact(resolveInput),
    })

    const written = await db.transaction(async (tx) => {
      // Read again under a row lock: the task may have been closed or linked.
      const current = await this.findRelinkState({ workspaceId, taskId, tx })
      if (!current) {
        return null
      }
      if (!current.hasCallback) {
        await taskCallbackRepository.insert({
          values: {
            workspaceId,
            taskId,
            externalRequestId: `legacy:${taskId}`,
            phoneRaw,
            phoneNumber,
            reason: parsed.reason ?? UNKNOWN_CALLBACK_VALUE,
            requestType: parsed.requestType ?? UNKNOWN_CALLBACK_VALUE,
            requestedAt: parsed.requestedAt ?? current.createdAt,
            attempts: parsed.attempts ?? 0,
          },
          tx,
        })
      }
      const targets: TaskTargetInsert[] = []
      // A contact linked in the meantime is never replaced or joined.
      const linkedContactId =
        contact.contactId &&
        (!current.contactId || current.contactId === contact.contactId)
          ? contact.contactId
          : null
      if (linkedContactId) {
        if (!current.contactId) {
          targets.push({ taskId, contactId: linkedContactId })
        }
        // contactId narrows the union: only a linked contact carries a dialog.
        if (
          contact.contactId &&
          contact.conversationId &&
          !current.conversationId
        ) {
          targets.push({ taskId, conversationId: contact.conversationId })
        }
      }
      await taskRepository.insertTargets({ rows: targets, tx })
      return {
        changed: !current.hasCallback || targets.length > 0,
        linkedContactId,
      }
    })

    if (!written) {
      return "skipped"
    }
    if (written.changed) {
      await dispatchAuditRecordSafely(
        { action: "update", detail: `updated a task (#${taskId})` },
        "callback task relink: audit failed",
      )
    }
    if (written.linkedContactId) {
      await this.queueGkamionLink(workspaceId, written.linkedContactId)
    }
    return contact.outcome
  }

  /** Best effort: the task is saved, so a queue outage must not fail it. */
  private async queueGkamionLink(
    workspaceId: string,
    contactId: string,
  ): Promise<void> {
    try {
      await enqueueLinkCallbackContactToGkamion({ workspaceId, contactId })
    } catch (err) {
      logger.warn(
        { err, workspaceId, contactId },
        "callback contact gKamion link was not queued",
      )
    }
  }

  /** `null` when the task no longer needs, or must not get, a relink. */
  private async findRelinkState(input: {
    workspaceId: string
    taskId: string
    /** Locks the task row until the transaction ends. */
    tx?: DatabaseClient
  }): Promise<RelinkState | null> {
    const { workspaceId, taskId, tx } = input
    const key = { workspaceId, id: taskId }
    const task = await taskRepository.findById(
      tx ? { ...key, tx, forUpdate: true } : key,
    )
    if (!(task?.title === CALLBACK_TASK_TITLE && isOpenStatus(task.status))) {
      return null
    }
    const callback = await taskCallbackRepository.findByTaskId({
      workspaceId,
      taskId,
      tx,
    })
    const contactId = task.targets.find((target) => target.contactId)?.contactId
    if (callback && contactId) {
      return null
    }
    return {
      description: task.description,
      createdAt: task.createdAt,
      hasCallback: Boolean(callback),
      contactId: contactId ?? undefined,
      conversationId:
        task.targets.find((target) => target.conversationId)?.conversationId ??
        undefined,
    }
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
    const found = await this.lookupContact(input)
    if (found.outcome !== "missing") {
      return found
    }
    return {
      outcome: "created",
      contactId: await this.createContact(input.workspace, found.phoneNumber),
    }
  }

  /** The contact rules without their only write, so a dry run can use them. */
  private async lookupContact(
    input: ResolveContactInput,
  ): Promise<ContactLookup> {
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
    return { outcome: "missing", phoneNumber }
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
