import { and, db, eq, inArray, sql } from "@chatbotx.io/database/client"
import {
  contactCustomFieldModel,
  contactInboxModel,
  contactModel,
  customFieldModel,
  externalCustomerIdentityModel,
} from "@chatbotx.io/database/schema"
import { distributedLock } from "@chatbotx.io/redis"
import { logger } from "../logger"
import { mergeContactInto } from "./merge-same-client"
import { isDialogChannel, pickGkamionSurvivor } from "./merge-same-client-rules"

export const GKAMION_CUSTOMER_ID_FIELD = "gkamion_customer_id"

const PROVIDER = "gkamion"
const LOCK_TIMEOUT_SECONDS = 30

const customerLockKey = (workspaceId: string, externalCustomerId: string) =>
  `external-crm:${workspaceId}:${PROVIDER}:customer:${externalCustomerId}`

const normalizeCustomerId = (raw: string | null | undefined): string | null => {
  const trimmed = raw?.trim()
  return trimmed ? trimmed : null
}

const loadCustomerIdsForContact = async (props: {
  workspaceId: string
  contactId: string
}): Promise<string[]> => {
  const [identities, fields] = await Promise.all([
    db
      .select({
        externalCustomerId: externalCustomerIdentityModel.externalCustomerId,
      })
      .from(externalCustomerIdentityModel)
      .where(
        and(
          eq(externalCustomerIdentityModel.workspaceId, props.workspaceId),
          eq(externalCustomerIdentityModel.provider, PROVIDER),
          eq(externalCustomerIdentityModel.contactId, props.contactId),
        ),
      ),
    db
      .select({ value: contactCustomFieldModel.value })
      .from(contactCustomFieldModel)
      .innerJoin(
        customFieldModel,
        eq(contactCustomFieldModel.customFieldId, customFieldModel.id),
      )
      .innerJoin(
        contactModel,
        eq(contactCustomFieldModel.contactId, contactModel.id),
      )
      .where(
        and(
          eq(contactModel.workspaceId, props.workspaceId),
          eq(customFieldModel.workspaceId, props.workspaceId),
          eq(contactCustomFieldModel.contactId, props.contactId),
          eq(customFieldModel.name, GKAMION_CUSTOMER_ID_FIELD),
        ),
      ),
  ])
  const ids = new Set<string>()
  for (const row of identities) {
    const id = normalizeCustomerId(row.externalCustomerId)
    if (id) {
      ids.add(id)
    }
  }
  for (const row of fields) {
    const id = normalizeCustomerId(row.value)
    if (id) {
      ids.add(id)
    }
  }
  return [...ids]
}

const loadCandidateIds = async (props: {
  workspaceId: string
  externalCustomerId: string
}): Promise<string[]> => {
  const [identities, fields] = await Promise.all([
    db
      .select({ contactId: externalCustomerIdentityModel.contactId })
      .from(externalCustomerIdentityModel)
      .where(
        and(
          eq(externalCustomerIdentityModel.workspaceId, props.workspaceId),
          eq(externalCustomerIdentityModel.provider, PROVIDER),
          eq(
            externalCustomerIdentityModel.externalCustomerId,
            props.externalCustomerId,
          ),
        ),
      ),
    db
      .select({ contactId: contactCustomFieldModel.contactId })
      .from(contactCustomFieldModel)
      .innerJoin(
        customFieldModel,
        eq(contactCustomFieldModel.customFieldId, customFieldModel.id),
      )
      .innerJoin(
        contactModel,
        eq(contactCustomFieldModel.contactId, contactModel.id),
      )
      .where(
        and(
          eq(contactModel.workspaceId, props.workspaceId),
          eq(customFieldModel.workspaceId, props.workspaceId),
          eq(customFieldModel.name, GKAMION_CUSTOMER_ID_FIELD),
          sql`btrim(${contactCustomFieldModel.value}) = ${props.externalCustomerId}`,
        ),
      ),
  ])
  return [
    ...new Set([
      ...identities.map((row) => row.contactId),
      ...fields.map((row) => row.contactId),
    ]),
  ]
}

