import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const taskControlRelations = defineRelationsPart(schema, (r) => ({
  taskRequestModel: {
    task: r.one.taskModel({
      from: r.taskRequestModel.taskId,
      to: r.taskModel.id,
      optional: false,
    }),
  },
  taskNotificationOutboxModel: {
    task: r.one.taskModel({
      from: r.taskNotificationOutboxModel.taskId,
      to: r.taskModel.id,
      optional: false,
    }),
  },
  taskControlGrantModel: {
    member: r.one.workspaceMemberModel({
      from: r.taskControlGrantModel.memberId,
      to: r.workspaceMemberModel.id,
      optional: false,
    }),
  },
  taskControlSettingsModel: {
    workspace: r.one.workspaceModel({
      from: r.taskControlSettingsModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
  },
  taskTokenDelegationModel: {
    token: r.one.workspaceApiTokenModel({
      from: r.taskTokenDelegationModel.tokenId,
      to: r.workspaceApiTokenModel.id,
      optional: false,
    }),
  },
}))
