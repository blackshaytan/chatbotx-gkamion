import assert from "node:assert/strict"
import { run } from "./browser.mjs"

const overflow = (p) =>
  p.evaluate(
    () =>
      document.documentElement.scrollWidth >
      document.documentElement.clientWidth,
  )

await run(async ({ page, width, capture }) => {
  // 1. Очередь задач: проверка видимых секций и отсутствие задачи 12
  await page.waitForSelector("#staff-task-1")
  const sections = await page.locator("section:visible").count()
  assert.equal(sections, width === 390 ? 1 : 4)
  assert.equal(await page.locator("#staff-task-12").count(), 0, "Нет задачи 12")
  const queueOverflow = await overflow(page)
  await capture("queue")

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
  await capture("details")
  await page.keyboard.press("Escape")
  await sheet.waitFor({ state: "hidden" })

  // 4. Завершение задачи: пустой submit disabled, ошибка сохраняет текст, повтор удаляет
  await page
    .locator('#staff-task-1 button[aria-label="Завершить задачу"]')
    .click()
  const dialog = page.locator("[role=dialog]")
  await dialog.waitFor()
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
  await page.waitForSelector("tbody tr")
  await page.evaluate(() => window.scrollTo(0, 0))
  assert.equal(
    await page.locator("tbody tr").count(),
    3,
    "Ровно 3 задачи в таблице",
  )
  await capture("list")

  // Проверка переполнения в самом конце после всех скриншотов
  const listOverflow = await overflow(page)
  assert(!queueOverflow, "Горизонтальное переполнение очереди")
  assert(!listOverflow, "Горизонтальное переполнение списка")
})
