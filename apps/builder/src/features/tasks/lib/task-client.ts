import type { SessionTask } from "./task-actions"

/** Who to call: the visible contact and the phone of the callback request. */
export const taskClient = (
  task: Pick<SessionTask, "callback" | "targets">,
) => {
  const contact = task.targets.find((target) => target.type === "contact")
  const visibleContact = contact?.hidden ? undefined : contact
  return {
    hidden: Boolean(contact?.hidden),
    contactId: visibleContact?.id ?? null,
    name: visibleContact?.label || null,
    // Never `Contact.phoneNumber`: everyone who sees the task may see this one.
    phone: task.callback?.phoneNumber ?? task.callback?.phoneRaw ?? null,
  }
}
