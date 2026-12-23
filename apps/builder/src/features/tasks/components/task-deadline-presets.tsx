"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { useTranslations } from "next-intl"
import { quickDeadline } from "../lib/reminder-presets"

export const TaskDeadlinePresets = ({
  onChange,
}: {
  onChange: (date: Date) => void
}) => {
  const t = useTranslations("tasks")
  const presets = [
    ["min15", t("workflow.min15")],
    ["hour1", t("workflow.hour1")],
    ["tomorrow", `${t("due.tomorrow")} 09:00`],
  ] as const
  return (
    <div className="flex flex-wrap gap-1.5">
      {presets.map(([preset, label]) => (
        <Button
          key={preset}
          onClick={() => onChange(quickDeadline(new Date(), preset))}
          size="sm"
          type="button"
          variant="outline"
        >
          {label}
        </Button>
      ))}
    </div>
  )
}
