export const isResponseDue = (
  phase: string,
  due: Date | null,
  sent: Date | null,
  now: Date,
) => phase === "waiting" && due !== null && due <= now && sent === null
