"use client"

import {
  taskBuckets,
  taskDueFilters,
  taskStatusValues,
} from "@chatbotx.io/database/partials"
import {
  parseAsBoolean,
  parseAsInteger,
  parseAsString,
  parseAsStringLiteral,
  useQueryStates,
} from "nuqs"
import { controlMetrics } from "../schema/control"
import { taskTabs } from "../schema/public"

export const taskStatusFilters = ["open", ...taskStatusValues] as const
export type { TaskTab } from "../schema/public"

export const useTaskSearchParams = () =>
  useQueryStates(
    {
      view: parseAsStringLiteral(["queue", "list", "control"]).withDefault(
        "queue",
      ),
      metric: parseAsStringLiteral(controlMetrics.options),
      repeatedMoves: parseAsBoolean,
      returned: parseAsBoolean,
      unclaimed: parseAsBoolean,
      responseOverdue: parseAsBoolean,
      withoutDue: parseAsBoolean,
      bucket: parseAsStringLiteral(taskBuckets.options),
      q: parseAsString,
      assigneeUserId: parseAsString,
      assigneeTeamId: parseAsString,
      tab: parseAsStringLiteral(taskTabs.options).withDefault("mine"),
      status: parseAsStringLiteral(taskStatusFilters).withDefault("open"),
      priority: parseAsStringLiteral(["low", "normal", "high", "urgent"]),
      due: parseAsStringLiteral(taskDueFilters.options),
      contactId: parseAsString,
      conversationId: parseAsString,
      requestState: parseAsStringLiteral([
        "review",
        "decision",
        "clarification",
        "none",
      ]),
      page: parseAsInteger.withDefault(1),
      perPage: parseAsInteger.withDefault(20),
      task: parseAsString,
    },
    { shallow: true, clearOnDefault: true },
  )
