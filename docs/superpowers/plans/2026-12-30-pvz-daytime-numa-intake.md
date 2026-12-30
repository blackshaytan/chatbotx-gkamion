# Приём дневного webhook ПВЗ по `numa`: план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** n8n принимает дневной HTTP Novofon с полями `numa` и `start_time`, не меняя ночной путь и чат.

**Architecture:** правка только в `readCallbackInput`: для пропусков добавлены запасные поля из body. Черновики n8n пересобирает GitHub Actions. На прод переносится только код узла `Accept Callback`.

**Tech Stack:** Node.js 24 (`node:assert`), Python 3.12 (сборщик черновиков), GitHub Actions, n8n 2.21.4, PostgreSQL.

**Спецификация:** `docs/superpowers/specs/2026-12-30-pvz-daytime-numa-intake-design.md`

## Global Constraints

- Рабочая копия — `/GKamion/cbx-callback-contact`, ветка `feat/pvz-callback-daytime`, remote `gkamion`, репозиторий `blackshaytan/chatbotx-gkamion`.
- VPS — прод. На нём запрещены тесты (даже один файл), lint, typecheck, сборка, `build-draft-workflows.py`, установка зависимостей и Docker-сборки. Всё это выполняет только GitHub Actions, `ubuntu-latest`.
- На VPS разрешены правка файлов, `git`, `gh` и лёгкие запросы на чтение. Запись в n8n — только в Task 7 после разрешения владельца.
- В GitHub не попадают реальные телефоны, токены, тела запросов и копии живых workflow. В тестах только номера `70000000xxx`.
- Телефоны, `event_key`, токены и тела запросов в вывод и отчёты не печатаются.
- HTTP Novofon `350556` и `350668`, живой диспетчер `ef00mBl8nyiPzxS3`, схема базы и сверка не меняются.
- `git add` — только по именам файлов. Без `--no-verify` и без force-push.
- Не больше 3 кругов «код → ревью → CI». Потом остановка и вопрос владельцу.

## Исполнители

| Task | Работа | Тип агента | Модель | Почему |
| --- | --- | --- | --- | --- |
| 1 | Тесты, красный прогон | `generalPurpose` | `gemini-3.8-flash-high` | тесты по готовому списку случаев, экономично |
| 2 | Код | `generalPurpose` | `claude-haiku-5-5-thinking-high` | маленькая точная правка; Haiku — кодер по вашим правилам |
| 3 | Документация | `generalPurpose` | `claude-haiku-5-5-thinking-low` | замена готового текста |
| 4 | Ревью до CI | `generalPurpose`, `readonly: true` | `gpt-6.3-astra-medium` | не писала ни код, ни тесты, поэтому смотрит независимо |
| 5 | CI и черновики | `generalPurpose` | `gemini-3.8-flash-medium` | ожидание прогона, перенос артефакта |
| 6 | Сверка со спецификацией | `generalPurpose`, `readonly: true` | `claude-sonnet-5-6-medium` | нужна оценка целого, а не строк |
| 7 | Выкладка | оркестратор, без субагента | модель основного чата | прод и ключ n8n не передаются субагентам |
| 8 | Наблюдение | оркестратор, без субагента | модель основного чата | решение об откате |

DeepSeek V4.1 Flash из ваших правил в этой среде недоступен, поэтому ревью отдано другой модели. `invariant-guard` не нужен: он проверяет `apps/`, `packages/` и `integrations/`, а их правка не касается.

## Порядок

```
Разрешение A → Task 1 → Task 2 и Task 3 → Task 4 → Task 5 → Task 6 → Разрешение B → Task 7 → Task 8
```

- **Разрешение A:** начать код, коммиты и push в ветку.
- **Разрешение B:** выкладка на прод. Без него работа заканчивается на Task 6.
- Task 2 и Task 3 правят разные файлы, но коммитят по очереди: сначала 2, потом 3.

## Файлы

