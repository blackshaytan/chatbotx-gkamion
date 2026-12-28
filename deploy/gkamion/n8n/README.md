# Novofon manager callback drafts

Inactive copies of the live callback workflows. Do not import over the active
workflows until rollout is approved.

- `pvz-schedule.js` is the single schedule calculator used by both drafts.
- `callback-queue.js` holds accept, claim, retry and verify transitions.
- A failed callback request (max attempts, missing report, expired, or a call
  stuck without a session) first gets status `task_pending`. The next dispatcher
  run creates the staff task through `tasks.createCallback` and only then marks
  the row `failed`. If the API errors, the row stays `task_pending`, every run
  retries it, and the alert carries no phone.
- A missed call window is different: the row stays `pending` so dialing goes on,
  and the same run creates the task. On an API error the row is left unchanged.
- `CHATBOTX_CALLBACK_TASK_URL` points at `POST /v1/tasks/callback`; the token
  needs the `tasks` and `contacts` scopes. `externalRequestId` is
  `novofon-callback:<row.id>`, so one request keeps one task.
- `pvz-schedule.seed.json` is the weekly Konkovo calendar plus New Year dates.
- Tokens stay in n8n env: `NOVOFON_DATA_API_TOKEN`, `MANAGER_CALLBACK_SECRET`,
  `NOVOFON_CALLBACK_SCENARIO_ID`, `NOVOFON_VIRTUAL_PHONE`,
  `NOVOFON_OPERATOR_GROUP_ID`, `CHATBOTX_CALLBACK_TASK_URL`,
  `CHATBOTX_CALLBACK_TASK_TOKEN`, `CHATBOTX_CALLBACK_TASK_USER_ID`,
  `CALLBACK_ALERT_URL`. Drafts never embed a token.
- The draft webhook path is `novofon/callback-draft` so it cannot replace the
  live `novofon/callback` listener before rollout.
- `schema.sql` lists additive columns. Apply them only during rollout.

Checks without real calls:

```bash
node deploy/gkamion/n8n/test-pvz-schedule.js
node deploy/gkamion/n8n/test-callback-queue.js
python3 deploy/gkamion/n8n/build-draft-workflows.py
node deploy/gkamion/n8n/test-dispatcher-payload.js
```