const loadConflictingContactIds = async (props: {
  workspaceId: string
  contactIds: string[]
  externalCustomerId: string
}): Promise<Set<string>> => {
  if (props.contactIds.length === 0) {
    return new Set()
  }
  const [identities, fields] = await Promise.all([
    db
      .select({
        contactId: externalCustomerIdentityModel.contactId,
        externalCustomerId: externalCustomerIdentityModel.externalCustomerId,
      })
      .from(externalCustomerIdentityModel)
      .where(
        and(
          eq(externalCustomerIdentityModel.workspaceId, props.workspaceId),
          eq(externalCustomerIdentityModel.provider, PROVIDER),
          inArray(externalCustomerIdentityModel.contactId, props.contactIds),
        ),
      ),
    db
      .select({
        contactId: contactCustomFieldModel.contactId,
        value: contactCustomFieldModel.value,
      })
      .from(contactCustomFieldModel)
      .innerJoin(
        customFieldModel,
        eq(contactCustomFieldModel.customFieldId, customFieldModel.id),
      )
      .innerJoin(
        contactModel,
        eq(contactCustomFieldModel.contactId, contactModel.id),
      )
      .where(
        and(
          eq(contactModel.workspaceId, props.workspaceId),
          eq(customFieldModel.workspaceId, props.workspaceId),
          eq(customFieldModel.name, GKAMION_CUSTOMER_ID_FIELD),
          inArray(contactCustomFieldModel.contactId, props.contactIds),
        ),
      ),
  ])
  const conflicting = new Set<string>()
  for (const row of identities) {
    if (row.externalCustomerId !== props.externalCustomerId) {
      conflicting.add(row.contactId)
    }
  }
  for (const row of fields) {
    const value = normalizeCustomerId(row.value)
    if (value && value !== props.externalCustomerId) {
      conflicting.add(row.contactId)
    }
  }
  return conflicting
}

const loadSurvivorCandidates = async (props: {
  workspaceId: string
  contactIds: string[]
}) => {
  if (props.contactIds.length === 0) {
    return []
  }
  const [contacts, inboxes] = await Promise.all([
    db
      .select({
        id: contactModel.id,
        createdAt: contactModel.createdAt,
      })
      .from(contactModel)
      .where(
        and(
          eq(contactModel.workspaceId, props.workspaceId),
          inArray(contactModel.id, props.contactIds),
        ),
      ),
    db
      .select({
        contactId: contactInboxModel.contactId,
        channel: contactInboxModel.channel,
      })
      .from(contactInboxModel)
      .where(inArray(contactInboxModel.contactId, props.contactIds)),
  ])
  const dialogContactIds = new Set(
    inboxes
      .filter((inbox) => isDialogChannel(inbox.channel))
      .map((inbox) => inbox.contactId),
  )
  return contacts.map((contact) => ({
    id: contact.id,
    createdAt: contact.createdAt,
    hasDialog: dialogContactIds.has(contact.id),
  }))
}

const bindIdentityIfMissing = async (props: {
  workspaceId: string
  contactId: string
  externalCustomerId: string
}) => {
  const existing = await db
    .select({ contactId: externalCustomerIdentityModel.contactId })
    .from(externalCustomerIdentityModel)
    .where(
      and(
        eq(externalCustomerIdentityModel.workspaceId, props.workspaceId),
        eq(externalCustomerIdentityModel.provider, PROVIDER),
        eq(
          externalCustomerIdentityModel.externalCustomerId,
          props.externalCustomerId,
        ),
      ),
    )
    .limit(1)
  if (!existing[0]) {
    await db
      .insert(externalCustomerIdentityModel)
      .values({
        workspaceId: props.workspaceId,
        provider: PROVIDER,
        externalCustomerId: props.externalCustomerId,
        contactId: props.contactId,
      })
      .onConflictDoNothing()
    return
  }
  if (existing[0].contactId === props.contactId) {
    return
  }
  await db
    .update(externalCustomerIdentityModel)
    .set({ contactId: props.contactId })
    .where(
      and(
        eq(externalCustomerIdentityModel.workspaceId, props.workspaceId),
        eq(externalCustomerIdentityModel.provider, PROVIDER),
        eq(
          externalCustomerIdentityModel.externalCustomerId,
          props.externalCustomerId,
        ),
      ),
    )
}