| Файл | Изменение |
| --- | --- |
| `deploy/gkamion/n8n/callback-intake.js` | запасные поля для пропусков |
| `deploy/gkamion/n8n/test-callback-intake.js` | раздел 8 с дневными случаями |
| `deploy/gkamion/n8n/README.md` | список подтверждённых полей |
| `docs/superpowers/specs/2026-12-29-pvz-callback-daytime-intake-design.md` | отметка о найденной причине |
| `deploy/gkamion/n8n/*.draft.json` (3 файла) | только из артефакта Actions |

---

### Task 1: Тесты дневного приёма

**Агент:** `generalPurpose` · **Модель:** `gemini-3.8-flash-high`

**Files:**
- Modify: `deploy/gkamion/n8n/test-callback-intake.js` (импорт вверху, новый раздел перед последним `console.log`)
- Commit: также спецификация и этот план

**Interfaces:**
- Consumes: `planCallbackIntake({ webhook, rows, readSchedule, secret, now })`, `readCallbackInput(webhook)`, `matchUnconfirmedEvent(event, reportRows, now)`
- Produces: требования к `readCallbackInput` для Task 2

- [ ] **Step 1: Добавить импорт** после `require("./callback-intake")`:

```js
const { matchUnconfirmedEvent } = require("./novofon-reports")
```

- [ ] **Step 2: Добавить раздел 8** перед `console.log("callback-intake tests passed")`:

```js
// 8. Daytime Novofon miss: the phone is `numa`, the call start is `start_time`
const daytimeStart = "2026-12-25T13:58:00+03:00"
const daytimeStartIso = new Date(daytimeStart).toISOString()
const daytimeStartSeconds = Date.parse(daytimeStart) / 1000
const daytimeWebhook = (body, query = {}) => ({
  headers: {},
  query: { reason: "operators_no_answer", ...query },
  body,
})
const planDaytime = (body, { rows = [], at = now, query } = {}) =>
  planCallbackIntake({
    webhook: daytimeWebhook(body, query),
    rows,
    readSchedule,
    secret,
    now: at,
  })
const daytimeBody = { numa: "70000000131", start_time: daytimeStartSeconds }

// 8a. A new miss is stored unconfirmed at the call start
const planDay = planDaytime(daytimeBody)
assert.equal(planDay.httpStatus, 200)
assert.equal(planDay.recordEvent, true)
assert.equal(planDay.storeAction, "insert")
assert.equal(planDay.insert.status, "unconfirmed")
assert.equal(planDay.insert.phone, "70000000131")
assert.equal(planDay.insert.reason, "operators_no_answer")
assert.equal(planDay.insert.event_datetime, daytimeStartIso)

// 8b. A leading 8 becomes 7
assert.equal(
  readCallbackInput(daytimeWebhook({ ...daytimeBody, numa: "80000000131" }))
    .phone,
  "70000000131",
)

// 8c. A later repeat has the same event SQL, so the database drops it
const laterRepeat = planDaytime(daytimeBody, {
  at: new Date(now.getTime() + 60_000),
})
assert.equal(laterRepeat.eventSql, planDay.eventSql)

// 8d. With an open request only the event is written
const planDayOpen = planDaytime(daytimeBody, {
  rows: [
    {
      id: 992,
      phone: "70000000131",
      reason: "operators_no_answer",
      status: "pending",
      version: 1,
      miss_count: 1,
      event_datetime: "2026-12-25T10:00:00.000Z",
      first_miss_at: "2026-12-25T10:00:00.000Z",
      last_miss_at: "2026-12-25T10:00:00.000Z",
    },
  ],
})
assert.equal(planDayOpen.httpStatus, 200)
assert.equal(planDayOpen.recordEvent, true)
assert.equal(planDayOpen.storeAction, "none")

// 8e. `phone` and `datetime` win; a `phone` without digits does not
const bothInput = readCallbackInput(
  daytimeWebhook({
    ...daytimeBody,
    phone: "+70000000132",
    datetime: "2026-12-25T12:00:00+03:00",
  }),
)
assert.equal(bothInput.phone, "70000000132")
assert.equal(bothInput.occurredAt, "2026-12-25T12:00:00+03:00")
assert.equal(
  readCallbackInput(daytimeWebhook({ ...daytimeBody, phone: "anonymous" }))
    .phone,
  "70000000131",
)

// 8f. An unusable `numa` is no phone: 400 and nothing is written
for (const numa of [
  undefined,
  "",
  "1",
  "anonymous",
  "90000000131",
  "700000001310",
]) {
  const plan = planDaytime({ ...daytimeBody, numa })
  assert.equal(plan.httpStatus, 400)
  assert.equal(plan.store, false)
}

// 8g. An unusable `start_time` falls back to the current time
for (const startTime of [undefined, "", "123", "soon"]) {
  const plan = planDaytime({ ...daytimeBody, start_time: startTime })
  assert.equal(plan.httpStatus, 200)
  assert.equal(plan.insert.event_datetime, now.toISOString())
}

// 8h. The daytime fields are read from the body only
assert.equal(planDaytime({}, { query: daytimeBody }).httpStatus, 400)

// 8i. Chat never takes the phone or the time from the daytime fields
const chatInput = readCallbackInput({
  body: { ...daytimeBody, reason: "client_chat_request" },
})
assert.equal(chatInput.phone, "")
assert.equal(chatInput.occurredAt, "")

// 8j. The stored event finds its call in the report
const daytimeMatch = matchUnconfirmedEvent(
  { phone: planDay.insert.phone, occurred_at: planDay.insert.event_datetime },
  [
    {
      id: 5001,
      scenario_id: 115380,
      direction: "in",
      contact_phone_number: "70000000131",
      start_time: "2026-12-25 13:58:00",
      finish_time: "2026-12-25 13:59:10",
    },
  ],
  now,
)
assert.equal(daytimeMatch.status, "confirmed")
assert.equal(daytimeMatch.sessionId, "5001")
```

