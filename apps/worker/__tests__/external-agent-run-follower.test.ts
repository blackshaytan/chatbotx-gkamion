import type { HermesSseEvent } from "@chatbotx.io/business"
import { describe, expect, test, vi } from "vitest"

import {
  applyRunEvent,
  type RunEventPort,
  settleRunStatus,
} from "../src/ai-agent/handlers/external-agent-run-follower"

/**
 * Red tests for "ход на лимите итераций отдаёт ответ клиенту, а не fail".
 * ТЗ: /opt/hermes-data/plans/max-iterations-reply.md, критерии 5–9.
 *
 * Ожидаемое (ещё не реализованное) поведение: когда Hermes сообщает о провале
 * хода ТОЛЬКО из-за бюджета итераций (`turn_exit_reason` начинается с
 * `max_iterations` / `budget_exhausted`) и при этом принёс непустой `output`,
 * воркер обязан доставить текст клиенту (`port.complete(output)`), а не
 * переводить диалог в fail-to-human (`port.fail`).
 */

const MAX_ITERATIONS = "max_iterations_reached(60/60)"
const ANSWER = "Готовый ответ клиенту по VIN JN1TESY61U0157389"

type Port = RunEventPort & {
  complete: ReturnType<typeof vi.fn>
  fail: ReturnType<typeof vi.fn>
}

const makePort = (): Port =>
  ({
    tracking: {
      lastEventSeq: 0,
      lastEventAt: null,
      lastProgressSentAt: null,
      lastProgressText: null,
      lastClientSendAt: null,
    },
    postInterim: vi.fn(async () => undefined),
    patchTracking: vi.fn(async () => true),
    complete: vi.fn(async (_output: string) => undefined),
    fail: vi.fn(async (_error: Error) => undefined),
    stop: vi.fn(async () => undefined),
  }) as unknown as Port

const runEvent = (
  type: string,
  payload: Record<string, unknown> = {},
): HermesSseEvent => ({
  id: 7,
  data: { event: type, ...payload },
})

describe("applyRunEvent — провал хода из-за бюджета итераций", () => {
  test("5. run.failed с непустым output и turn_exit_reason=max_iterations… → complete(output)", async () => {
    const port = makePort()

    const settled = await applyRunEvent(
      port,
      runEvent("run.failed", {
        output: ANSWER,
        turn_exit_reason: MAX_ITERATIONS,
        error: "",
      }),
    )

    expect(port.complete).toHaveBeenCalledTimes(1)
    expect(port.complete).toHaveBeenCalledWith(ANSWER)
    expect(port.fail).not.toHaveBeenCalled()
    expect(settled).toBe(true)
  })

  test("5b. run.failed с непустым output и turn_exit_reason=budget_exhausted… → complete(output)", async () => {
    const port = makePort()

    await applyRunEvent(
      port,
      runEvent("run.failed", {
        output: ANSWER,
        turn_exit_reason: "budget_exhausted",
      }),
    )

    expect(port.complete).toHaveBeenCalledWith(ANSWER)
    expect(port.fail).not.toHaveBeenCalled()
  })

  test("6. run.failed без output → fail (настоящий сбой как сейчас)", async () => {
    const port = makePort()

    const settled = await applyRunEvent(
      port,
      runEvent("run.failed", { turn_exit_reason: MAX_ITERATIONS }),
    )

    expect(port.complete).not.toHaveBeenCalled()
    expect(port.fail).toHaveBeenCalledTimes(1)
    expect(settled).toBe(true)
  })

  test("6b. run.failed с пустым/пробельным output → fail", async () => {
    const port = makePort()

    await applyRunEvent(
      port,
      runEvent("run.failed", {
        output: "   ",
        turn_exit_reason: MAX_ITERATIONS,
      }),
    )

    expect(port.complete).not.toHaveBeenCalled()
    expect(port.fail).toHaveBeenCalledTimes(1)
  })

  test("7. run.failed с output, но turn_exit_reason=timeout → fail", async () => {
    const port = makePort()

    await applyRunEvent(
      port,
      runEvent("run.failed", { output: ANSWER, turn_exit_reason: "timeout" }),
    )

    expect(port.complete).not.toHaveBeenCalled()
    expect(port.fail).toHaveBeenCalledTimes(1)
  })

  test("7b. run.failed с output, но без turn_exit_reason → fail", async () => {
    const port = makePort()

    await applyRunEvent(port, runEvent("run.failed", { output: ANSWER }))

    expect(port.complete).not.toHaveBeenCalled()
    expect(port.fail).toHaveBeenCalledTimes(1)
  })

  test("8. run.cancelled с output и max_iterations → fail (не маскировать отмену)", async () => {
    const port = makePort()

    await applyRunEvent(
      port,
      runEvent("run.cancelled", {
        output: ANSWER,
        turn_exit_reason: MAX_ITERATIONS,
      }),
    )

    expect(port.complete).not.toHaveBeenCalled()
    expect(port.fail).toHaveBeenCalledTimes(1)
  })

  test("8b. run.interrupted с output и max_iterations → fail", async () => {
    const port = makePort()

    await applyRunEvent(
      port,
      runEvent("run.interrupted", {
        output: ANSWER,
        turn_exit_reason: MAX_ITERATIONS,
      }),
    )

    expect(port.complete).not.toHaveBeenCalled()
    expect(port.fail).toHaveBeenCalledTimes(1)
  })
})

