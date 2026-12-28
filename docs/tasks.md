# Staff tasks

Workspace members, API tokens (for example the Hermes agent) and, later, flows assign tasks to members or teams. Design: `docs/superpowers/specs/2026-10-17-team-tasks-design.md` and `docs/superpowers/specs/2026-12-20-tasks-manager-queue-design.md`.

## Data

- `Task` — title, description, status (`todo`, `in_progress`, `done`, `canceled`), priority (`low` … `urgent`), due date, reminder, one assignee (member **or** team), creator (`createdBySource` = `user` | `flow` | `api`, `createdByLabel` for tokens and flows). `requiresReview` is independent of status: a controlled task stays open until a supervisor accepts the result.
- `TaskWatcher` — members who follow the task. The author and a member assignee are added automatically.
- `TaskTarget` — links to a contact, a conversation, a client message (one per row). `messageId` has no foreign key (`Message` is sharded); it is accepted only with its `conversationId`.
- `TaskCallback` — one row per callback task (one per `externalRequestId` in the workspace): the request phone as received (`phoneRaw`) and normalized (`phoneNumber`, E.164 or `null` when unreadable), reason, request type, requested time and attempts. It is the source of the phone shown on the task, independent of `Contact.phoneNumber`.
- `InternalThread` / `InternalThreadMember` / `InternalMessage` — the task feed: comments and `system` events for changes of status, due date, assignee and priority, plus results and corrections. A result or deadline reason uses the system message's `text`; it is not an editable comment.
- `TaskRequest` — one active review or decision per task. `tasks.comments.list` exposes its immutable `systemEvent.type = "request"` entries with `requestId`, `revision` and `requestAction`. A decision never completes the task. Clarification pauses the supervisor's clock; a supplement resumes it. A new review after rework gets a new ID. While a request is active, direct completion and cancellation return `409`. A result recorded by an accepted review stays immutable; a later review is a new request.
- `TaskControlGrant` — only the owner grants or revokes supervision. A grant does not confer contact access or deletion rights. Revocation and member removal transfer pending reviews and decisions to the owner without restarting response time. An owner who submitted the request still cannot approve it. Control changes, requests for explanation and reopening appear in the feed as `systemEvent.type = "control"` with `controlAction`. Explanations do not start a decision timer.
- Execution time counts overdue **manager working hours**, excluding periods waiting for a supervisor. If the deadline passes while waiting, the old promise stays visible, but no overdue alert is claimed until a new deadline is agreed. Time already overdue before submission is retained. Legacy tasks without a known accounting boundary do not accrue invented history.

## Rules

- Everyone in the workspace sees every task. A member restricted to assigned contacts sees links to other contacts as `{ hidden: true }`.
- Author, assignee (or any member of the assignee team) and the owner may change a task. Only the author, the workspace owner, and a member with the `superAdmin` permission may delete it. The task card hides **Delete task** for everyone else. An unbound API token and a flow act with workspace authority. A token bound to a member acts as that member. Supervision is not implied by `superAdmin`, a support session, team membership or an unbound token.
- Work status, mandatory review and the current request are separate. `todo` / `in_progress` / `done` / `canceled` stay the work status. **On review** and **Needs a decision** are waiting states, not `done`. Clarification returns the task to the ordinary queue with **Needs clarification**. Mandatory review alone does not mean the task is waiting.
- Removing a member from the workspace, or deleting a team, hands their tasks to the workspace owner with a `system` feed entry.
- Callback tasks (`TaskCallback`): the request phone is visible to everyone who can see the task, even without permission to see contact phones. The contact name, conversation and cabinet link follow the usual contact rules. `Contact.phoneNumber` is never exposed on ordinary task views. An unreadable phone creates the task without a contact. A readable phone that matches several contacts leaves the task without a contact and sets `callbackContactsAmbiguous`.
- Due filters `today` / `tomorrow` / `week` and queue groups use the workspace time zone.
- Queue deadline groups exclude tasks waiting for a supervisor. Those tasks are returned in a separate `waiting` page, independent of the deadline. A request in clarification stays in the ordinary groups. The unfiltered list still includes every task. Supervisor counters (`review`, `decision`, `executorOverdue`, `controlled`, `responseOverdue`) may overlap and are not added together. A team task is counted on the team, not on each member.