- [ ] **Step 3: Закоммитить и отправить**

```bash
cd /GKamion/cbx-callback-contact
git add deploy/gkamion/n8n/test-callback-intake.js \
  docs/superpowers/specs/2026-12-30-pvz-daytime-numa-intake-design.md \
  docs/superpowers/plans/2026-12-30-pvz-daytime-numa-intake.md
git diff --cached --stat
git commit -m "test(n8n): cover daytime callback fields numa and start_time"
git push gkamion feat/pvz-callback-daytime
```

- [ ] **Step 4: Убедиться в GitHub, что тест падает по нужной причине**

```bash
R=blackshaytan/chatbotx-gkamion
SHA=$(git rev-parse HEAD)
RUN=$(gh run list --repo $R --workflow gkamion-n8n-checks.yml --json databaseId,headSha --jq ".[] | select(.headSha == \"$SHA\") | .databaseId")
echo "run: $RUN"
gh run watch $RUN --repo $R --exit-status
gh run view $RUN --repo $R --log-failed | rg "AssertionError|400|200"
```

Ожидается: красный шаг `Test callback intake`, `400 !== 200` на проверке 8a. Другая ошибка означает ошибку в тесте: исправить её до Task 2. Если `run:` пуст, прогон ещё не создан: повторить команду с `RUN=`. То же относится к Task 5.

---

### Task 2: Чтение `numa` и `start_time`

**Агент:** `generalPurpose` · **Модель:** `claude-haiku-5-5-thinking-high`

**Files:**
- Modify: `deploy/gkamion/n8n/callback-intake.js`

**Interfaces:**
- Consumes: `normalizePhone(value): string`, `MISS_REASONS: Set<string>`, `readField(sources, name): string`
- Produces: `readCallbackInput(webhook)` с прежней формой результата; внутренняя `readDaytimeFields(body): { phone: string, occurredAt: string }`

Файл встраивается в черновики до строки с экспортом. Не упоминать `module.exports` в комментариях и не добавлять `require` выше экспорта.

- [ ] **Step 1: Обновить комментарий в начале файла.** Заменить

```js
 * Confirmed webhook fields: phone, reason, datetime, callback_not_before, the
 * chat fields and the Bearer secret. No Novofon session id is confirmed yet, so
```

на

