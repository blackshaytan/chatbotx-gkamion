import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  select: vi.fn(),
  insert: vi.fn(),
  update: vi.fn(),
  updateSet: vi.fn(),
  mergeContactInto: vi.fn(async () => undefined),
  runExclusive: vi.fn(async ({ fn }: { fn: () => Promise<unknown> }) => fn()),
}))

const queue: unknown[][] = []

const nextRows = () => queue.shift() ?? []

const chain = {
  from: () => chain,
  innerJoin: () => chain,
  where: () => chain,
  limit: async () => nextRows(),
  // Drizzle builders are thenable; the mock has to be too.
  // biome-ignore lint/suspicious/noThenProperty: drizzle query mock
  then: (
    resolve: (rows: unknown[]) => unknown,
    reject?: (error: unknown) => unknown,
  ) => Promise.resolve(nextRows()).then(resolve, reject),
}

vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    select: (...args: unknown[]) => {
      mocks.select(...args)
      return chain
    },
    insert: (...args: unknown[]) => {
      mocks.insert(...args)
      return {
        values: () => ({
          onConflictDoNothing: async () => undefined,
        }),
      }
    },
    update: (...args: unknown[]) => {
      mocks.update(...args)
      return {
        set: (value: unknown) => {
          mocks.updateSet(value)
          return { where: async () => undefined }
        },
      }
    },
  },
  and: vi.fn((...args: unknown[]) => args),
  eq: vi.fn((...args: unknown[]) => args),
  inArray: vi.fn((...args: unknown[]) => args),
  sql: vi.fn((strings: TemplateStringsArray, ...values: unknown[]) => ({
    strings,
    values,
  })),
}))

vi.mock("@chatbotx.io/database/schema", () => ({
  contactCustomFieldModel: {
    contactId: "ccf.contactId",
    customFieldId: "ccf.customFieldId",
    value: "ccf.value",
  },
  contactInboxModel: { contactId: "ci.contactId", channel: "ci.channel" },
  contactModel: {
    id: "c.id",
    workspaceId: "c.workspaceId",
    createdAt: "c.createdAt",
  },
  customFieldModel: {
    id: "cf.id",
    name: "cf.name",
    workspaceId: "cf.workspaceId",
  },
  externalCustomerIdentityModel: {
    workspaceId: "eci.workspaceId",
    provider: "eci.provider",
    externalCustomerId: "eci.externalCustomerId",
    contactId: "eci.contactId",
  },
}))

vi.mock("@chatbotx.io/redis", () => ({
  distributedLock: { runExclusive: mocks.runExclusive },
}))

vi.mock("../src/contact/merge-same-client", () => ({
  mergeContactInto: mocks.mergeContactInto,
}))

vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}))

const { reconcileGkamionCustomerContacts } = await import(
  "../src/contact/gkamion-customer-link"
)

describe("reconcileGkamionCustomerContacts", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    queue.length = 0
    mocks.runExclusive.mockImplementation(
      async ({ fn }: { fn: () => Promise<unknown> }) => fn(),
    )
  })

  test("merges the mailbox card into the dialog card and keeps the dialog", async () => {
    queue.push(
      [{ contactId: "smtp" }],
      [{ contactId: "max" }],
      [{ contactId: "smtp", externalCustomerId: "8461" }],
      [{ contactId: "max", value: "8461" }],
      [
        { id: "smtp", createdAt: new Date("2026-12-19T00:00:00Z") },
        { id: "max", createdAt: new Date("2026-12-19T21:41:00Z") },
      ],
      [
        { contactId: "smtp", channel: "smtp" },
        { contactId: "max", channel: "max" },
      ],
      [{ id: "max" }],
      [{ contactId: "smtp" }],
    )

    const result = await reconcileGkamionCustomerContacts({
      workspaceId: "ws-1",
      externalCustomerId: "8461",
      preferContactId: "max",
    })

    expect(result).toEqual({ survivorContactId: "max" })
    expect(mocks.mergeContactInto).toHaveBeenCalledExactlyOnceWith({
      workspaceId: "ws-1",
      survivorContactId: "max",
      duplicateContactId: "smtp",
    })
    expect(mocks.insert).not.toHaveBeenCalled()
    expect(mocks.updateSet).toHaveBeenCalledWith({ contactId: "max" })
  })

  test("binds ExternalCustomerIdentity onto the dialog card when it is missing", async () => {
    queue.push(
      [],
      [{ contactId: "max" }],
      [],
      [{ contactId: "max", value: "8461" }],
      [{ id: "max", createdAt: new Date("2026-12-19T21:41:00Z") }],
      [{ contactId: "max", channel: "max" }],
      [{ id: "max" }],
      [],
    )

    const result = await reconcileGkamionCustomerContacts({
      workspaceId: "ws-1",
      externalCustomerId: " 8461 ",
      preferContactId: "max",
    })

    expect(result).toEqual({ survivorContactId: "max" })
    expect(mocks.mergeContactInto).not.toHaveBeenCalled()
    expect(mocks.insert).toHaveBeenCalledOnce()
  })

  test("does not merge a card that already belongs to another gKamion customer", async () => {
    queue.push(
      [{ contactId: "smtp" }],
      [{ contactId: "max" }, { contactId: "other" }],
      [
        { contactId: "smtp", externalCustomerId: "8461" },
        { contactId: "other", externalCustomerId: "9999" },
      ],
      [
        { contactId: "max", value: "8461" },
        { contactId: "other", value: "9999" },
      ],
      [
        { id: "smtp", createdAt: new Date("2026-12-19T00:00:00Z") },
        { id: "max", createdAt: new Date("2026-12-19T21:41:00Z") },
      ],
      [
        { contactId: "smtp", channel: "smtp" },
        { contactId: "max", channel: "max" },
      ],
      [{ id: "max" }],
      [{ contactId: "smtp" }],
    )

    await reconcileGkamionCustomerContacts({
      workspaceId: "ws-1",
      externalCustomerId: "8461",
    })

    expect(mocks.mergeContactInto).toHaveBeenCalledExactlyOnceWith({
      workspaceId: "ws-1",
      survivorContactId: "max",
      duplicateContactId: "smtp",
    })
  })

  test("returns null when no card carries the customer id", async () => {
    queue.push([], [])

    await expect(
      reconcileGkamionCustomerContacts({
        workspaceId: "ws-1",
        externalCustomerId: "8461",
      }),
    ).resolves.toBeNull()
    expect(mocks.mergeContactInto).not.toHaveBeenCalled()
  })
})