### Comments (feed)

- **Mentions** — comment text may include `@[Display name](user:<userId>)` or `@[Team name](team:<teamId>)` (same tokens the web editor inserts). Parsed mentions appear on each comment as `mentions.userIds` / `mentions.teamIds`. **Mentioned members** are added as task watchers if they are not already watching. Team mentions expand to all members of that inbox team for notifications (see **Notifications**).
- **Edit** — the author may edit their comment within **24 hours** of posting. API tokens may edit comments they authored (`authorUserId` is null and `authorLabel` matches the token). System events cannot be edited.
- **Delete** — soft-delete. The author may delete within **24 hours**. The workspace **owner** and **API tokens** (workspace authority) may delete any comment at any time. System events cannot be deleted.

### Attachments

- Up to **10 files per comment**, each up to **25 MB**.
- **Two-step upload:** `tasks.attachments.upload` (multipart, one file) stores the object under `private/space/<workspaceId>/tasks/<taskId>/…` and returns `{ key, name, size, mimeType }`. Then `tasks.comments.create` (or the session API) passes `attachments: [{ key, name }]`. The server validates the key prefix and reads size/MIME from storage (`headObject`); clients cannot spoof metadata.
- **Download** — list/create/update responses expose a signed URL on each attachment (about **one hour**), served by `/media/task-attachment/<token>`. Objects are **not** public-read; nginx on GKamion returns **404** for direct `/storage/private/…` requests.

### Unread counts and read state

- **Unread** — non-system, non-deleted comments from **other** authors, created after the member’s `lastReadAt` on the task thread. Members who are not on the thread see `unreadCount: 0`.
- **`unreadCount`** is returned on task list/get in the **signed-in session API only** (personal state). There is **no** public `tasks.markRead` — same rationale as other per-user UI state (notification center): agents use list/get without implying another user’s read cursor.
- The web app calls the private **`markRead`** when the feed is viewed (throttled). Opening a task or receiving realtime updates refreshes counts in the task table without a full page reload.

## Interface

Signed-in staff use the session `tasksAPI` router (same service methods as the public API, plus `unreadCount` and `markRead`). Tabs map to list filters: **Mine** → `assigneeUserId` (current member), **Created by me** → `createdByUserId`, **Watching** → `watcherUserId`, **My teams** → `teamMemberUserId`, **All** → no tab filter. Additional filters: status (including `open`), priority, due (`overdue`, `today`, `tomorrow`, `week`, `none`), assignee, contact, conversation.