```js
 * Confirmed webhook fields: phone, reason, datetime, callback_not_before, the
 * chat fields and the Bearer secret. The daytime Novofon request sends `numa`
 * and `start_time` instead. No Novofon session id is confirmed yet, so
```

- [ ] **Step 2: Добавить константы** после `const NO_WRITE = "none"`:

```js
const DAYTIME_PHONE_RE = /^7\d{10}$/
const DAYTIME_START_RE = /^\d{10}$/
```

- [ ] **Step 3: Добавить функцию** перед `const readCallbackInput`:

```js
// The daytime Novofon request names the phone `numa` and the call start
// `start_time` (epoch seconds). Unusable values are empty.
const readDaytimeFields = (body) => {
  const phone = normalizePhone(body.numa)
  const startTime = String(body.start_time ?? "")
  return {
    phone: DAYTIME_PHONE_RE.test(phone) ? phone : "",
    occurredAt: DAYTIME_START_RE.test(startTime) ? startTime : "",
  }
}
```

- [ ] **Step 4: Использовать её в `readCallbackInput`.** Заменить начало функции до `callbackNotBefore` на

```js
const readCallbackInput = (webhook) => {
  const body = webhook.body || webhook
  const query = webhook.query || {}
  const headers = webhook.headers || {}
  const reason = readField([body, query, webhook], "reason")
  // Chat has its own contract and never uses the daytime names.
  const daytime = MISS_REASONS.has(reason)
    ? readDaytimeFields(body)
    : { phone: "", occurredAt: "" }
  return {
    authorization: String(headers.authorization || headers.Authorization || ""),
    reason,
    phone:
      normalizePhone(readField([body, query, webhook], "phone")) ||
      daytime.phone,
    occurredAt: body.datetime || webhook.datetime || daytime.occurredAt,
```

Остальные строки функции не менять.

- [ ] **Step 5: Закоммитить локально, без push**

```bash
cd /GKamion/cbx-callback-contact
git diff --stat
git add deploy/gkamion/n8n/callback-intake.js
git commit -m "fix(n8n): read numa and start_time from the daytime callback"
```

Ожидается: изменён один файл. Push делает Task 5 после ревью.

---

### Task 3: Документация

**Агент:** `generalPurpose` · **Модель:** `claude-haiku-5-5-thinking-low`

**Files:**
- Modify: `deploy/gkamion/n8n/README.md`
- Modify: `docs/superpowers/specs/2026-12-29-pvz-callback-daytime-intake-design.md`

- [ ] **Step 1: README, список полей.** Заменить

```markdown
  Bearer secret for chat. Unknown fields such as a session id are not read.
```

на

```markdown
  Bearer secret for chat. Unknown fields such as a session id are not read.
  The daytime Novofon request sends `numa` (phone) and `start_time` (call
  start, epoch seconds) in the body. They are used only for misses, and only
  when `phone` or `datetime` is missing.
```

- [ ] **Step 2: README, устаревшая фраза.** Заменить

```markdown
  event and never dialed until a report confirms its session. The daytime HTTP
  request still has no confirmed body format.
```

на

```markdown
  event and never dialed until a report confirms its session.
```

- [ ] **Step 3: Старая спецификация.** Перед строкой `Не подтверждено без тела запроса и без настроек HTTP-операции:` вставить абзац и пустую строку после него:

```markdown
Обновление 2026-12-30: причина дневного `400` найдена. Номер приходит в поле `numa`, время начала звонка — в `start_time`. Решение описано в `2026-12-30-pvz-daytime-numa-intake-design.md`. Список ниже сохранён как состояние на 2026-12-29.
```

- [ ] **Step 4: Закоммитить локально, после коммита Task 2**

```bash
cd /GKamion/cbx-callback-contact
git add deploy/gkamion/n8n/README.md docs/superpowers/specs/2026-12-29-pvz-callback-daytime-intake-design.md
git commit -m "docs(n8n): describe the daytime callback fields"
```

---

### Task 4: Ревью до CI

**Агент:** `generalPurpose`, `readonly: true` · **Модель:** `gpt-6.3-astra-medium`

