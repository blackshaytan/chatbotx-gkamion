import { describe, expect, test } from "vitest"
import {
  buildManagerCallbackBriefing,
  formatManagerCallbackClientMessage,
  sanitizeBriefingField,
} from "../../src/manager-callback/briefing"

const at = (msk: string): Date => new Date(`${msk}+03:00`)

describe("manager callback briefing", () => {
  test("strips links, markup, phones and emails from a field", () => {
    expect(
      sanitizeBriefingField(
        "Заказ **123** https://example.test +7 999 111-22-33 a@b.ru\nсрочно",
        120,
      ),
    ).toBe("Заказ 123 срочно")
  })

  test("clips each field before the sentence is assembled", () => {
    const briefing = buildManagerCallbackBriefing({
      purpose: "п".repeat(200),
      clientTone: "irritated",
      importance: "high",
      advice: "с".repeat(200),
    })
    expect(briefing).toContain(`Вопрос: ${"п".repeat(120)}.`)
    expect(briefing).toContain(`Совет: ${"с".repeat(160)}.`)
    expect(briefing).toContain("Клиент раздражён")
    expect(briefing).toContain("Важность высокая")
  })

  test("speaks an unclear tone neutrally", () => {
    expect(
      buildManagerCallbackBriefing({
        purpose: "отправка заказов",
        clientTone: "unclear",
        importance: "normal",
        advice: "уточните статус",
      }),
    ).toContain("Тон не определён")
  })
})

describe("manager callback client message", () => {
  test("open weekday afternoon promises a call today", () => {
    expect(
      formatManagerCallbackClientMessage({
        now: at("2026-12-23T14:00:00"),
        openNow: true,
        callFrom: at("2026-12-23T14:00:00"),
        callUntil: at("2026-12-23T19:00:00"),
      }),
    ).toBe("Менеджер перезвонит вам сегодня до 19:00 по Москве.")
  })

  test("late weekday afternoon moves the call to the next working day", () => {
    expect(
      formatManagerCallbackClientMessage({
        now: at("2026-12-23T18:45:00"),
        openNow: true,
        callFrom: at("2026-12-24T10:00:00"),
        callUntil: at("2026-12-24T19:00:00"),
      }),
    ).toBe(
      "Сегодня менеджер уже не успеет позвонить. Он перезвонит в четверг, 24 декабря, с 10:00 до 19:00 по Москве.",
    )
  })

  test("closed weekday evening names the next working window", () => {
    expect(
      formatManagerCallbackClientMessage({
        now: at("2026-12-23T22:00:00"),
        openNow: false,
        callFrom: at("2026-12-24T10:00:00"),
        callUntil: at("2026-12-24T19:00:00"),
      }),
    ).toBe(
      "Сейчас пункт выдачи закрыт, поэтому звонка сейчас не будет. Менеджер перезвонит в четверг, 24 декабря, с 10:00 до 19:00 по Москве.",
    )
  })

  test("closed Saturday evening names Monday", () => {
    expect(
      formatManagerCallbackClientMessage({
        now: at("2026-12-26T17:00:00"),
        openNow: false,
        callFrom: at("2026-12-28T10:00:00"),
        callUntil: at("2026-12-28T19:00:00"),
      }),
    ).toBe(
      "Сейчас пункт выдачи закрыт, поэтому звонка сейчас не будет. Менеджер перезвонит в понедельник, 28 декабря, с 10:00 до 19:00 по Москве.",
    )
  })
})