- **Tasks page** — `/space/[workspaceId]/tasks` opens **Queue → Mine**. Four groups show all overdue tasks, the rest of today, tomorrow, and tasks without a deadline. Each group pages independently (50 per page); its count is the full total. On mobile, select a group above the cards. Tasks without a visible conversation have dashed borders. **All** on a group opens the matching `bucket` in **List** without stale search, status, priority, assignee or due filters. Waiting requests sit above the columns with the reviewer, response deadline and client-risk flag. A clarification stays in the ordinary groups with **Supplement the question**.
- **Control** — `?view=control` is shown only when the server grants supervision. Four counters (**On review**, **Needs a decision**, **Overdue**, **On control**) plus a separate **Response overdue** counter open the matching records. The counters may overlap and are not added together. Employee and team rows, problem filters and the activity feed use the same metrics. A lost grant drops the cached control data and returns the member to **Mine**.
- **Review and decision** — every **Done** path opens the shared result form. An ordinary task may complete or submit a voluntary review. A controlled task may only submit a review. **Request a decision** asks a chosen reviewer; if none is available the form keeps the text and explains why. Supervisors accept or return a review, and approve, decline or clarify a decision. **Take request** is distinct from **Take task**. A `409` reloads the task and keeps the draft; it does not retry automatically.
- **Callback tasks** — the queue and list show the visible contact name and the request phone (phone only when no name is visible). The task card has a Client block with name, request phone, conversation link and the gkamion cabinet button when the contact is visible. For an ambiguous number it shows that several contacts were found.
- **List** — `?view=list` includes later deadlines. Search by title, visible contact name, or callback request phone, filter by assignee, status, priority and date. In either view, select a task to open its visible conversation or, if unavailable, its details. **More details** always opens the side sheet. The sidebar badge counts all my open tasks, including later deadlines.
- **Task card** — side sheet on the list via `?task=<id>`, or the direct page `/space/[workspaceId]/tasks/<taskId>` (same card; API `url` points here). Left: editable fields, links, watchers; **Take** for team-assigned tasks (assigns to the current member). Right: comment feed with **@ mentions** (members and teams), **file attachments**, edit/delete on own comments (within policy), and a composer that accepts text and/or files.
- **Create task** — title, assignee (defaults to the signed-in member), optional deadline. Quick choices: in 15 minutes, in an hour or tomorrow at 09:00 local time. Expand **More details** for description, watchers, reminder and priority. No conversation or contact is required.
- **Actions** — changing status to **Done** opens the same result form as the completion button. Presets fill editable text only. No answer or waiting for a supplier opens rescheduling instead. Review the linked reminder before saving. A missed deadline or clearing a deadline requires a reason. The result author can append a correction in the feed if they still have edit rights.
- **Contact panel** — **Tasks** block lists open tasks for the contact, **Create** opens the dialog with contact (and conversation when in inbox) prefilled; links open the task card or filtered task list.
- **Conversation header** — `?conversationId=<id>&task=<taskId>` shows the chosen open task only when its visible conversation matches. Without a selection, the nearest open task assigned to the member or their teams is shown. Completing a task keeps the chat open. Changing chats clears the old selection. The badge links to all open tasks for this conversation in List. **Back to tasks** returns to the originating view when opened from Tasks, otherwise to Queue.
- **Inbox message menu** — on an **incoming** client message (including comments), the message actions menu includes **Create task**. It opens the create dialog with a markdown **quote** of the message body (truncated to the task description limit) and prefilled links to the contact, conversation, and message. Outgoing messages and webchat preview without inbox context do not show the action. No new public API: the dialog calls existing `tasks.create` with `contactId`, `conversationId`, and `messageId`.
- **Staff chat message menu** — on any non-deleted staff message, a writable member can choose **Create task**. The description contains a markdown quote plus its author and date, and the dialog warns that the quote is visible to all workspace members. It intentionally creates no `TaskTarget` and no chat link: a direct chat must not be disclosed through a workspace-visible task. Agents use `chats.messages.list` followed by `tasks.create` to achieve the same result.

Lists and feeds refresh after mutations via TanStack Query invalidation (`useInvalidateTasks`) and **realtime** events (below).

### Realtime

The builder publishes workspace-wide party events (payload is ids only; clients refetch with their own permissions):

| Event | Payload | Typical client action |
|---|---|---|
| `taskChanged` | `{ taskId }` | Invalidate task list/detail (status, assignee, unread badge on row). |
| `taskCommentsChanged` | `{ taskId }` | Invalidate comment feed and task row unread count. |
| `notificationCreated` | `{ notificationId }` | Invalidate the signed-in member’s notification list and unread badge (user-targeted; not workspace-wide). |

Published after public and private comment/task mutations (not when tasks are reassigned to the owner on member removal). The integration worker also publishes `taskChanged` after a flow **Create task** step creates a task, so open Tasks pages refresh without reload. `notificationCreated` is sent only to each notification recipient after a row is inserted.