**Вход:** спецификация, этот план и `git diff 512fd8be0272b99c5219f01e45b13d577ac2ad35..HEAD`. Ничего не запускать и не менять.

- [ ] **Step 1: Проверить по пунктам**

1. Для `after_hours` с `phone` и `datetime` результат `readCallbackInput` тот же, что раньше.
2. Для `client_chat_request` `numa` и `start_time` не влияют ни на одно поле.
3. `numa` и `start_time` читаются только из body.
4. Новые имена не совпадают с объявлениями в `callback-queue.js`, `novofon-reports.js`, `callback-metrics.js`, `callback-reconcile.js`, `callback-guard.js`, `callback-backfill.js`, `pvz-schedule.js`: при встраивании у файлов общая область видимости.
5. Значения из запроса попадают в SQL только через `sqlText`.
6. Каждый случай из §5 спецификации закрыт тестом, и тест падает, если убрать соответствующее правило.
7. В diff нет реальных телефонов, ключей и посторонних изменений.

- [ ] **Step 2: Вернуть вердикт.** `APPROVED` либо список: файл, строка, проблема, исправление. Замечания исправляет агент Task 2 отдельным коммитом, затем ревью повторяется.

---

### Task 5: Прогон в GitHub и черновики

**Агент:** `generalPurpose` · **Модель:** `gemini-3.8-flash-medium`

**Files:**
- Modify: `deploy/gkamion/n8n/novofon-pvz-callback.draft.json`, `novofon-callback-dispatcher.draft.json`, `novofon-callback-backfill.draft.json` — только заменой из артефакта

- [ ] **Step 1: Отправить исходники**

```bash
cd /GKamion/cbx-callback-contact
git push gkamion feat/pvz-callback-daytime
R=blackshaytan/chatbotx-gkamion
SHA=$(git rev-parse HEAD)
RUN=$(gh run list --repo $R --workflow gkamion-n8n-checks.yml --json databaseId,headSha --jq ".[] | select(.headSha == \"$SHA\") | .databaseId")
echo "run: $RUN"
gh run watch $RUN --repo $R --exit-status
gh run view $RUN --repo $R --json jobs --jq '.jobs[].steps[] | "\(.conclusion) \(.name)"'
```

Ожидается: все шаги `Test …` зелёные, красный только `Fail if generated drafts are stale`. Если упал тест, вернуть агенту Task 2 суть ошибки.

- [ ] **Step 2: Взять черновики из артефакта этого прогона**

```bash
D=$(mktemp -d)
gh run download $RUN --repo $R -n n8n-drafts-$SHA -D "$D"
ls "$D"
cp "$D"/novofon-pvz-callback.draft.json "$D"/novofon-callback-dispatcher.draft.json \
  "$D"/novofon-callback-backfill.draft.json deploy/gkamion/n8n/
git status --short
git diff --stat
```

Ожидается: изменены ровно три черновика.

- [ ] **Step 3: Закоммитить и получить зелёный прогон**

```bash
git add deploy/gkamion/n8n/novofon-pvz-callback.draft.json \
  deploy/gkamion/n8n/novofon-callback-dispatcher.draft.json \
  deploy/gkamion/n8n/novofon-callback-backfill.draft.json
git commit -m "chore(n8n): commit generated callback workflow drafts"
git push gkamion feat/pvz-callback-daytime
SHA=$(git rev-parse HEAD)
RUN=$(gh run list --repo $R --workflow gkamion-n8n-checks.yml --json databaseId,headSha --jq ".[] | select(.headSha == \"$SHA\") | .databaseId")
echo "run: $RUN"
gh run watch $RUN --repo $R --exit-status
```

Ожидается: все шаги зелёные. В отчёт — SHA и ссылка на прогон.

---

### Task 6: Сверка со спецификацией

**Агент:** `generalPurpose`, `readonly: true` · **Модель:** `claude-sonnet-5-6-medium`

