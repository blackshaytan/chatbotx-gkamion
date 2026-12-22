"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { useTranslations } from "next-intl"
import type { ControlMetric } from "../schema/control"

const primaryMetrics = [
  "review",
  "decision",
  "executorOverdue",
  "controlled",
] as const

const metricLabelKey = {
  review: "control.metrics.review",
  decision: "control.metrics.decision",
  executorOverdue: "control.metrics.executorOverdue",
  controlled: "control.metrics.controlled",
  responseOverdue: "control.metrics.responseOverdue",
} as const satisfies Record<
  (typeof primaryMetrics)[number] | "responseOverdue",
  string
>

type Summary = {
  review: number
  decision: number
  executorOverdue: number
  controlled: number
  responseOverdue: number
}

type Props = {
  summary: Summary
  selected?: ControlMetric | null
  onSelect: (metric: ControlMetric) => void
}

export const TaskControlMetrics = ({ summary, selected, onSelect }: Props) => {
  const t = useTranslations("tasks")
  return (
    <div className="space-y-2">
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        {primaryMetrics.map((metric) => (
          <Button
            aria-pressed={selected === metric}
            className="h-auto flex-col items-start gap-1 py-3"
            key={metric}
            onClick={() => onSelect(metric)}
            type="button"
            variant={selected === metric ? "default" : "outline"}
          >
            <span className="text-muted-foreground text-xs">
              {t(metricLabelKey[metric])}
            </span>
            <span className="font-semibold text-2xl">{summary[metric]}</span>
          </Button>
        ))}
      </div>
      <Button
        aria-pressed={selected === "responseOverdue"}
        className="h-auto w-full justify-between py-3 sm:w-auto"
        onClick={() => onSelect("responseOverdue")}
        type="button"
        variant={selected === "responseOverdue" ? "default" : "outline"}
      >
        <span>{t(metricLabelKey.responseOverdue)}</span>
        <span className="font-semibold text-xl">{summary.responseOverdue}</span>
      </Button>
    </div>
  )
}
