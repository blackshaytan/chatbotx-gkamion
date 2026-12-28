import assert from "node:assert/strict"
import { run } from "./browser.mjs"

const overflow = (p) =>
  p.evaluate(
    () =>
      document.documentElement.scrollWidth >
      document.documentElement.clientWidth,
  )

const reviewMetric = /На проверке/
const phone = "+70000000001"
const ambiguous = "Найдено несколько контактов"

await run(async ({ page, width, capture }) => {
  // 1. Очередь задач: проверка видимых секций и отсутствие задачи 12
  await page.waitForSelector("#staff-task-1")
  const sections = await page.locator("section:visible").count()
  assert.equal(sections, width === 390 ? 1 : 4)
  assert.equal(await page.locator("#staff-task-12").count(), 0, "Нет задачи 12")

  const task1 = page.locator("#staff-task-1")
  assert.equal(
    await task1.locator('[data-slot="avatar-fallback"]').innerText(),
    "АС",
    "Инициалы АС",
  )
  const wa = task1.getByText("WhatsApp").locator("..")
  assert((await wa.locator("svg").count()) > 0, "WhatsApp + svg")
  assert((await task1.locator("time svg").count()) > 0, "time svg просрочки")

  const namedCard = page.locator("#staff-task-3")
  await namedCard.getByText("Олег Смирнов", { exact: true }).waitFor()
  await namedCard.getByText(phone, { exact: true }).waitFor()
  const phoneCard = page.locator("#staff-task-2")
  await phoneCard.getByText("Без диалога", { exact: true }).waitFor()
  await phoneCard.getByText(phone, { exact: true }).waitFor()

  const queueOverflow = await overflow(page)
  await capture("queue")
  await capture("callback-card", namedCard)
  await capture("callback-card-phone", phoneCard)

  // 2. Переход с первой карточки в Inbox и возврат назад
  await page.locator("#staff-task-1 button").first().click()
  await page.waitForURL(
    (u) => u.pathname.endsWith("/inbox") && u.searchParams.get("task") === "1",
  )
  await page
    .locator('p[title="Подтвердить отгрузку тормозных дисков"]')
    .waitFor()
  await capture("inbox", page.locator("#root"))
  await page.getByRole("button", { name: "К задачам" }).click()
  await page.waitForSelector("#staff-task-1")

  // 3. Внутренняя задача открывает шторку с h1
  await page.locator("#staff-task-2 button").first().click()
  const sheet = page.locator("[role=dialog]")
  await sheet.locator("h1").waitFor()
  const clientBlock = sheet.locator('[data-slot="task-client"]')
  await clientBlock.getByText(phone, { exact: true }).waitFor()
  await clientBlock.getByText(ambiguous, { exact: true }).waitFor()
  const cabinet = clientBlock.getByRole("button", { name: "Личный кабинет" })
  const chatLink = clientBlock.getByRole("link", { name: "Открыть диалог" })
  assert.equal(await cabinet.count(), 0, "Нет кабинета без контакта")
  assert.equal(await chatLink.count(), 0, "Нет диалога без связи")
  await capture("details")
  await page.keyboard.press("Escape")
  await sheet.waitFor({ state: "hidden" })

  await namedCard.getByRole("button", { name: "Подробнее" }).click()
  await clientBlock.getByText("Олег Смирнов", { exact: true }).waitFor()
  await clientBlock.getByText(phone, { exact: true }).waitFor()
  await cabinet.waitFor()
  await chatLink.waitFor()
  assert.equal(await clientBlock.getByText(ambiguous).count(), 0)
  await capture("details-client")
  await page.keyboard.press("Escape")
  await sheet.waitFor({ state: "hidden" })

  // 4. Завершение задачи: пустой submit disabled, ошибка сохраняет текст, повтор удаляет
  await page
    .locator('#staff-task-1 button[aria-label="Завершить задачу"]')
    .click()
  const dialog = page.locator("[role=dialog]")
  await dialog.waitFor()
  const dialogOverflow = await dialog.evaluate((element) => ({
    x: element.scrollWidth > element.clientWidth,
    y: element.scrollHeight > element.clientHeight,
  }))
  assert.equal(dialogOverflow.x, false, "Нет горизонтальной прокрутки")
  assert.equal(dialogOverflow.y, false, "Нет вертикальной прокрутки")
  const submit = dialog.locator('button[type="submit"]')
  assert(await submit.isDisabled(), "Пустой submit отключен")
  const textarea = dialog.locator('textarea[name="result"]')
  await textarea.fill("Отгрузка подтверждена")
  assert(!(await submit.isDisabled()), "Submit активен")
  await submit.click()
  await dialog.locator('[role="alert"]').waitFor()
  assert.equal(
    await textarea.inputValue(),
    "Отгрузка подтверждена",
    "Текст сохранён",
  )
  await capture("result")
  await submit.click()
  await dialog.waitFor({ state: "hidden" })
  await page.locator("#staff-task-1").waitFor({ state: "hidden" })
  assert.equal(
    await page.locator("#staff-task-1").count(),
    0,
    "Задача 1 пропала",
  )

  // 5. Мобильный фильтр Сегодня и переход ко Всем задачам секции Сегодня
  if (width < 1024) {
    const todayBtn = page
      .locator("button[aria-pressed]")
      .filter({ hasText: "Сегодня" })
    await todayBtn.click()
    assert.equal(
      await todayBtn.getAttribute("aria-pressed"),
      "true",
      "Сегодня активно",
    )
    await capture("today")
  }
  const todaySection = page
    .locator("section")
    .filter({ has: page.locator("h2", { hasText: "Сегодня" }) })
  await todaySection.getByRole("button", { name: "Все" }).click()

  const mobile = width === 390
  const cards = page.locator("[data-slot=data-table-cards] article:visible")
  const rows = page.locator("tbody tr:visible")
  await (mobile ? cards : rows).first().waitFor()
  assert.equal(await cards.count(), mobile ? 3 : 0)
  assert.equal(await rows.count(), mobile ? 0 : 3)
  for (const name of ["Приоритет", "Срок"]) {
    const trigger = page.getByRole("combobox", { name, exact: true })
    assert.equal((await trigger.innerText()).trim(), name)
  }

  await page.evaluate(() => window.scrollTo(0, 0))
  await capture("list")

  if (mobile) {
    await page.locator("#staff-task-4 button").first().click()
    await page.waitForURL(
      (u) =>
        u.pathname.endsWith("/inbox") && u.searchParams.get("task") === "4",
    )
    await page.getByRole("button", { name: "К задачам" }).click()
    await page.waitForURL(
      (u) =>
        u.searchParams.get("view") === "list" &&
        u.searchParams.get("bucket") === "today",
    )
    await page.locator("#staff-task-4").waitFor()
  }

  await page.getByText("Контроль", { exact: true }).click()
  await page.getByRole("button", { name: reviewMetric }).waitFor()
  await page.getByText("Ожидаемый ответ руководителя").waitFor()
  await capture("control")
  const controlOverflow = await overflow(page)

  // Проверка переполнения в самом конце после всех скриншотов
  const listOverflow = await overflow(page)
  assert(!queueOverflow, "Горизонтальное переполнение очереди")
  assert(!listOverflow, "Горизонтальное переполнение списка")
  assert(!controlOverflow, "Горизонтальное переполнение контроля")
})