- [ ] **Step 1:** Сопоставить каждый пункт §2, §3, §5 и §7 спецификации с кодом, тестом или документом. Результат — таблица «пункт → файл и строка → выполнено или нет».
- [ ] **Step 2:** Проверить, что в `novofon-pvz-callback.draft.json` относительно `512fd8be0` изменился только `jsCode` узла `Accept Callback`.
- [ ] **Step 3:** Проверить, что финальный прогон зелёный именно на текущем HEAD ветки.
- [ ] **Step 4:** Вернуть `READY` или список расхождений.

**Остановка.** Оркестратор показывает владельцу итог и просит Разрешение B.

---

### Task 7: Выкладка на прод

**Исполнитель:** оркестратор · только после Разрешения B

**Files:**
- Create на VPS, вне репозитория: `/root/rollback-pvz-numa-20261230/rollout.py`, `live-before.json`

**Условие:** ключ API n8n передан в переменной `N8N_API_KEY`, как при прошлой выкладке. В аргументы команд, файлы и вывод он не попадает. Если ключа нет, остановиться и спросить владельца.

- [ ] **Step 1: Создать каталог и скрипт**

```bash
install -d -m 700 /root/rollback-pvz-numa-20261230
```

`/root/rollback-pvz-numa-20261230/rollout.py`:

```python
"""Swap the code of one node in the live PVZ intake: backup, switch, rollback."""

import json
import os
import subprocess
import sys
import urllib.request
from pathlib import Path

API = "http://127.0.0.1:5678/api/v1/workflows/68WVK6d56OUU3RTk"
REPO = "/GKamion/cbx-callback-contact"
DRAFT = "deploy/gkamion/n8n/novofon-pvz-callback.draft.json"
BASE_SHA = "512fd8be0272b99c5219f01e45b13d577ac2ad35"
BASE_VERSION = "43700708-d57a-48a6-8f58-31c38dca379d"
BACKUP = Path("/root/rollback-pvz-numa-20261230/live-before.json")
NODE = "Accept Callback"


def call(method, url, body=None):
    request = urllib.request.Request(
        url,
        method=method,
        data=None if body is None else json.dumps(body).encode(),
        headers={
            "X-N8N-API-KEY": os.environ["N8N_API_KEY"],
            "Content-Type": "application/json",
        },
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


def accept_node(workflow):
    return next(node for node in workflow["nodes"] if node["name"] == NODE)


def code_of(workflow):
    return accept_node(workflow)["parameters"]["jsCode"]


def draft_at(sha):
    show = ["git", "-C", REPO, "show", f"{sha}:{DRAFT}"]
    return json.loads(subprocess.check_output(show))


def publish(workflow):
    call(
        "PUT",
        API,
        {
            "name": workflow["name"],
            "nodes": workflow["nodes"],
            "connections": workflow["connections"],
            "settings": {"executionOrder": "v1"},
        },
    )
    live = call("GET", API)
    if live["versionId"] != live.get("activeVersionId"):
        call("POST", API + "/activate", {})
        live = call("GET", API)
    assert live["active"], "workflow is not active"
    assert live["versionId"] == live["activeVersionId"], "new version is not live"
    assert code_of(live) == code_of(workflow), "live code differs"
    print("live version", live["versionId"])


def backup():
    live = call("GET", API)
    assert live["versionId"] == BASE_VERSION, "unexpected live version"
    assert live["activeVersionId"] == BASE_VERSION, "unexpected active version"
    assert code_of(live) == code_of(draft_at(BASE_SHA)), "live code has drifted"
    with open(os.open(BACKUP, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as file:
        json.dump(live, file, ensure_ascii=False)
    print("saved", BACKUP)


def switch(sha):
    saved = json.loads(BACKUP.read_text())
    assert call("GET", API)["versionId"] == saved["versionId"], "live has changed"
    code = code_of(draft_at(sha))
    assert "readDaytimeFields" in code, "wrong draft"
    accept_node(saved)["parameters"]["jsCode"] = code
    publish(saved)


if __name__ == "__main__":
    command = sys.argv[1]
    if command == "backup":
        backup()
    elif command == "switch":
        switch(sys.argv[2])
    elif command == "rollback":
        publish(json.loads(BACKUP.read_text()))
    else:
        raise SystemExit("backup | switch <sha> | rollback")
```