### Flow step: Create task

The **`createTask`** step lives inside the **Perform action** node (same menu as **Call API**). Configure it in the flow builder under **Create task**.

| Setting | Behavior |
|---|---|
| Title / description | Templates with contact/conversation variables; substituted and truncated to task limits (255 / 10 000) before create. Empty title after substitution → **error** output. |
| Assignee | **Member** (`userId`), **team** (`teamId`), or **Assigned to conversation** (fresh `Conversation.assignedUserId`, else assigned inbox team; no assignee → **error**). Default: conversation. |
| Due / reminder | Relative due (`amount` + minutes/hours/days) or none; optional reminder N minutes before due (requires a due date). |
| Priority | `low` … `urgent`. |
| Output field | Optional custom or bot field id; receives the new task id. Missing field or failed write → **success** anyway; worker logs a warning. |

The step always links the current **contact** and **conversation** (`messageId` is not set). The actor is `{ kind: "flow", label: <active flow name> }` (fallback label **Flow**). Outputs: **success** (result includes `taskId`) and **error** (assignee not in workspace, team missing or empty, conversation unassigned, empty title, or other create failure).

Like other non-idempotent flow steps, a retried flow job can run **Create task** again and create a duplicate task.

**Notifications:** the **integration** worker registers `registerNotificationRealtime()` (like the schedule worker), so assignees get **`notificationCreated`** in the bell without reload.

**Flow import:** `outputFieldId` is remapped; assignee `userId` / `teamId` are **not** remapped across workspaces (same as `autoAssignConversation`) — the step may take the **error** output after import.

## Notifications

Personal task alerts live in the **Notification** table (`workspaceId`, `userId`, `type`, `entityType` = `task`, `entityId`, `payload`, `readAt`). Deleting a task deletes its notifications in the same transaction.

### Types

| Type | When it is created |
|---|---|
| `taskAssigned` | Task created or assignee changes (member or every member of an assignee team). |
| `taskMentioned` | Comment create/update adds a new `@user` or `@team` mention (teams expand to members). |
| `taskCommented` | New comment on the task (watchers only; see below). |
| `taskStatusChanged` | Status changes (`payload.from` / `payload.to`). |
| `taskDueChanged` | Due date changes (`payload.from` / `payload.to`). |
| `taskReminder` | Scheduled reminder time is reached (assignee or assignee team). |
| `taskOverdue` | Due date passed while status is `todo` or `in_progress` (assignee/team plus task author). Waiting tasks are not claimed. |
| `taskRequestAssigned` | A review or decision is submitted to a supervisor. |
| `taskRequestTaken` | Another supervisor claims the request. |
| `taskRequestOverdue` | The supervisor response limit has elapsed. One repeat notice is sent. |
| `taskRequestAnswered` | The supervisor accepted, returned, approved or declined the request. |
| `taskRequestClarification` | The supervisor asked the assignee to clarify a decision. |
| `taskRequestSupplement` | The assignee supplemented a clarified question. |
| `taskIntervention` | A supervisor reassigned, rescheduled, changed priority, asked for an explanation, changed review, or reopened the task. |

Comment notifications include a short `payload.excerpt` (mentions rendered as `@Display name`).

### Recipients

- **One notification per member per action.** If several events fire together, the highest-priority type wins: `taskMentioned` > `taskAssigned` > `taskStatusChanged` > `taskDueChanged` > `taskCommented`. A comment that both mentions someone and notifies watchers therefore sends **`taskMentioned`**, not a separate `taskCommented`, to that person.
- **Actor excluded** — the member who performed the action (`actorUserId`) never receives a notification for that action. System/API actors (`actorUserId` null) do not suppress anyone.
- **Watchers** receive `taskCommented`, `taskStatusChanged`, and `taskDueChanged`. Mentioned users on the same comment are excluded from `taskCommented` (they already get `taskMentioned`).
- Only **current workspace members** are eligible; non-members are dropped.

