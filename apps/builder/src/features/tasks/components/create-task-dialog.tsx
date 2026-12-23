"use client"

import type { TaskPriority } from "@chatbotx.io/database/partials"
import { ComboboxField } from "@chatbotx.io/ui/components/form/combobox-field"
import { DateTimePickerField } from "@chatbotx.io/ui/components/form/date-picker-field"
import { InputField } from "@chatbotx.io/ui/components/form/input-field"
import { MultiSelectField } from "@chatbotx.io/ui/components/form/multi-select-field"
import { SelectField } from "@chatbotx.io/ui/components/form/select-field"
import { TextareaField } from "@chatbotx.io/ui/components/form/textarea-field"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@chatbotx.io/ui/components/ui/alert-dialog"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  type DialogChangeEventDetails,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Form } from "@chatbotx.io/ui/components/ui/form"
import { zodResolver } from "@hookform/resolvers/zod"
import { useMutation } from "@tanstack/react-query"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { type ReactElement, useEffect, useMemo, useRef, useState } from "react"
import { useForm, useWatch } from "react-hook-form"
import { toast } from "sonner"
import { z } from "zod"
import {
  useContactAssigneeMultiSelectOptions,
  useContactAssigneeOptions,
} from "@/features/users/provider/user-hook"
import { authClient } from "@/lib/auth/auth-client"
import { orpc } from "@/lib/orpc/query"
import { useInvalidateTasks } from "../hooks/use-invalidate-tasks"
import { extractApiErrorMessage } from "../lib/extract-api-error-message"
import {
  REMINDER_PRESETS,
  type ReminderPreset,
  remindAtFromPreset,
} from "../lib/reminder-presets"
import { parseTaskAssigneeValue } from "../lib/task-assignee"
import type { taskPublicResource } from "../schema/public"
import { TaskDeadlinePresets } from "./task-deadline-presets"

type CreateTaskDialogProps = {
  workspaceId: string
  defaultTargets?: {
    contactId?: string
    contactLabel?: string
    conversationId?: string
    messageId?: string
  }
  defaultDescription?: string
  descriptionHint?: string
  open?: boolean
  onOpenChange?: (open: boolean) => void
  trigger?: ReactElement
  onCreated?: (task: z.infer<typeof taskPublicResource>) => void
}

type CreateTaskFormValues = {
  title: string
  description: string
  assignee: string
  watcherValues: string[]
  dueAt?: string
  remindAt?: string
  priority: TaskPriority
}

const defaultFormValues: CreateTaskFormValues = {
  title: "",
  description: "",
  assignee: "",
  watcherValues: [],
  dueAt: undefined,
  remindAt: undefined,
  priority: "normal",
}

const priorityLabelKeyByPriority = {
  low: "priority.low",
  normal: "priority.normal",
  high: "priority.high",
  urgent: "priority.urgent",
} as const satisfies Record<TaskPriority, string>

const reminderLabelKeyByPreset = {
  min15: "reminder.min15",
  hour1: "reminder.hour1",
  day1: "reminder.day1",
} as const satisfies Record<ReminderPreset, string>

const taskAssigneePattern = /^[ut]_.+/

const dismissReasons = new Set(["outside-press", "escape-key", "close-press"])

const toDate = (value: string | undefined) => {
  if (!value) {
    return
  }

  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? undefined : date
}