- [ ] **Step 2: Снять копию**

```bash
python3 /root/rollback-pvz-numa-20261230/rollout.py backup
```

Ожидается `saved …/live-before.json`. Любой `AssertionError` — остановка: прод отличается от ожидаемого.

- [ ] **Step 3: Переключить на SHA зелёного прогона из Task 5**

```bash
cd /GKamion/cbx-callback-contact
SHA=$(git rev-parse HEAD)
gh run list --repo blackshaytan/chatbotx-gkamion --workflow gkamion-n8n-checks.yml --json conclusion,headSha --jq ".[] | select(.headSha == \"$SHA\") | .conclusion"
date -u +%Y-%m-%dT%H:%M:%SZ | tee /root/rollback-pvz-numa-20261230/switched-at.txt
python3 /root/rollback-pvz-numa-20261230/rollout.py switch $SHA
```

Команду `switch` выполнять, только если предыдущая вывела `success`. Ожидается `live version <новая версия>`. При ошибке сразу выполнить Step 4.

- [ ] **Step 4: Откат, только при ошибке или по условиям Task 8**

```bash
python3 /root/rollback-pvz-numa-20261230/rollout.py rollback
```

Код вернётся к прежнему, но n8n присвоит ему новый id версии. События и заявки не удалять. `live-pvz.json` от прошлой выкладки не использовать.

---

### Task 8: Наблюдение

**Исполнитель:** оркестратор. Тестовые звонки и искусственные POST на прод не отправлять, ждать штатных запросов.

- [ ] **Step 1: Ответы webhook после переключения**

```bash
python3 - <<'PY'
from collections import Counter
from datetime import datetime
since = datetime.fromisoformat(
    open("/root/rollback-pvz-numa-20261230/switched-at.txt").read().strip().replace("Z", "+00:00"))
counts = Counter()
for line in open("/var/log/nginx/n8n.gkamion.ru.ssl.access.log"):
    part = line.split()
    if len(part) < 10 or "novofon/callback" not in part[9]:
        continue
    at = datetime.strptime(f"{part[0]} {part[1]}", "[%d/%b/%Y:%H:%M:%S %z]")
    if at >= since:
        counts[(part[9].partition("reason=")[2] or "chat", part[5])] += 1
print(dict(counts))
PY
```

Ожидается `('operators_no_answer', '200')`, без `400` и `5xx`. После ротации лога добавить предыдущий файл.

- [ ] **Step 2: События и строки, только количества**

```bash
SINCE=$(cat /root/rollback-pvz-numa-20261230/switched-at.txt)
docker exec n8n-n8n-postgres-1 psql -U n8n -d n8n \
  -c "SELECT reason, status, count(*) FROM novofon_callback_events WHERE event_key LIKE 'provisional:%' AND created_at >= '$SINCE' GROUP BY 1, 2;" \
  -c "SELECT count(*) AS stuck_unconfirmed FROM \"data_table_user_x06wOXN4fAjgekHO\" WHERE status = 'unconfirmed' AND \"createdAt\" < now() - interval '30 minutes';"
```

Число дневных `200` должно совпадать с числом событий, кроме повторов.

- [ ] **Step 3: Три контрольные точки**

1. Первый штатный дневной POST: `200` и новое событие.
2. Две сверки после него, то есть не раньше чем через 10 минут: событие `confirmed` либо понятная причина в `last_error`.
3. Первая ночь: `after_hours` по-прежнему `200`, и событие записано.

- [ ] **Step 4: Решение**

- Откат по Task 7 Step 4: дневной `400`, любой `5xx`, `200` без события, отказ ночного webhook или чата.
- Без отката, но с отдельной задачей на сверку: `stuck_unconfirmed` растёт между проверками.
- Всё в порядке: сообщить владельцу число дневных `200`, подтверждённых событий и зависших строк.

## Готово, когда

- прогон `GKamion n8n checks` зелёный на последнем коммите ветки;
- Task 4 вернул `APPROVED`, Task 6 — `READY`;
- после выкладки пройдены три контрольные точки Task 8.
