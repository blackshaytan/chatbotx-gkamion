export type ControlScope =
  | { assigneeTeamId: string }
  | { assigneeUserId: string }

export const controlLink = (metric: string, scope?: ControlScope) =>
  new URLSearchParams({
    view: "control",
    metric,
    page: "1",
    ...scope,
  }).toString()
