import { readFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { resolve } from "node:path"
import tailwind from "@tailwindcss/postcss"
import postcss from "postcss"

// CI tools live outside the app dependency tree. Run from apps/builder.
const tools = createRequire(
  resolve(process.env.RUNNER_TEMP, "tools/package.json"),
)
const { build } = tools("esbuild")
const { chromium } = tools("playwright-core")
const fixture = resolve("visual-tests/tasks/fixtures.js")
const { outputFiles } = await build({
  entryPoints: ["visual-tests/tasks/app.jsx"],
  outfile: "app.js",
  bundle: true,
  write: false,
  minify: true,
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
  alias: {
    "@/lib/orpc/query": fixture,
    "@/lib/auth/auth-client": fixture,
    "@/features/users/provider/user-hook": fixture,
    "@/hooks/routing": fixture,
    "next/navigation": fixture,
    "@chatbotx.io/database/partials": resolve(
      "../../packages/database/src/partials/task.ts",
    ),
  },
})
const script = outputFiles.find((file) => file.path.endsWith(".js")).text
const styles = outputFiles
  .filter((file) => file.path.endsWith(".css"))
  .map((file) => file.text)
  .join("\n")
const from = resolve("src/app/globals.css")
const { css } = await postcss([tailwind()]).process(
  await readFile(from, "utf8"),
  { from },
)
const browser = await chromium.launch({ channel: "chrome" })
const url = "https://tasks.test/space/1/tasks?tab=all"
const html = `<!doctype html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>${css}\n${styles}</style></head><body><div id="root"></div><script src="/app.js"></script></body></html>`

export const run = async (check) => {
  const failures = []
  try {
    for (const [width, height] of [
      [1440, 1000],
      [390, 844],
    ]) {
      const page = await browser.newPage({
        viewport: { width, height },
        locale: "ru-RU",
        timeZoneId: "Europe/Moscow",
      })
      page.setDefaultTimeout(6000)
      const errors = []
      page.on("pageerror", (error) => errors.push(error.stack))
      page.on("console", (event) => {
        if (event.type() === "error") {
          errors.push(event.text())
        }
      })
      // Neither a dev server nor a network connection is needed by the fixture.
      await page.route("**/*", (route) => {
        const target = route.request().url()
        if (target === url) {
          return route.fulfill({ contentType: "text/html", body: html })
        }
        if (target === "https://tasks.test/app.js") {
          return route.fulfill({
            contentType: "application/javascript",
            body: script,
          })
        }
        return route.abort()
      })
      await page.clock.setFixedTime(new Date("2026-12-21T12:00:00+03:00"))
      await page.goto(url)
      const capture = (name, target = page) =>
        target.screenshot({
          path: resolve(
            process.env.RUNNER_TEMP,
            `screenshots/${name}-${width}.png`,
          ),
          animations: "disabled",
          caret: "hide",
        })
      try {
        await check({ page, width, capture })
        if (errors.length) {
          throw new Error("Unexpected browser error")
        }
      } catch (error) {
        await capture("failure")
        failures.push(
          new Error(`${width}px: ${errors.join("\n")}`, { cause: error }),
        )
      } finally {
        await page.close()
      }
    }
    if (failures.length) {
      throw new AggregateError(failures, "Task screen checks failed")
    }
  } finally {
    await browser.close()
  }
}
