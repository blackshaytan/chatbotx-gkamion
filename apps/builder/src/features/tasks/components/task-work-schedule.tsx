"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useFormatter, useTranslations } from "next-intl"
import { useEffect, useState } from "react"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import { extractApiErrorMessage } from "../lib/extract-api-error-message"
import {
  minutesToTime,
  previewResponseTimes,
  timeToMinutes,
} from "../lib/schedule-preview"

type WeekShift = [number, number] | null
type Week = WeekShift[]

type Settings = {
  timezone: string
  managerWeek: Week
  supervisorWeek: Week
  warningMinutes: number
  responseMinutes: number
}

type Props = {
  workspaceId: string
  settings: Settings
  editable: boolean
}

const weekDays = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const

const dayLabelKey = {
  sun: "control.days.sun",
  mon: "control.days.mon",
  tue: "control.days.tue",
  wed: "control.days.wed",
  thu: "control.days.thu",
  fri: "control.days.fri",
  sat: "control.days.sat",
} as const satisfies Record<(typeof weekDays)[number], string>

const previewLabelKey = {
  mon1400: "control.schedule.previewMon1400",
  fri1730: "control.schedule.previewFri1730",
  fri1830: "control.schedule.previewFri1830",
  sat1200: "control.schedule.previewSat1200",
} as const

const cloneWeek = (week: Week): Week =>
  week.map((day) => (day ? [day[0], day[1]] : null))

const WeekEditor = ({
  idPrefix,
  label,
  week,
  disabled,
  onChange,
}: {
  idPrefix: string
  label: string
  week: Week
  disabled: boolean
  onChange: (week: Week) => void
}) => {
  const t = useTranslations("tasks")
  return (
    <fieldset className="space-y-2" disabled={disabled}>
      <legend className="font-medium text-sm">{label}</legend>
      {weekDays.map((day, index) => {
        const shift = week[index] ?? null
        const startId = `${idPrefix}-${day}-start`
        const endId = `${idPrefix}-${day}-end`
        return (
          <div className="flex flex-wrap items-center gap-2" key={day}>
            <Switch
              aria-label={t(dayLabelKey[day])}
              checked={Boolean(shift)}
              disabled={disabled}
              onCheckedChange={(checked) => {
                const next = cloneWeek(week)
                next[index] = checked ? [540, 1080] : null
                onChange(next)
              }}
            />
            <span className="w-10 text-sm">{t(dayLabelKey[day])}</span>
            {shift ? (
              <>
                <Label className="sr-only" htmlFor={startId}>
                  {t("control.schedule.start")}
                </Label>
                <Input
                  aria-label={t("control.schedule.start")}
                  className="w-28"
                  disabled={disabled}
                  id={startId}
                  onChange={(event) => {
                    const minutes = timeToMinutes(event.target.value)
                    if (minutes === null) {
                      return
                    }
                    const next = cloneWeek(week)
                    next[index] = [minutes, shift[1]]
                    onChange(next)
                  }}
                  type="time"
                  value={minutesToTime(shift[0])}
                />
                <Label className="sr-only" htmlFor={endId}>
                  {t("control.schedule.end")}
                </Label>
                <Input
                  aria-label={t("control.schedule.end")}
                  className="w-28"
                  disabled={disabled}
                  id={endId}
                  onChange={(event) => {
                    const minutes = timeToMinutes(event.target.value)
                    if (minutes === null) {
                      return
                    }
                    const next = cloneWeek(week)
                    next[index] = [shift[0], minutes]
                    onChange(next)
                  }}
                  type="time"
                  value={minutesToTime(shift[1])}
                />
              </>
            ) : (
              <span className="text-muted-foreground text-sm">
                {t("control.schedule.off")}
              </span>
            )}
          </div>
        )
      })}
    </fieldset>
  )
}