const reconcileLocked = async (props: {
  workspaceId: string
  externalCustomerId: string
  preferContactId?: string
}): Promise<{ survivorContactId: string } | null> => {
  const candidateIds = await loadCandidateIds(props)
  if (candidateIds.length === 0) {
    return null
  }
  const conflicting = await loadConflictingContactIds({
    workspaceId: props.workspaceId,
    contactIds: candidateIds,
    externalCustomerId: props.externalCustomerId,
  })
  const eligibleIds = candidateIds.filter((id) => !conflicting.has(id))
  const candidates = await loadSurvivorCandidates({
    workspaceId: props.workspaceId,
    contactIds: eligibleIds,
  })
  if (candidates.length === 0) {
    return null
  }
  const survivor = pickGkamionSurvivor(candidates, props.preferContactId)
  for (const candidate of candidates) {
    if (candidate.id === survivor.id) {
      continue
    }
    await mergeContactInto({
      workspaceId: props.workspaceId,
      survivorContactId: survivor.id,
      duplicateContactId: candidate.id,
    })
  }
  const kept = await db
    .select({ id: contactModel.id })
    .from(contactModel)
    .where(
      and(
        eq(contactModel.workspaceId, props.workspaceId),
        eq(contactModel.id, survivor.id),
      ),
    )
    .limit(1)
  if (!kept[0]) {
    return null
  }
  await bindIdentityIfMissing({
    workspaceId: props.workspaceId,
    contactId: survivor.id,
    externalCustomerId: props.externalCustomerId,
  })
  return { survivorContactId: survivor.id }
}

/**
 * Folds every card that already carries this gKamion customer id onto one
 * survivor, then stores ExternalCustomerIdentity on that card. The dialog
 * card wins so an order notification can reach the open chat.
 */
export const reconcileGkamionCustomerContacts = async (props: {
  workspaceId: string
  externalCustomerId: string
  preferContactId?: string
  skipLock?: boolean
}): Promise<{ survivorContactId: string } | null> => {
  const externalCustomerId = normalizeCustomerId(props.externalCustomerId)
  if (!externalCustomerId) {
    return null
  }
  const run = () =>
    reconcileLocked({
      workspaceId: props.workspaceId,
      externalCustomerId,
      preferContactId: props.preferContactId,
    })
  if (props.skipLock) {
    return await run()
  }
  return await distributedLock.runExclusive({
    key: customerLockKey(props.workspaceId, externalCustomerId),
    timeoutInSeconds: LOCK_TIMEOUT_SECONDS,
    fn: run,
  })
}

export const reconcileGkamionCustomerForContact = async (props: {
  workspaceId: string
  contactId: string
  preferContactId?: string
}): Promise<{ survivorContactId: string } | null> => {
  const customerIds = await loadCustomerIdsForContact(props)
  if (customerIds.length === 0) {
    return null
  }
  if (customerIds.length > 1) {
    logger.warn(
      {
        workspaceId: props.workspaceId,
        contactId: props.contactId,
        customerIds,
      },
      "Contact carries conflicting gKamion customer ids; merge skipped",
    )
    return { survivorContactId: props.contactId }
  }
  return await reconcileGkamionCustomerContacts({
    workspaceId: props.workspaceId,
    externalCustomerId: customerIds[0] ?? "",
    preferContactId: props.preferContactId ?? props.contactId,
  })
}

export const reconcileAfterGkamionCustomerIdWrite = async (props: {
  workspaceId: string
  contactId: string
  customerId: string
}): Promise<void> => {
  try {
    await reconcileGkamionCustomerContacts({
      workspaceId: props.workspaceId,
      externalCustomerId: props.customerId,
      preferContactId: props.contactId,
    })
  } catch (err) {
    logger.warn(
      {
        err,
        workspaceId: props.workspaceId,
        contactId: props.contactId,
      },
      "gKamion customer-id merge failed",
    )
  }
}