### Preferences

Per-member toggles live in `WorkspaceMember.notificationTypes` next to existing notification keys. **Missing key = enabled.** When a type is disabled, **no row is created** (the in-app bell is the only delivery channel for stage 4). The profile menu **Notifications** dialog exposes all fourteen task types; changes save immediately.

### Reminders and overdue

- Worker schedule **`taskDueScan`** runs **every minute** under a distributed lock and calls `notificationService.processDueTaskNotifications`, which claims tasks in batches (`claimDueReminders` / `claimOverdue` set `remindedAt` / `overdueNotifiedAt` in the same `UPDATE … RETURNING`). The `team_task_notifications` migration stamps both flags on tasks already past their reminder/due time, so the first scan after deploy does not notify the backlog.
- Each task is notified **at most once** per reminder or overdue cycle until the due/reminder fields change (task updates clear the corresponding flag so a moved due date can fire again).
- **`withBlockedOwnerGuard`** skips notification delivery for blocked owners (same pattern as broadcasts). The claim flag is set **before** that guard runs, so a blocked workspace **does not** get that reminder/overdue notification and will not retry until the schedule is reset by editing the task.
- Completed/canceled tasks are not claimed. **`purgeOldNotifications`** (daily) deletes rows older than **90 days** in batches.

### In-app center

Signed-in members use the private **`notificationsAPI`** (`list`, `countUnread`, `markRead`, `markAllRead`, `getPreferences`, `updatePreferences`) — same service methods as the worker/task hooks, scoped to `context.user.id`. The sidebar **bell** (above the profile menu) shows unread count, a popover list, **Mark all read**, and navigation to the task on click (marks read). Realtime **`notificationCreated`** refreshes the list without reload (`useInvalidateNotifications`). Deploy **`apps/realtime`** together with builder when shipping notification center changes so `REALTIME_EVENT_TOPICS` includes `notificationCreated` on the workspace party.

There is **no public API** for the notification center or personal notification settings (spec section 6): these are per-user UI state, like `tasks.markRead`, not workspace-token operations for agents.

## API

Public operations under the `tasks` token scope: `tasks.queue`, `tasks.list`, `tasks.count`, `tasks.get`, `tasks.create`, `tasks.update`, `tasks.complete`, `tasks.correctResult`, `tasks.take`, `tasks.delete`, `tasks.addWatcher`, `tasks.removeWatcher`, `tasks.comments.list`, `tasks.comments.create`, `tasks.comments.update`, `tasks.comments.delete`, `tasks.attachments.upload`, `tasks.reviewers`, `tasks.submitRequest`, `tasks.claimRequest`, `tasks.replyRequest`, `tasks.supplementRequest`, `tasks.intervene`, `tasks.controlSummary`, `tasks.controlPerformance`, `tasks.controlItems`, `tasks.controlActivity`, `tasks.controlSettings`, `tasks.updateControlSettings`, `tasks.setControlGrant`, `tasks.createCallback`, `tasks.relinkCallbackContacts`.