export const CreateTaskDialog = ({
  workspaceId,
  defaultTargets,
  defaultDescription,
  descriptionHint,
  open: openProp,
  onOpenChange,
  trigger,
  onCreated,
}: CreateTaskDialogProps) => {
  const t = useTranslations("tasks")
  const commonT = useTranslations()
  const [internalOpen, setInternalOpen] = useState(false)
  const [confirmClose, setConfirmClose] = useState(false)
  const { data: session } = authClient.useSession()
  const isControlled = openProp !== undefined
  const open = isControlled ? openProp : internalOpen
  const wasOpenRef = useRef(false)
  const setOpen = (nextOpen: boolean) => {
    if (!isControlled) {
      setInternalOpen(nextOpen)
    }
    onOpenChange?.(nextOpen)
  }
  const assigneeOptions = useContactAssigneeOptions({ enabled: open })
  const assigneeMultiSelectOptions = useContactAssigneeMultiSelectOptions({
    enabled: open,
  })
  const invalidateTasks = useInvalidateTasks()
  const initialValues = useMemo(
    () => ({
      ...defaultFormValues,
      description: defaultDescription ?? "",
    }),
    [defaultDescription],
  )
  const createTaskFormSchema = useMemo(
    () =>
      z.object({
        title: z.string().trim().min(1, t("validation.titleRequired")),
        description: z.string().trim(),
        assignee: z
          .string()
          .regex(taskAssigneePattern, t("validation.assigneeRequired")),
        watcherValues: z.array(z.string()),
        dueAt: z.string().optional(),
        remindAt: z.string().optional(),
        priority: z.enum(["low", "normal", "high", "urgent"]),
      }),
    [t],
  )
  const form = useForm<CreateTaskFormValues>({
    defaultValues: initialValues,
    resolver: zodResolver(createTaskFormSchema),
  })
  const dueAt = useWatch({ control: form.control, name: "dueAt" })
  const reminder = useWatch({ control: form.control, name: "remindAt" })
  const previousDue = useRef<string | undefined>(undefined)

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      form.reset(initialValues)
      previousDue.current = undefined
    }
    wasOpenRef.current = open
  }, [form, initialValues, open])

  useEffect(() => {
    if (
      !(open && session) ||
      form.getValues("assignee") ||
      form.getFieldState("assignee").isDirty
    ) {
      return
    }
    const value = `u_${session.user.id}`
    if (
      assigneeMultiSelectOptions.some((group) =>
        group.options.some((option) => option.value === value),
      )
    ) {
      form.setValue("assignee", value)
    }
  }, [assigneeMultiSelectOptions, form, open, session])

  useEffect(() => {
    const old = toDate(previousDue.current)
    previousDue.current = dueAt
    const oldReminder = toDate(form.getValues("remindAt"))
    if (!(old && oldReminder)) {
      return
    }
    const next = toDate(dueAt)
    const shifted = next
      ? new Date(next.getTime() - (old.getTime() - oldReminder.getTime()))
      : undefined
    form.setValue("remindAt", shifted?.toISOString(), { shouldDirty: true })
  }, [dueAt, form])

  const watcherOptions = useMemo(
    () =>
      assigneeMultiSelectOptions
        .map((group) => ({
          ...group,
          options: group.options.filter((option) =>
            option.value.startsWith("u_"),
          ),
        }))
        .filter((group) => group.options.length > 0),
    [assigneeMultiSelectOptions],
  )

  const createTaskMutation = useMutation(
    orpc.tasksAPI.create.mutationOptions({
      onError: (error) => {
        toast.error(
          extractApiErrorMessage(error, commonT("messages.unknownError")),
        )
      },
      onSuccess: async (task) => {
        toast.success(t("toasts.created"))
        await invalidateTasks()
        onCreated?.(task)
        setOpen(false)
      },
    }),
  )

  const handleOpenChange = (
    nextOpen: boolean,
    eventDetails: DialogChangeEventDetails,
  ) => {
    if (
      !nextOpen &&
      (createTaskMutation.isPending || dismissReasons.has(eventDetails.reason))
    ) {
      eventDetails.cancel()
      if (!createTaskMutation.isPending) {
        setConfirmClose(true)
      }
      return
    }
    setConfirmClose(false)
    setOpen(nextOpen)
  }

  const handleConfirmClose = () => {
    setConfirmClose(false)
    setOpen(false)
  }

  const handleReminderPreset = (preset: ReminderPreset) => {
    const dueDate = toDate(form.getValues("dueAt"))

    if (!dueDate) {
      return
    }

    form.setValue(
      "remindAt",
      remindAtFromPreset(dueDate, preset).toISOString(),
      {
        shouldDirty: true,
        shouldValidate: true,
      },
    )
  }

  const handleClearDueAt = () => {
    form.setValue("dueAt", undefined, {
      shouldDirty: true,
      shouldValidate: true,
    })
  }

  const handleClearRemindAt = () => {
    form.setValue("remindAt", undefined, {
      shouldDirty: true,
      shouldValidate: true,
    })
  }

  const handleSubmit = (values: CreateTaskFormValues) => {
    const dueAt = toDate(values.dueAt)
    const remindAt = toDate(values.remindAt)

    createTaskMutation.mutate({
      ...parseTaskAssigneeValue(values.assignee),
      contactId: defaultTargets?.contactId,
      conversationId: defaultTargets?.conversationId,
      messageId: defaultTargets?.messageId,
      description: values.description || null,
      dueAt,
      priority: values.priority,
      remindAt,
      title: values.title,
      watcherUserIds: values.watcherValues
        .filter((value) => value.startsWith("u_"))
        .map((value) => value.slice(2)),
      workspaceId,
    })
  }

  const dueDate = toDate(dueAt)
  const reminderDate = toDate(reminder)
  const reminderPast = Boolean(
    reminderDate && reminderDate.getTime() <= Date.now(),
  )
  const reminderLate = Boolean(
    reminderDate && dueDate && reminderDate > dueDate,
  )

  return (
    <>
      <Dialog onOpenChange={handleOpenChange} open={open}>
        {isControlled ? null : (
          <DialogTrigger
            render={
              trigger ?? <Button type="button">{t("actions.create")}</Button>
            }
          />
        )}
        <DialogContent className="max-h-[85dvh] max-w-lg overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t("actions.create")}</DialogTitle>
            <DialogDescription className="sr-only">
              {t("actions.create")}
            </DialogDescription>
          </DialogHeader>
          <Form {...form}>
            <form
              className="flex flex-col gap-4"
              onSubmit={form.handleSubmit(handleSubmit)}
            >
              {defaultTargets?.contactLabel ? (
                <p className="text-muted-foreground text-sm">
                  {t("contactLabel", { name: defaultTargets.contactLabel })}
                </p>
              ) : null}
              <InputField label={t("fields.title")} name="title" required />
              {descriptionHint ? (
                <p className="text-muted-foreground text-sm">
                  {descriptionHint}
                </p>
              ) : null}
              <ComboboxField
                emptyText={t("empty")}
                label={t("fields.assignee")}
                name="assignee"
                options={assigneeOptions}
                placeholder={t("fields.assignee")}
                required
              />
              <DateTimePickerField
                label={t("fields.dueAt")}
                name="dueAt"
                saveFormat="iso"
              />
              <TaskDeadlinePresets
                onChange={(date) =>
                  form.setValue("dueAt", date.toISOString(), {
                    shouldDirty: true,
                  })
                }
              />
              {dueDate && (
                <Button
                  onClick={handleClearDueAt}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  {t("due.none")}
                </Button>
              )}
              <details
                className="space-y-3"
                open={Boolean(defaultDescription || descriptionHint)}
              >
                <summary className="cursor-pointer text-sm">
                  {t("workflow.details")}
                </summary>
                <TextareaField
                  label={t("fields.description")}
                  name="description"
                />
                <MultiSelectField
                  label={t("fields.watchers")}
                  name="watcherValues"
                  options={watcherOptions}
                  placeholder={t("fields.watchers")}
                />
                {dueDate ? (
                  <div className="flex flex-wrap gap-2">
                    {REMINDER_PRESETS.map((preset) => (
                      <Button
                        key={preset}
                        onClick={() => handleReminderPreset(preset)}
                        size="sm"
                        type="button"
                        variant="outline"
                      >
                        {t(reminderLabelKeyByPreset[preset])}
                      </Button>
                    ))}
                  </div>
                ) : null}
                <DateTimePickerField
                  label={t("fields.remindAt")}
                  name="remindAt"
                  saveFormat="iso"
                />
                <Button
                  onClick={handleClearRemindAt}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  {commonT("actions.clear")}
                </Button>
                <SelectField
                  label={t("fields.priority")}
                  name="priority"
                  options={[
                    { label: t(priorityLabelKeyByPriority.low), value: "low" },
                    {
                      label: t(priorityLabelKeyByPriority.normal),
                      value: "normal",
                    },
                    {
                      label: t(priorityLabelKeyByPriority.high),
                      value: "high",
                    },
                    {
                      label: t(priorityLabelKeyByPriority.urgent),
                      value: "urgent",
                    },
                  ]}
                  required
                />
              </details>
              {reminderPast && (
                <p className="text-destructive text-sm" role="alert">
                  {t("workflow.reminderPast")}
                </p>
              )}
              {reminderLate && (
                <p className="text-destructive text-sm" role="alert">
                  {t("flowStep.validation.remindAfterDue")}
                </p>
              )}
              <DialogFooter>
                <Button
                  disabled={
                    createTaskMutation.isPending || reminderLate || reminderPast
                  }
                  type="submit"
                >
                  {createTaskMutation.isPending ? (
                    <Loader2Icon className="animate-spin" />
                  ) : null}
                  {t("actions.create")}
                </Button>
              </DialogFooter>
            </form>
          </Form>
        </DialogContent>
      </Dialog>
      <AlertDialog onOpenChange={setConfirmClose} open={confirmClose}>
        <AlertDialogContent className="z-[60]">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("closeConfirm.title")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("closeConfirm.description")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("closeConfirm.stay")}</AlertDialogCancel>
            <AlertDialogAction onClick={handleConfirmClose}>
              {t("closeConfirm.close")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