describe("settleRunStatus — статус проваленного хода с текстом", () => {
  const settlePort = () => ({
    complete: vi.fn(async (_output: string) => undefined),
    fail: vi.fn(async (_error: Error) => undefined),
    stop: vi.fn(async () => undefined),
  })

  test("9. failed + output + turn_exit_reason=max_iterations… → complete(output)", async () => {
    const port = settlePort()

    const settled = await settleRunStatus(port, {
      status: "failed",
      output: ANSWER,
      turn_exit_reason: MAX_ITERATIONS,
    } as Parameters<typeof settleRunStatus>[1])

    expect(port.complete).toHaveBeenCalledWith(ANSWER)
    expect(port.fail).not.toHaveBeenCalled()
    expect(settled).toBe(true)
  })

  test("9b. failed + пустой output → fail", async () => {
    const port = settlePort()

    await settleRunStatus(port, {
      status: "failed",
      output: "",
      turn_exit_reason: MAX_ITERATIONS,
    } as Parameters<typeof settleRunStatus>[1])

    expect(port.complete).not.toHaveBeenCalled()
    expect(port.fail).toHaveBeenCalledTimes(1)
  })

  test("9c. failed + output, но turn_exit_reason=timeout → fail", async () => {
    const port = settlePort()

    await settleRunStatus(port, {
      status: "failed",
      output: ANSWER,
      turn_exit_reason: "timeout",
    } as Parameters<typeof settleRunStatus>[1])

    expect(port.complete).not.toHaveBeenCalled()
    expect(port.fail).toHaveBeenCalledTimes(1)
  })

  test("9d. cancelled + output + max_iterations → fail", async () => {
    const port = settlePort()

    await settleRunStatus(port, {
      status: "cancelled",
      output: ANSWER,
      turn_exit_reason: MAX_ITERATIONS,
    } as Parameters<typeof settleRunStatus>[1])

    expect(port.complete).not.toHaveBeenCalled()
    expect(port.fail).toHaveBeenCalledTimes(1)
  })

  test("9e. регрессия: completed + output → complete", async () => {
    const port = settlePort()

    await settleRunStatus(port, { status: "completed", output: ANSWER })

    expect(port.complete).toHaveBeenCalledWith(ANSWER)
    expect(port.fail).not.toHaveBeenCalled()
  })
})
