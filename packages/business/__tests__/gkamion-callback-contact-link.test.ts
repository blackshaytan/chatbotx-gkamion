import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  search: vi.fn(),
  adminGet: vi.fn(),
  findById: vi.fn(),
  findByIdOrFail: vi.fn(),
  update: vi.fn(),
  listFields: vi.fn(),
  listIdentities: vi.fn(),
  findIdentity: vi.fn(),
  listFieldHolders: vi.fn(),
  insertIdentity: vi.fn(),
  reconcile: vi.fn(),
  warn: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", () => ({
  and: vi.fn(),
  eq: vi.fn(),
  lte: vi.fn(),
  db: { insert: () => ({ values: mocks.insertIdentity }) },
  toLoggableDatabaseError: (error: unknown) => error,
}))
vi.mock("@chatbotx.io/database/schema", () => ({
  contactModel: {},
  externalCustomerIdentityModel: {},
  externalOrderEventModel: {},
  externalOrderModel: {},
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  contactCustomFieldRepository: {
    listContactIdsByFieldValue: mocks.listFieldHolders,
  },
  findExternalCustomerIdentity: mocks.findIdentity,
  listExternalCustomerIdentitiesForContact: mocks.listIdentities,
}))
vi.mock("@chatbotx.io/events", () => ({ emitContactCreated: vi.fn() }))
vi.mock("@chatbotx.io/redis", () => ({
  invalidateCacheByTags: vi.fn(),
  distributedLock: {
    runExclusive: async ({ fn }: { fn: () => Promise<unknown> }) => await fn(),
  },
}))
vi.mock("@chatbotx.io/logger", () => ({
  getChildLogger: () => ({ warn: mocks.warn, error: vi.fn(), info: vi.fn() }),
}))
vi.mock("../src/audit/dispatcher", () => ({ dispatchAuditRecord: vi.fn() }))
vi.mock("../src/logger", () => ({ logger: { warn: vi.fn() } }))
vi.mock("../src/contact/gkamion-customer-link", () => ({
  GKAMION_CUSTOMER_ID_FIELD: "gkamion_customer_id",
  reconcileGkamionCustomerContacts: mocks.reconcile,
}))
vi.mock("../src/contact/service", () => ({
  contactService: {
    findById: mocks.findById,
    findByIdOrFail: mocks.findByIdOrFail,
    update: mocks.update,
  },
}))
vi.mock("../src/contact-custom-field/service", () => ({
  contactCustomFieldService: { listWithDefinitions: mocks.listFields },
}))
vi.mock("../src/quota-enforcement/service", () => ({
  quotaEnforcementService: {},
}))
vi.mock("../src/workspace/service", () => ({ workspaceService: {} }))
vi.mock("../src/external-crm/start-order-notifications", () => ({
  orderNotificationSubject: vi.fn(),
  startOrderNotificationFlows: vi.fn(),
}))
vi.mock("../src/gkamion/search", () => ({ searchCustomers: mocks.search }))
vi.mock("../src/gkamion/requests", () => ({ gkamionAdminGet: mocks.adminGet }))

const { linkGkamionCustomerByPhone } = await import(
  "../src/gkamion/contact-link"
)

const PHONE = "+70000000001"
const customer = {
  id: 27,
  name: "Иван",
  family_name: "Тестов",
  contact: { cell_phone: "8 000 000-00-01" },
}

const link = () =>
  linkGkamionCustomerByPhone({ workspaceId: "ws-1", contactId: "c-1" })

const expectUntouched = () => {
  expect(mocks.update).not.toHaveBeenCalled()
  expect(mocks.insertIdentity).not.toHaveBeenCalled()
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv("GKAMION_BASE_URL", "https://admin.example.test/api/v3")
  vi.stubEnv("GKAMION_USERNAME", "user")
  vi.stubEnv("GKAMION_PASSWORD", "password")
  const contact = {
    id: "c-1",
    phoneNumber: PHONE,
    firstName: null,
    lastName: null,
  }
  mocks.findById.mockResolvedValue(contact)
  mocks.findByIdOrFail.mockResolvedValue(contact)
  mocks.listFields.mockResolvedValue([])
  mocks.listIdentities.mockResolvedValue([])
  mocks.listFieldHolders.mockResolvedValue([])
  mocks.search.mockResolvedValue([customer])
  mocks.adminGet.mockResolvedValue({ customer })
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("linkGkamionCustomerByPhone", () => {
  test("links the only customer and fills empty names", async () => {
    await expect(link()).resolves.toBe("linked")

    expect(mocks.update).toHaveBeenCalledWith(
      { workspaceId: "ws-1", id: "c-1" },
      { firstName: "Иван", lastName: "Тестов" },
    )
    expect(mocks.insertIdentity).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      provider: "gkamion",
      externalCustomerId: "27",
      contactId: "c-1",
    })
    expect(mocks.reconcile).not.toHaveBeenCalled()
  })

  test("keeps a filled name", async () => {
    mocks.findByIdOrFail.mockResolvedValue({
      id: "c-1",
      firstName: "Своё",
      lastName: null,
    })

    await link()

    expect(mocks.update).toHaveBeenCalledWith(
      { workspaceId: "ws-1", id: "c-1" },
      { lastName: "Тестов" },
    )
  })

  test.each([
    { holder: "identity" },
    { holder: "custom field" },
  ])("changes nothing when another contact holds the customer by $holder", async ({
    holder,
  }) => {
    if (holder === "identity") {
      mocks.findIdentity.mockResolvedValue({ contactId: "c-2" })
    } else {
      mocks.listFieldHolders.mockResolvedValue(["c-2"])
    }

    await expect(link()).resolves.toBe("customer_claimed")

    expectUntouched()
    expect(mocks.reconcile).not.toHaveBeenCalled()
    expect(JSON.stringify(mocks.warn.mock.calls)).not.toContain("70000000001")
  })

  test.each([
    { source: "identity" },
    { source: "custom field" },
  ])("leaves a contact already linked by $source", async ({ source }) => {
    if (source === "identity") {
      mocks.listIdentities.mockResolvedValue([{ externalCustomerId: "5" }])
    } else {
      mocks.listFields.mockResolvedValue([
        { name: "gkamion_customer_id", value: "5" },
      ])
    }

    await expect(link()).resolves.toBe("contact_already_linked")

    expect(mocks.search).not.toHaveBeenCalled()
    expectUntouched()
  })

  test.each([
    { found: [] },
    { found: [customer, { ...customer, id: 28 }] },
  ])("leaves the contact for $found.length customers", async ({ found }) => {
    mocks.search.mockResolvedValue(found)

    await expect(link()).resolves.toBe("no_unique_customer")

    expectUntouched()
  })

  test("does nothing when gKamion is not configured", async () => {
    vi.stubEnv("GKAMION_BASE_URL", "")

    await expect(link()).resolves.toBe("not_configured")

    expect(mocks.findById).not.toHaveBeenCalled()
  })

  test("throws when gKamion is unavailable so the job retries", async () => {
    mocks.search.mockRejectedValue(new Error("HTTP 503"))

    await expect(link()).rejects.toThrow("HTTP 503")
    expectUntouched()
  })

  test("does not quote a broken response body", async () => {
    mocks.search.mockRejectedValue(new SyntaxError(`bad json ${PHONE}`))

    await expect(link()).rejects.toThrow("gKamion returned invalid JSON")
  })
})
