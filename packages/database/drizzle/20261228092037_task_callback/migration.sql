CREATE TABLE "TaskCallback" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"taskId" bigint NOT NULL,
	"externalRequestId" text NOT NULL,
	"phoneRaw" text NOT NULL,
	"phoneNumber" text,
	"reason" text NOT NULL,
	"requestType" text NOT NULL,
	"requestedAt" timestamp(6) with time zone NOT NULL,
	"attempts" integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "TaskCallback_taskId_key" ON "TaskCallback" ("taskId");--> statement-breakpoint
CREATE UNIQUE INDEX "TaskCallback_workspaceId_externalRequestId_key" ON "TaskCallback" ("workspaceId","externalRequestId");--> statement-breakpoint
CREATE INDEX "TaskCallback_workspaceId_phoneNumber_idx" ON "TaskCallback" ("workspaceId","phoneNumber");--> statement-breakpoint
ALTER TABLE "TaskCallback" ADD CONSTRAINT "TaskCallback_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "TaskCallback" ADD CONSTRAINT "TaskCallback_taskId_Task_id_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE CASCADE ON UPDATE CASCADE;