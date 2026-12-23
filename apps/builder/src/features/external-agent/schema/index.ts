import {
  conversationHandoverCategories,
  EXTERNAL_AGENT_MAX_RUN_MINUTES_LIMIT,
  externalAgentCheckStatuses,
  externalAgentProviders,
} from "@chatbotx.io/database/partials"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"

export const BASE_URL_MAX_LENGTH = 2048
export const PROGRESS_MESSAGE_MAX_LENGTH = 500
export const RESUME_AFTER_HOURS_MIN = 1
export const RESUME_AFTER_HOURS_MAX = 720
export const MAX_RUN_MINUTES_MIN = 1
export const BOT_NAME_MAX_LENGTH = 40
const REASON_MAX_LENGTH = 500

export const externalAgentOutputSchema = z.object({
  enabled: z
    .boolean()
    .describe("Whether the external agent answers chats in its inboxes."),
  provider: externalAgentProviders.describe(
    "Agent provider. Only `hermes` is supported.",
  ),
  baseUrl: z.string().describe("Base URL of the Hermes agent server."),
  hasApiKey: z
    .boolean()
    .describe(
      "Whether an API key is stored. The key is write-only and is never returned.",
    ),
  inboxIds: z
    .array(z.string())
    .describe(
      "Ids of the inboxes where the agent answers. Get them from `inboxes.list`.",
    ),
  resumeAfterHours: z
    .number()
    .int()
    .nullable()
    .describe(
      "Hours after which a conversation paused by a manager reply or an agent failure resumes the bot automatically, or null when it never resumes automatically. A handover by the agent never resumes automatically.",
    ),
  maxRunMinutes: z
    .number()
    .int()
    .describe("Longest a single agent run may take, in minutes."),
  progressMessage: z
    .string()
    .describe("Message sent to the customer while the agent is still working."),
  botName: z
    .string()
    .nullable()
    .describe(
      "Agent name used in the client-facing signature (`Name: text`) when `signMessages` is on, or null when no name is set.",
    ),
  signMessages: z
    .boolean()
    .describe(
      "Whether replies sent to the client are prefixed with the sender's name: `botName` for agent replies, the manager's profile name for manager replies.",
    ),
  announceManager: z
    .boolean()
    .describe(
      "Whether the client gets a one-time notice naming the manager after a handover, when a manager is assigned to the conversation or sends the first reply.",
    ),
  lastCheckedAt: z
    .date()
    .nullable()
    .describe("When the last connection check ran, or null if never checked."),
  lastCheckStatus: externalAgentCheckStatuses
    .nullable()
    .describe("Result of the last connection check, or null if never checked."),
  lastCheckError: z
    .string()
    .nullable()
    .describe("Error of the last failed connection check, or null."),
})

export const updateExternalAgentInputSchema = z.object({
  enabled: z
    .boolean()
    .optional()
    .describe("Turn the external agent on or off."),
  baseUrl: z
    .string()
    .max(BASE_URL_MAX_LENGTH)
    .optional()
    .describe(
      "http or https base URL of the Hermes agent server, without credentials.",
    ),
  apiKey: z
    .string()
    .optional()
    .describe(
      "API key of the Hermes agent. Write-only: send it to store or replace the key. Leave it out or send a blank value to keep the stored key. Never returned.",
    ),
  inboxIds: z
    .array(zodBigintAsString())
    .optional()
    .describe(
      "Inboxes where the agent answers, replacing the previous list. Send an empty array to stop answering in every inbox. Get inbox ids from `inboxes.list`.",
    ),
  resumeAfterHours: z
    .number()
    .int()
    .min(RESUME_AFTER_HOURS_MIN)
    .max(RESUME_AFTER_HOURS_MAX)
    .nullable()
    .optional()
    .describe(
      `Hours after which a conversation paused by a manager reply or an agent failure resumes the bot automatically, from ${RESUME_AFTER_HOURS_MIN} to ${RESUME_AFTER_HOURS_MAX}; null turns automatic resume off. A handover by the agent never resumes automatically.`,
    ),
  maxRunMinutes: z
    .number()
    .int()
    .min(MAX_RUN_MINUTES_MIN)
    .max(EXTERNAL_AGENT_MAX_RUN_MINUTES_LIMIT)
    .optional()
    .describe(
      `Longest a single agent run may take, in minutes, from ${MAX_RUN_MINUTES_MIN} to ${EXTERNAL_AGENT_MAX_RUN_MINUTES_LIMIT}.`,
    ),
  progressMessage: z
    .string()
    .trim()
    .max(PROGRESS_MESSAGE_MAX_LENGTH)
    .optional()
    .describe(
      "Message sent once to the customer when the agent has been silent for 90 seconds during a run. An empty string turns it off.",
    ),
  botName: z
    .string()
    .trim()
    .max(BOT_NAME_MAX_LENGTH)
    .nullable()
    .optional()
    .describe(
      `Agent name used in the client-facing signature, up to ${BOT_NAME_MAX_LENGTH} characters, e.g. "Support Bot" gives "Support Bot: text". Send an empty string or null to clear it. Used only when \`signMessages\` is on.`,
    ),
  signMessages: z
    .boolean()
    .optional()
    .describe(
      "Prefix replies sent to the client with the sender's name: `botName` for agent replies, the manager's profile name for manager replies. Flow messages and messages sent through the public API are not prefixed.",
    ),
  announceManager: z
    .boolean()
    .optional()
    .describe(
      'After a handover, send the client one notice naming the manager ("Вам отвечает менеджер <name>"), when a manager is assigned to the conversation or sends the first reply. Sent once per handover.',
    ),
})

