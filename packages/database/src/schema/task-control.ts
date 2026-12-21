import { sql } from "drizzle-orm"
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import {
  requestKinds,
  requestOutcomes,
  requestPhases,
  type TaskCalendarSnapshot,
  type TaskWeek,
} from "../partials/task-control"
import { taskModel } from "./task"
import { workspaceModel } from "./workspace"
import { workspaceApiTokenModel } from "./workspace-api-token"
import { workspaceMemberModel } from "./workspace-member"

export const taskRequestKind = pgEnum("taskRequestKind", requestKinds.options)
export const taskRequestPhase = pgEnum(
  "taskRequestPhase",
  requestPhases.options,
)
export const taskRequestOutcome = pgEnum(
  "taskRequestOutcome",
  requestOutcomes.options,
)

const workspaceId = () =>
  bigintAsString()
    .notNull()
    .references(() => workspaceModel.id, {
      onDelete: "cascade",
      onUpdate: "cascade",
    })

export const taskControlGrantModel = pgTable(
  "TaskControlGrant",
  {
    ...sharedColumns,
    workspaceId: workspaceId(),
    memberId: bigintAsString()
      .notNull()
      .references(() => workspaceMemberModel.id, { onDelete: "cascade" }),
    userId: bigintAsString().notNull(),
    grantedByUserId: bigintAsString().notNull(),
  },
  (t) => [uniqueIndex("TaskControlGrant_user_key").on(t.workspaceId, t.userId)],
)

export const taskTokenDelegationModel = pgTable(
  "TaskTokenDelegation",
  {
    ...sharedColumns,
    workspaceId: bigintAsString().notNull(),
    tokenId: bigintAsString().notNull(),
    // Keep the binding even if membership disappears: never fall back to an
    // unrestricted token. Rejoining creates a different membership id.
    memberId: bigintAsString().notNull(),
    userId: bigintAsString().notNull(),
    grantedByUserId: bigintAsString().notNull(),
  },
  (t) => [
    uniqueIndex("TaskTokenDelegation_token_key").on(t.tokenId),
    foreignKey({
      name: "TaskTokenDelegation_token_fk",
      columns: [t.workspaceId, t.tokenId],
      foreignColumns: [
        workspaceApiTokenModel.workspaceId,
        workspaceApiTokenModel.id,
      ],
    }).onDelete("cascade"),
  ],
)

export const taskControlSettingsModel = pgTable(
  "TaskControlSettings",
  {
    ...sharedColumns,
    workspaceId: workspaceId(),
    managerWeek: jsonb().$type<TaskWeek>().notNull(),
    supervisorWeek: jsonb().$type<TaskWeek>().notNull(),
    warningMinutes: integer().notNull(),
    responseMinutes: integer().notNull(),
  },
  (t) => [
    uniqueIndex("TaskControlSettings_workspace_key").on(t.workspaceId),
    check(
      "TaskControlSettings_limits",
      sql`"warningMinutes" > 0 AND "responseMinutes" > "warningMinutes"`,
    ),
  ],
)

export const taskRequestModel = pgTable(
  "TaskRequest",
  {
    ...sharedColumns,
    workspaceId: bigintAsString().notNull(),
    taskId: bigintAsString().notNull(),
    kind: taskRequestKind().notNull(),
    phase: taskRequestPhase().notNull().default("waiting"),
    // Historical identities survive account deletion.
    requesterUserId: bigintAsString().notNull(),
    reviewerUserId: bigintAsString().notNull(),
    revision: integer().notNull().default(1),
    waitingSince: timestamp(timestampConfig),
    elapsedMs: bigint({ mode: "number" }).notNull().default(0),
    warningAt: timestamp(timestampConfig),
    respondBy: timestamp(timestampConfig),
    overdueNotifiedAt: timestamp(timestampConfig),
    calendarSnapshot: jsonb().$type<TaskCalendarSnapshot>().notNull(),
    resolvedAt: timestamp(timestampConfig),
    outcome: taskRequestOutcome(),
  },
  (t) => [
    foreignKey({
      name: "TaskRequest_task_fk",
      columns: [t.workspaceId, t.taskId],
      foreignColumns: [taskModel.workspaceId, taskModel.id],
    }).onDelete("cascade"),
    uniqueIndex("TaskRequest_one_active")
      .on(t.workspaceId, t.taskId)
      .where(sql`"phase" IN ('waiting','clarification')`),
    index("TaskRequest_history").on(t.workspaceId, t.taskId, t.createdAt),
    index("TaskRequest_reviewer").on(
      t.workspaceId,
      t.reviewerUserId,
      t.phase,
      t.kind,
    ),
    index("TaskRequest_pending")
      .on(t.respondBy)
      .where(sql`"phase" = 'waiting' AND "overdueNotifiedAt" IS NULL`),
    check("TaskRequest_counters", sql`"revision" > 0 AND "elapsedMs" >= 0`),
    check(
      "TaskRequest_clock",
      sql`CASE WHEN "phase" = 'waiting' THEN
    num_nonnulls("waitingSince","warningAt","respondBy") = 3 AND "waitingSince" <= "warningAt" AND "warningAt" <= "respondBy"
    ELSE num_nonnulls("waitingSince","warningAt","respondBy") = 0 END`,
    ),
    check(
      "TaskRequest_resolution",
      sql`("phase" = 'resolved') = ("resolvedAt" IS NOT NULL)
    AND ("phase" = 'resolved') = ("outcome" IS NOT NULL)
    AND ("outcome" IS NULL OR ("kind" = 'review') = ("outcome" IN ('accepted','rework')))`,
    ),
  ],
)

export const taskNotificationOutboxModel = pgTable(
  "TaskNotificationOutbox",
  {
    ...sharedColumns,
    workspaceId: bigintAsString().notNull(),
    taskId: bigintAsString().notNull(),
    eventKey: text().notNull(),
    recipientUserId: bigintAsString().notNull(),
    kind: text().notNull(),
    deliveredAt: timestamp(timestampConfig),
  },
  (t) => [
    foreignKey({
      name: "TaskNotificationOutbox_task_fk",
      columns: [t.workspaceId, t.taskId],
      foreignColumns: [taskModel.workspaceId, taskModel.id],
    }).onDelete("cascade"),
    uniqueIndex("TaskNotificationOutbox_delivery_key").on(
      t.workspaceId,
      t.eventKey,
      t.recipientUserId,
      t.kind,
    ),
    index("TaskNotificationOutbox_task").on(t.workspaceId, t.taskId),
    index("TaskNotificationOutbox_pending")
      .on(t.createdAt)
      .where(sql`"deliveredAt" IS NULL`),
  ],
)
