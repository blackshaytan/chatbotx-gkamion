/** A real session or a server-resolved delegation, never a request body. */
export type TaskPrincipal = {
  workspaceId: string
  userId: string
  tokenId: string | null
  support: boolean
}

/** Who performs a task or feed action. API tokens and flows act with workspace authority. */
export type TaskActor =
  | {
      kind: "user"
      userId: string
      isOwner: boolean
      /** Workspace `superAdmin` permission, including a platform support session. */
      isWorkspaceAdmin?: boolean
      /** Present when a bound workspace token acts as this member. */
      tokenId?: string
    }
  | { kind: "api"; label: string; tokenId?: string }
  | { kind: "flow"; label: string }

export const actorUserId = (actor: TaskActor): string | null =>
  actor.kind === "user" ? actor.userId : null

export const actorLabel = (actor: TaskActor): string | null =>
  actor.kind === "user" ? null : actor.label

export const actorTokenId = (actor: TaskActor): string | undefined =>
  actor.kind === "flow" ? undefined : actor.tokenId