- **Callback** — `POST /v1/tasks/callback` (`tasks.createCallback`) needs both the `tasks` and `contacts` scopes. Required: `externalRequestId`, `phone`, `assigneeUserId`, `reason`, `requestType` (`operators_no_answer`, `after_hours`, `client_chat_request`), `requestedAt`, `attempts`. Optional: `contactId`, `conversationId` (must belong to `contactId` when both are given). It creates the one high-priority task for `externalRequestId` and links the contact found by phone, or creates a phone-only contact. Title is always «Обратный звонок не выполнен». Repeating an open request updates reason and attempts without a new notification; a closed task is unchanged. The response is the normal task resource plus `url` and `callback`. The assignee must be a workspace member. Linking the contact to a gkamion client runs as a background job after creation; an unavailable gkamion does not roll back the task.
- **Callback relink** — `POST /v1/tasks/callback/relink` (`tasks.relinkCallbackContacts`) needs the `tasks` scope and refuses member-bound tokens. `dryRun` is required; `dryRun: true` writes nothing. It repairs open callback tasks that lack callback data or a contact, reading the phone from the task description. Closed tasks are not touched. It returns counters and one outcome per task. It is hidden from MCP `tools/list`; reach it through `search_tools` → `call_tool`.
- **Status** — these operations are implemented. The production migration, deploy and switch of the live n8n callback flow are not done and need owner approval; until the switch, the old `POST /v1/tasks` path creates tasks without a contact. See [the design](superpowers/specs/2026-12-28-callback-task-contact-link-design.md).