export const TaskWorkSchedule = ({
  workspaceId,
  settings,
  editable,
}: Props) => {
  const t = useTranslations("tasks")
  const common = useTranslations()
  const formatter = useFormatter()
  const queryClient = useQueryClient()
  const [managerWeek, setManagerWeek] = useState(() =>
    cloneWeek(settings.managerWeek),
  )
  const [supervisorWeek, setSupervisorWeek] = useState(() =>
    cloneWeek(settings.supervisorWeek),
  )
  const [warningMinutes, setWarningMinutes] = useState(settings.warningMinutes)
  const [responseMinutes, setResponseMinutes] = useState(
    settings.responseMinutes,
  )

  useEffect(() => {
    setManagerWeek(cloneWeek(settings.managerWeek))
    setSupervisorWeek(cloneWeek(settings.supervisorWeek))
    setWarningMinutes(settings.warningMinutes)
    setResponseMinutes(settings.responseMinutes)
  }, [settings])

  const save = useMutation(
    orpc.tasksAPI.updateControlSettings.mutationOptions({
      onError: (error) => {
        toast.error(
          extractApiErrorMessage(error, common("messages.unknownError")),
        )
      },
      onSuccess: async () => {
        toast.success(t("toasts.updated"))
        await queryClient.invalidateQueries({
          queryKey: orpc.tasksAPI.controlSettings.key(),
        })
      },
    }),
  )

  const weekValid = (week: Week) =>
    week.some(Boolean) &&
    week.every((day) => !day || (day[0] < day[1] && day[1] <= 1440))
  const invalid =
    !(weekValid(managerWeek) && weekValid(supervisorWeek)) ||
    warningMinutes <= 0 ||
    responseMinutes <= warningMinutes

  let preview: ReturnType<typeof previewResponseTimes> = []
  try {
    preview = previewResponseTimes(settings.timezone, {
      managerWeek: managerWeek as Settings["managerWeek"],
      supervisorWeek: supervisorWeek as Settings["supervisorWeek"],
      warningMinutes,
      responseMinutes,
    })
  } catch {
    preview = []
  }

  return (
    <section className="space-y-4">
      <h2 className="font-semibold">{t("control.schedule.title")}</h2>
      <p className="text-muted-foreground text-sm">
        {t("control.schedule.timezone", { timezone: settings.timezone })}
      </p>
      <WeekEditor
        disabled={!editable}
        idPrefix="task-manager-week"
        label={t("control.schedule.manager")}
        onChange={setManagerWeek}
        week={managerWeek}
      />
      <WeekEditor
        disabled={!editable}
        idPrefix="task-supervisor-week"
        label={t("control.schedule.supervisor")}
        onChange={setSupervisorWeek}
        week={supervisorWeek}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="task-warning-minutes">
            {t("control.schedule.warningMinutes")}
          </Label>
          <Input
            disabled={!editable}
            id="task-warning-minutes"
            min={1}
            onChange={(event) => setWarningMinutes(Number(event.target.value))}
            type="number"
            value={warningMinutes}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="task-response-minutes">
            {t("control.schedule.responseMinutes")}
          </Label>
          <Input
            disabled={!editable}
            id="task-response-minutes"
            min={1}
            onChange={(event) => setResponseMinutes(Number(event.target.value))}
            type="number"
            value={responseMinutes}
          />
        </div>
      </div>
      <div className="space-y-1">
        <h3 className="font-medium text-sm">{t("control.schedule.preview")}</h3>
        <p className="text-muted-foreground text-sm">
          {t("control.schedule.previewHint")}
        </p>
        {preview.length === 0 ? (
          <p className="text-destructive text-sm" role="alert">
            {t("control.schedule.previewError")}
          </p>
        ) : (
          <ul className="space-y-1 text-sm">
            {preview.map((example) => (
              <li key={example.id}>
                {t(previewLabelKey[example.id])}:{" "}
                {formatter.dateTime(example.respondBy, {
                  dateStyle: "medium",
                  timeStyle: "short",
                  timeZone: settings.timezone,
                })}
              </li>
            ))}
          </ul>
        )}
      </div>
      {editable ? (
        <Button
          disabled={invalid || save.isPending}
          onClick={() =>
            save.mutate({
              workspaceId,
              managerWeek,
              supervisorWeek,
              warningMinutes,
              responseMinutes,
            })
          }
          type="button"
        >
          {t("control.schedule.save")}
        </Button>
      ) : null}
    </section>
  )
}
