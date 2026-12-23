CREATE TYPE "taskRequestKind" AS ENUM('review', 'decision');--> statement-breakpoint
CREATE TYPE "taskRequestOutcome" AS ENUM('accepted', 'rework', 'approved', 'declined');--> statement-breakpoint
CREATE TYPE "taskRequestPhase" AS ENUM('waiting', 'clarification', 'resolved');--> statement-breakpoint
CREATE TABLE "TaskControlGrant" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"memberId" bigint NOT NULL,
	"userId" bigint NOT NULL,
	"grantedByUserId" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "TaskControlSettings" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"managerWeek" jsonb NOT NULL,
	"supervisorWeek" jsonb NOT NULL,
	"warningMinutes" integer NOT NULL,
	"responseMinutes" integer NOT NULL,
	CONSTRAINT "TaskControlSettings_limits" CHECK ("warningMinutes" > 0 AND "responseMinutes" > "warningMinutes")
);
--> statement-breakpoint
CREATE TABLE "TaskNotificationOutbox" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"taskId" bigint NOT NULL,
	"eventKey" text NOT NULL,
	"recipientUserId" bigint NOT NULL,
	"kind" text NOT NULL,
	"deliveredAt" timestamp(6) with time zone
);
--> statement-breakpoint
CREATE TABLE "TaskRequest" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"taskId" bigint NOT NULL,
	"kind" "taskRequestKind" NOT NULL,
	"phase" "taskRequestPhase" DEFAULT 'waiting'::"taskRequestPhase" NOT NULL,
	"requesterUserId" bigint NOT NULL,
	"reviewerUserId" bigint NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"waitingSince" timestamp(6) with time zone,
	"elapsedMs" bigint DEFAULT 0 NOT NULL,
	"warningAt" timestamp(6) with time zone,
	"respondBy" timestamp(6) with time zone,
	"overdueNotifiedAt" timestamp(6) with time zone,
	"calendarSnapshot" jsonb NOT NULL,
	"resolvedAt" timestamp(6) with time zone,
	"outcome" "taskRequestOutcome",
	CONSTRAINT "TaskRequest_counters" CHECK ("revision" > 0 AND "elapsedMs" >= 0),
	CONSTRAINT "TaskRequest_clock" CHECK (CASE WHEN "phase" = 'waiting' THEN
    num_nonnulls("waitingSince","warningAt","respondBy") = 3 AND "waitingSince" <= "warningAt" AND "warningAt" <= "respondBy"
    ELSE num_nonnulls("waitingSince","warningAt","respondBy") = 0 END),
	CONSTRAINT "TaskRequest_resolution" CHECK (("phase" = 'resolved') = ("resolvedAt" IS NOT NULL)
    AND ("phase" = 'resolved') = ("outcome" IS NOT NULL)
    AND ("outcome" IS NULL OR ("kind" = 'review') = ("outcome" IN ('accepted','rework'))))
);
--> statement-breakpoint
CREATE TABLE "TaskTokenDelegation" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"tokenId" bigint NOT NULL,
	"memberId" bigint NOT NULL,
	"userId" bigint NOT NULL,
	"grantedByUserId" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "Task" ADD COLUMN "requiresReview" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "Task" ADD COLUMN "executionOverdueMs" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "Task" ADD COLUMN "executionAccountedAt" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "Task" ADD COLUMN "executionHistoryIncomplete" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "Task" ADD COLUMN "needsNewDue" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "Task" ADD CONSTRAINT "Task_workspace_id_key" UNIQUE("workspaceId","id");--> statement-breakpoint
ALTER TABLE "WorkspaceApiToken" ADD CONSTRAINT "WorkspaceApiToken_workspace_id_key" UNIQUE("workspaceId","id");--> statement-breakpoint
CREATE UNIQUE INDEX "TaskControlGrant_user_key" ON "TaskControlGrant" ("workspaceId","userId");--> statement-breakpoint
CREATE UNIQUE INDEX "TaskControlSettings_workspace_key" ON "TaskControlSettings" ("workspaceId");--> statement-breakpoint
CREATE UNIQUE INDEX "TaskNotificationOutbox_delivery_key" ON "TaskNotificationOutbox" ("workspaceId","eventKey","recipientUserId","kind");--> statement-breakpoint
CREATE INDEX "TaskNotificationOutbox_task" ON "TaskNotificationOutbox" ("workspaceId","taskId");--> statement-breakpoint
CREATE INDEX "TaskNotificationOutbox_pending" ON "TaskNotificationOutbox" ("createdAt") WHERE "deliveredAt" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "TaskRequest_one_active" ON "TaskRequest" ("workspaceId","taskId") WHERE "phase" IN ('waiting','clarification');--> statement-breakpoint
CREATE INDEX "TaskRequest_history" ON "TaskRequest" ("workspaceId","taskId","createdAt");--> statement-breakpoint
CREATE INDEX "TaskRequest_reviewer" ON "TaskRequest" ("workspaceId","reviewerUserId","phase","kind");--> statement-breakpoint
CREATE INDEX "TaskRequest_pending" ON "TaskRequest" ("respondBy") WHERE "phase" = 'waiting' AND "overdueNotifiedAt" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "TaskTokenDelegation_token_key" ON "TaskTokenDelegation" ("tokenId");--> statement-breakpoint
ALTER TABLE "TaskControlGrant" ADD CONSTRAINT "TaskControlGrant_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "TaskControlGrant" ADD CONSTRAINT "TaskControlGrant_memberId_WorkspaceMember_id_fkey" FOREIGN KEY ("memberId") REFERENCES "WorkspaceMember"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "TaskControlSettings" ADD CONSTRAINT "TaskControlSettings_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "TaskNotificationOutbox" ADD CONSTRAINT "TaskNotificationOutbox_task_fk" FOREIGN KEY ("workspaceId","taskId") REFERENCES "Task"("workspaceId","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "TaskRequest" ADD CONSTRAINT "TaskRequest_task_fk" FOREIGN KEY ("workspaceId","taskId") REFERENCES "Task"("workspaceId","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "TaskTokenDelegation" ADD CONSTRAINT "TaskTokenDelegation_token_fk" FOREIGN KEY ("workspaceId","tokenId") REFERENCES "WorkspaceApiToken"("workspaceId","id") ON DELETE CASCADE;