export const externalAgentTestOutputSchema = z.object({
  status: externalAgentCheckStatuses.describe(
    "`ok` when the agent passed its health check, `error` otherwise.",
  ),
  error: z
    .string()
    .nullable()
    .describe("Why the health check failed, or null when it passed."),
  checkedAt: z.date().describe("When the health check ran."),
})

export const externalAgentHandoverInputSchema = z.object({
  conversationId: zodBigintAsString().describe(
    "Conversation to hand over. Get it from `conversations.list`, or from the run context the platform sent to the agent.",
  ),
  reason: z
    .string()
    .min(1)
    .max(REASON_MAX_LENGTH)
    .describe(
      "Why the conversation goes to a human manager. Saved as a note in the conversation.",
    ),
  category: conversationHandoverCategories
    .optional()
    .describe(
      "Category of the handover, shown to managers in the conversation list. Pick the one that fits best. Values: `urgent` (urgent, needs a manager now), `return` (the customer wants to return or refund an item), `payment` (a payment problem or question), `orderStatus` (asks where the order is or about its status), `delivery` (a delivery problem or question), `priceAndTerm` (asks about the price, discounts or terms), `other` (anything else). Defaults to `other`.",
    ),
})

export const externalAgentHandoverOutputSchema = z.object({
  conversationId: z.string().describe("Id of the handed-over conversation."),
  botEnabled: z
    .literal(false)
    .describe("Always `false`: the bot is paused for this conversation."),
})

export const managerCallbackTones = z.enum([
  "calm",
  "tense",
  "irritated",
  "angry",
  "unclear",
])
export const managerCallbackImportance = z.enum([
  "low",
  "normal",
  "high",
  "urgent",
])
export const managerCallbackStatuses = z.enum([
  "queued",
  "alreadyQueued",
  "phoneRequired",
  "phoneNotAllowed",
  "blocked",
  "notConfigured",
  "unavailable",
])

const PURPOSE_MAX_LENGTH = 120
const ADVICE_MAX_LENGTH = 160
const PHONE_MAX_LENGTH = 32

export const managerCallbackInputSchema = z.object({
  conversationId: zodBigintAsString().describe(
    "Conversation where the client asked for a callback. Get it from `conversations.list`, or from the run context the platform sent to the agent.",
  ),
  purpose: z
    .string()
    .trim()
    .min(1)
    .max(PURPOSE_MAX_LENGTH)
    .describe(
      "Why the client asked to be called back, up to 120 characters. Spoken to the manager.",
    ),
  clientTone: managerCallbackTones.describe(
    "How the client sounded: `calm`, `tense`, `irritated`, `angry`, or `unclear`.",
  ),
  importance: managerCallbackImportance.describe(
    "How urgent the callback is: `low`, `normal`, `high`, or `urgent`.",
  ),
  advice: z
    .string()
    .trim()
    .min(1)
    .max(ADVICE_MAX_LENGTH)
    .describe(
      "Short advice for the manager, up to 160 characters. Spoken before the client is dialled.",
    ),
  phone: z
    .string()
    .trim()
    .min(1)
    .max(PHONE_MAX_LENGTH)
    .optional()
    .describe(
      "Optional Russian phone number if the client named a different one. Must be the contact card number or a number from an incoming message in this conversation.",
    ),
})

export const managerCallbackOutputSchema = z.object({
  status: managerCallbackStatuses.describe(
    "`queued` when a new callback was stored, `alreadyQueued` when one was already waiting, otherwise why the request was refused.",
  ),
  conversationId: z.string().describe("Id of the conversation."),
  openNow: z
    .boolean()
    .nullable()
    .describe(
      "Whether the pickup point is open now, as computed by the callback queue. Null when the request was not queued.",
    ),
  callFrom: z
    .string()
    .nullable()
    .describe(
      "ISO start of the window when the manager will call, or null when the request was not queued.",
    ),
  callUntil: z
    .string()
    .nullable()
    .describe(
      "ISO end of the window when the manager will call, or null when the request was not queued.",
    ),
  clientMessage: z
    .string()
    .nullable()
    .describe(
      "Ready client-facing sentence with the day and hours of the callback. Repeat it unchanged. Null when the request was not queued.",
    ),
})