- **Queue** — `GET /v1/tasks/queue` returns `asOf`, `timezone`, `tomorrowStart`, `nextDayStart`, four `groups` of open tasks and the first `waiting` page. Each group has `bucket`, `total`, `data`, `page`, `pageCount`. Request one group with `bucket` to page it independently, e.g. `?bucket=overdue&page=2&perPage=50&asOf=2026-12-21T10:00:00.000Z`. Further waiting pages use `tasks.list` with `waiting=true`. For pages after the first, pass the first response's `asOf` to keep deadline boundaries fixed. This does not freeze task edits or permissions. Omit `asOf` to refresh the queue. Tasks due after tomorrow are only in the list. Workspace tokens have no personal “Mine” tab: pass an explicit member or team filter.
- **List / count filters** (same set): `status`, `priority`, `due`, `bucket`, `q` (literal substring of title, visible contact name, or callback request phone; never `Contact.phoneNumber`), `assigneeUserId`, `assigneeTeamId`, `createdByUserId`, `watcherUserId`, `teamMemberUserId` (tasks assigned to any team the member belongs to), `contactId`, `conversationId`, `requestState` (`review`, `decision`, `clarification`, `none`) and `waiting`. `waiting` cannot combine with `bucket`. `tasks.list` returns `{ data, pageCount }`; `tasks.count` returns `{ total }`.
- **Personal token** — the owner binds a named non-default token whose only scope is `tasks` to one live member, in the signed-in session API. That token then acts as the member on every task route, including reads and the older mutations. An unbound token keeps workspace authority and cannot call reviewers, requests, interventions, control metrics, settings or grants. Revoking the binding deletes the token; it does not fall back to workspace authority. Member permission updates cannot grant supervision.
- **Requests** — `tasks.reviewers` lists the owner and granted supervisors. The assignee submits with `tasks.submitRequest`. A supervisor claims, replies or the assignee supplements with the request id and `revision` from `tasks.get`. A stale revision returns `409`. Missing rights return `403`.
- **Control** — `tasks.intervene` changes assignee, priority, deadline, explanation, review flag or reopens a completed task. `tasks.controlSummary`, `tasks.controlPerformance`, `tasks.controlItems` and `tasks.controlActivity` require supervision. `tasks.updateControlSettings` and `tasks.setControlGrant` require a caller that represents the owner.
- **Due dates** use the workspace time zone. `due=today` and `due=tomorrow` select full calendar days. For open tasks only, use `bucket=overdue` (before now), `bucket=today` (now inclusive until midnight exclusive), `bucket=tomorrow` (next calendar day), or `bucket=none` (no due date). A task due earlier today matches `due=today` and `bucket=overdue`, not `bucket=today`. Do not combine `bucket` with `due` or a closed status.
- **Reschedule** — `tasks.update` requires `reason` when removing a deadline or changing an overdue deadline. A linked reminder keeps its offset unless `remindAt` is supplied. If the new reminder has passed, choose a future time or send `remindAt: null`. Removing the deadline removes its linked reminder. Reasons appear on the `due` event.
- **Complete** — `POST /v1/tasks/{id}/complete` accepts an optional `result` for workspace tokens; signed-in users must supply it and cannot close via `update`. Supplied results and reasons must contain 1–10,000 characters after trimming. The task and its feed events commit together. Repeating completion does not duplicate the result.
- **Correct result** — `POST /v1/tasks/{id}/results/{messageId}/corrections` with `result` appends a `system` event with `systemEvent.correctionOf` pointing to the original `result` event from `tasks.comments.list`. Only the original member or API token with current edit rights can correct it. The original text and completion time remain unchanged. A result tied to a review request cannot be corrected. An ordinary correction updates the feed and last action only; it does not change `completedAt` or the done-today count.
- **Take** — `POST /v1/tasks/{id}/take` with body `userId` (member who claims an open team task; must belong to the assignee team). The web UI passes the signed-in member. A competing claim cannot overwrite the first assignment.
- **Comments** — create accepts optional `text` (mention format above) and/or `attachments` from the upload step. Update changes `text` only. List returns newest first (comments and `system` events).
- **Upload** — `POST /v1/tasks/{id}/attachments` multipart body (field `file`, one file, max 25 MB).
- **Response fields** — each task includes `url` (web app link to `/space/<workspaceId>/tasks/<id>`), `commentCount`, `rescheduleCount`, `initialDueAt`, `requiresReview`, `needsNewDue`, `request` (`id`, `revision`, `kind`, `phase`, `respondBy`, `warningAt`), `risk`, `needsClarification`, `executorOverdue`, `channel` (null if hidden, missing or ambiguous), `callback` (request phone and details for callback tasks, null otherwise) and `callbackContactsAmbiguous`. Each target includes `label` (contact `fullName` when the contact link is visible; otherwise `null`). Each comment attachment includes a short-lived signed `url`.
- **Working calendars** — the workspace time zone has separate manager and supervisor weeks. Defaults: supervisors Monday–Friday 09:00–18:00; managers Monday–Friday 09:00–19:00 and Saturday 11:00–16:00. The response limit is 120 working supervisor minutes, with a warning from minute 60. Intervals start inclusive and end exclusive. Examples: Monday 14:00 → Monday 16:00; Friday 17:30 → Monday 10:30; Friday 18:30 and Saturday 12:00 → Monday 11:00. On Saturday the manager works and the supervisor clock does not. Queue **tomorrow** is the next calendar day, not the next shift.
- **Concurrency** — submit, claim, reply, supplement, intervene, complete and take run in one transaction with the feed event and the notification outbox. Two claims, two replies, or a completion racing a review produce one winner. The loser receives `409` and must reload `tasks.get` before another attempt. A failed feed insert rolls the transition back.

`tasks.list`, `tasks.create` and `tasks.createCallback` are in the MCP default tool set. `tasks.count`, `tasks.take`, comment update/delete, attachment upload, `tasks.relinkCallbackContacts` and other task operations are available via CLI commands or MCP `search_tools` → `call_tool`.

The **Create task** flow step is part of flow configuration: publish or update drafts with `flows.publish` / `flows.updateDraft` (`createTask` in a `performAction` node’s `steps`). No new token scopes or public operations were added for the step itself.

## Activation

Apply the compatible schema, then the server that rejects review bypasses, then the worker, then the UI, then allow putting tasks on control. On rollback, forbid new control flags and new voluntary requests, and keep handling current requests, resubmission after rework, and completion of already controlled tasks. Do not roll the server back to a version that ignores review, and do not delete history. Production migration, deploy and this activation order need a separate owner approval.

## Not yet

- **Later cleanup** — orphan attachment objects after unused uploads and files on deleted tasks (upload keys are validated on comment create but not garbage-collected yet).
- **Web push** for task notifications (stage 5); **staff MAX bot** channel (stage 6); **60s coalescing** / `notificationDispatch` queue (stages 5–6).
