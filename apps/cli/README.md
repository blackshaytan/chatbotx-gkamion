# ChatbotX CLI

CLI for interacting with the ChatbotX API.

Commands are automatically generated from the ChatbotX public API spec — no manual update needed when new APIs are added.

---

## Installation

```bash
npm install -g chatbotx
# or
pnpm install -g chatbotx
```

---

## Setup

### 1. Set API Configuration

Before running any command, save your API key and URL:

```bash
chatbotx config set --apiKey <yourApiKey> --apiUrl <yourApiUrl>
```

- `--apiKey` — Workspace API key (found in ChatbotX Settings → Developer → API Keys)
- `--apiUrl` — Base API URL of your instance, e.g. `https://app.chatbotx.io/api`

You can also set them individually:

```bash
chatbotx config set --apiKey <yourApiKey>
chatbotx config set --apiUrl https://app.chatbotx.io/api
```

Or via environment variables:

```bash
export CHATBOTX_API_KEY=your_api_key
export CHATBOTX_API_URL=https://app.chatbotx.io/api
```

For local dev with a self-signed certificate:

```bash
chatbotx config set --allowSelfSignedCert true
# or
export CHATBOTX_ALLOW_SELF_SIGNED_CERT=true
```

### 2. Global Options

Available on every command:

| Option | Description |
|---|---|
| `--apiKey` | Override API key for this run |
| `--apiUrl` | Override API URL for this run |
| `--allowSelfSignedCert` | Disable TLS cert validation |
| `--refresh-spec` | Force re-fetch the OpenAPI spec (clears cache) |

---

## Commands

### `config`

```bash
chatbotx config set --apiKey <key> --apiUrl <url>
```

---

### `members`

```bash
chatbotx members list                                # List workspace members
                                                     # [--page --perPage --sort --keyword]
chatbotx members get <memberId>                      # Get workspace member
```

---

### `channels` (dead — do not use)

`channelsPublicRouter` (`/v1/channels/api/*`) is gated by a channel token, not a workspace token, so `isWorkspaceTokenOperation` filters every one of its operations out of the CLI. There is no `chatbotx channels` command; running one silently no-ops (exit 0, no error). Use `chatbotx inboxes list` instead — verified live against a running instance (`chatbotx channels --help` shows no `channels` group at all; `chatbotx inboxes --help` shows `list`).

```bash
chatbotx inboxes list                                # List connected inboxes
```

---

### `teams`

```bash
chatbotx teams list                                  # List teams
chatbotx teams get <id>                              # Get team
chatbotx teams create --name <name>                  # Create team
chatbotx teams update <id> --name <name>              # Update team
chatbotx teams delete <id>                            # Delete team
chatbotx teams member add <id> --userIds <userIds>    # Add members to team
chatbotx teams member delete <id> --userIds <userIds> # Remove members from team
```

---

### `tags`

```bash
chatbotx tags list                                   # Get all tags [--name --folderId --sort]
chatbotx tags create --name <name>                   # Create tag [--folderId]
chatbotx tags get <idOrName>                         # Get tag
chatbotx tags update <id> --name <name>              # Rename tag [--folderId to move it]
chatbotx tags delete <id>                            # Delete tag
```

---

### `custom-fields`

```bash
chatbotx custom-fields list                          # Get all custom fields [--name --folderId --sort]
chatbotx custom-fields create --name <name> --type <type>  # [--description --folderId]
chatbotx custom-fields get <idOrName>                # Get custom field
chatbotx custom-fields update <id> --name <name>     # [--description --folderId]
chatbotx custom-fields delete <id>
```

---

### `bot-fields`

```bash
chatbotx bot-fields list                             # Get all bot fields [--name --folderId --sort]
chatbotx bot-fields create --name <name> --type <type> --value <value> --description <description>
                                                     # [--folderId]
chatbotx bot-fields update --fields <fields>         # Set multiple bot field values, by id or name
                                                     # fields: JSON array of {id,value} or {name,value}
chatbotx bot-fields get <idOrName>                   # Get bot field
chatbotx bot-fields edit <idOrName>                  # [--name --type --description --folderId --value]  PATCH: omitted fields stay
chatbotx bot-fields set <idOrName> --value <value>   # Set one bot field value (PUT /v1/bot-fields/{idOrName})
chatbotx bot-fields delete <idOrName>                # Delete the bot field (definition and value)
chatbotx bot-fields reset <idOrName>                 # Clear one bot field value, keep the field
chatbotx bot-fields bulk-reset --ids <ids>           # Clear up to 100 bot field values by id
```

---

### `contacts`

The `<identifier>` parameter (`packages/business/src/contact/utils.ts` `parseContactIdentifier`, called via `contactService.resolveIdByIdentifier`) requires one of these prefixes — a bare value or unrecognized prefix throws `404 Invalid identifier format`:

| Format | Example | Lookup by |
|--------|---------|-----------|
| `id:<value>` | `id:123456789` | Contact ID |
| `email:<value>` | `email:user@example.com` | Email address |
| `phone:<value>` | `phone:+84708123123` | Phone number |

```bash
# Basic CRUD
chatbotx contacts list                               # [--page --perPage --sort --keyword --contactFilter]
chatbotx contacts create --email <email>             # [--phoneNumber --contactId --firstName --lastName]
chatbotx contacts count                              # Count matching filter [--page --perPage --sort --keyword --contactFilter]
chatbotx contacts get <identifier>
chatbotx contacts update <identifier>
chatbotx contacts delete <identifier>
chatbotx contacts upsert add <identifier>            # Insert or update by identifier
chatbotx contacts import --fileId <fileId> --channel <channel> --inboxId <inboxId>
                                                     # [--timezone --countryCode]
chatbotx contacts block <identifier>
chatbotx contacts unblock <identifier>
chatbotx contacts filter-fields                      # Field/operator reference for --contactFilter

# Discover IDs accepted by contactFilter.commentedOnPost
chatbotx channel-posts list                           # [--limit --search --cursor]
chatbotx channel-posts options-by-ids --ids <ids>     # Resolve saved-filter post labels

# Imports & exports
chatbotx contacts import-template                    # CSV template as text [--language]
chatbotx contacts imports-upload-url --fileName <name> --mimeType <mime> --fileSize <bytes>
                                                     # Returns fileId + presigned PUT URL
chatbotx contacts imports-files-headers <fileId>      # Column headers + suggestedColumnMap (spread into contacts import)
chatbotx contacts imports                            # [--page --perPage --status --keyword --sort]
chatbotx contacts find-by-imports <id>                # Get one import job
chatbotx contacts export --fields <fields>            # [--contactIds --exportAll --filter]
chatbotx contacts find-by-export-files <fileId>       # Poll export status/download URL

# Bulk
chatbotx contacts bulk-tags --contactIds <contactIds> --tags <tags>
chatbotx contacts bulk-tags-remove --contactIds <contactIds> --tags <tags>
chatbotx contacts bulk-delete --contactIds <contactIds>
chatbotx contacts bulk-sequences --contactIds <contactIds> --sequenceIds <sequenceIds>
chatbotx contacts bulk-sequences-remove --contactIds <contactIds> --sequenceIds <sequenceIds>
chatbotx contacts bulk-tags-by-stats --source <broadcast|sequenceStep|commentAutomation> --eventType <event> --tags <tags>  # + --broadcastId | --sequenceId --stepId | --automationId

# Tags
chatbotx contacts tags list <identifier>             # Get all tags on a contact
chatbotx contacts tags update <identifier> --tags <tags>  # Replace all tags on contact
chatbotx contacts tag add <identifier> --tagIds <tagIds>
chatbotx contacts tag delete <identifier> --tagIds <tagIds>
chatbotx contacts by-name add <identifier> --tags <tags>  # Add tags by name (creates missing ones)

# Custom fields
chatbotx contacts custom-fields list <identifier>    # Get all custom fields from contact
chatbotx contacts custom-fields update <identifier> --operations <operations>
                                                     # Batch set/append/prepend/increase/decrease
chatbotx contacts custom-field get <identifier> <idOrName>
chatbotx contacts set-custom-field <identifier> <idOrName> --value <value>   # Set one custom field
chatbotx contacts custom-field delete <identifier> <idOrName>                # Clear ONE custom field
chatbotx contacts clear-all-custom-fields <identifier>                       # Clear EVERY custom field

# Notes
chatbotx contacts notes list <identifier>
chatbotx contacts notes update <identifier> <noteId> --text <text>
chatbotx contacts note add <identifier> --text <text>
chatbotx contacts note delete <identifier> <noteId>

# Sequences
chatbotx contacts sequences list <identifier>
chatbotx contacts sequences update <identifier> --sequenceIds <sequenceIds>  # Replace subscriptions
chatbotx contacts sequence add <identifier> --sequenceIds <sequenceIds>
chatbotx contacts sequence delete <identifier> --sequenceIds <sequenceIds>

# Channel identities
chatbotx contacts inboxes list <identifier>          # List per-channel contact-inbox connections
chatbotx contacts refresh-profile add <identifier> --contactInboxId <contactInboxId>
chatbotx contacts cabinet-link get <identifier>     # gKamion admin cabinet URL (by phone/email)

# Messaging & Automation
chatbotx contacts messages list <identifier>         # [--perPage --cursor]
chatbotx contacts message get <identifier> <messageId>
chatbotx contacts message send <identifier>          # [--text --files --mediaFile --mediaFileId --mediaFileIds
                                                     #  --products (JSON catalog products; ids from `products sendable`)
                                                     #  --flowId --nodeId --inboxId --clientId
                                                     #  --replyToMessageId --replyToMessageCreatedAt --isPrivateReply]
chatbotx contacts flow add <identifier> --flowId <flowId>  # [--inboxId]
chatbotx contacts auto-replie add <identifier> --keyword <keyword>  # [--inboxId] (group name is singular — CLI-generated, not a typo)

# Coupons
chatbotx contacts coupons list <identifier>          # List coupons issued to contact
```

---

### `conversations`

```bash
chatbotx conversations list                          # [--botCategory --assignedId --channel --status --keyword
                                                     #  --botEnabled --tags --handoverCategory --contactFilter --cursor --perPage --sort]
                                                     # --handoverCategory: JSON array, e.g. '["urgent","payment"]'
chatbotx conversations get <id>                      # Includes unreadCount, inboxActivityAt, handoverCategory, handedOverAt, managerJoinedAt
chatbotx conversations reply-channels get <id>       # Reply channel options + defaultInboxId for messages.create inboxId
chatbotx conversations assign add <id> --assignedId <assignedId>  # null clears the assignee
chatbotx conversations archive add <id>
chatbotx conversations unarchive add <id>
chatbotx conversations read add <id>
chatbotx conversations unread add <id>
chatbotx conversations follow add <id>
chatbotx conversations unfollow add <id>
chatbotx conversations enable-bot add <id>
chatbotx conversations disable-bot add <id>

# Messages
chatbotx conversations messages list <conversationId>  # [--perPage --cursor]
chatbotx conversations message get <conversationId> <messageId> --createdAt <createdAt>
chatbotx conversations flow-response get <conversationId> <messageId> --createdAt <createdAt>  # WhatsApp Flow answers, labelled
chatbotx conversations message send <conversationId>   # [--text --files --mediaFile --mediaFileId --mediaFileIds
                                                     #  --products (JSON catalog products; ids from `products sendable`)
                                                     #  --flowId --nodeId --inboxId --clientId
                                                     #  --replyToMessageId --replyToMessageCreatedAt --isPrivateReply]
chatbotx conversations messages update <conversationId> <messageId> --createdAt <createdAt> --newText <newText>
                                                     # [--newAttachmentPath --newAttachmentPublicUrl --newAttachmentMimeType
                                                     #  --newAttachmentName --newAttachmentSize --removeAttachment]
chatbotx conversations message delete <conversationId> <messageId> --createdAt <createdAt>
chatbotx conversations attribute add <conversationId> <messageId> --createdAt <createdAt>  # [--liked --hidden]
```

---

### `broadcasts`

```bash
chatbotx broadcasts list
chatbotx broadcasts get <idOrName>                   # Get broadcast
chatbotx broadcasts audience list <idOrName>         # Get broadcast audience (contacts) [--page --perPage]
chatbotx broadcasts contacts list <id> --eventType <eventType>  # Recipients by event (message:sent, message:seen, ...); returns total and conversationId
chatbotx broadcasts audience-preview                 # Count (total) and list a would-be audience before sending [--inboxIds --channels --contactFilter --page --perPage ...]
chatbotx broadcasts create --channel <channel> --subaction <subaction> --schedulesType <schedulesType>
                                                     # Cloud trial Messenger broadcasts: max 60/min and one active at a time
                                                     #   --schedulesAt <schedulesAt> --contactFilter <contactFilter>
                                                     #   [--flowId --templateId --integrationWhatsappId --integrationMessengerId
                                                     #    --templateParams --templateData --buttons --targets --inboxIds --saveAsDraft]
                                                     # templateParams: {"body.1":"Ann","header":"https://..."}; keys come
                                                     #   from `parameters` of the template's get route
                                                     # Either flowId or templateId required (not both); schedulesAt required
                                                     # when schedulesType is "future" and saveAsDraft is not true
chatbotx broadcasts update <id> --name <name>        # Rename only — use `draft update` to change the payload
chatbotx broadcasts draft update <id>                # Replace a draft's full payload — same fields as `create`
                                                     # (saveAsDraft false schedules it instead of saving as draft)
chatbotx broadcasts schedule add <id> --schedulesType <schedulesType>  # [--schedulesAt --sendRatePerMinute] move draft to scheduled
chatbotx broadcasts move-to-draft add <id>           # scheduled -> draft (404 unless status is scheduled)
chatbotx broadcasts stop add <id>                    # Stop a sending broadcast
chatbotx broadcasts resume add <id>                  # [--sendRatePerMinute] Resume a stopped (cancelled) broadcast
chatbotx broadcasts resend add <id>                  # Clone a sent/failed broadcast into a new scheduled one
chatbotx broadcasts duplicate add <id>               # Copy into a new draft, including targets/audience filter
chatbotx broadcasts delete <id>                      # Soft-delete (fails while status is sending)
chatbotx broadcasts preview-recurrence               # --recurrence <rule json> [--count]; next run times of a repeat rule
chatbotx broadcasts run-groups list <idOrName>       # Repeating broadcast's runs grouped by --groupBy day|week|month [--timezone --limit --cursor]
chatbotx broadcasts occurrences list <idOrName>      # Repeating broadcast's slots incl. skipped/missed and why [--from --to --limit --cursor]
chatbotx broadcasts skip-occurrence add <id>         # --dates YYYY-MM-DD,... and/or --occurrenceAts <ISO>,...; skip runs without pausing the series
chatbotx broadcasts restore-occurrence add <id>      # same flags; undo a skip (422 once a run started, nothing changes)
                                                     # Repeat: --schedulesType recurring --recurrence '{"frequency":"weekly","interval":1,
                                                     #   "weekdays":[1],"timeOfDay":"09:00","timezone":"Asia/Ho_Chi_Minh",
                                                     #   "startsOn":"2026-10-14","end":{"kind":"never"},"excludeDates":["2026-12-25"]}' (weekdays: 0 = Sunday)
```

---

### `flows`

```bash
chatbotx flows list                                  # [--page --perPage --active --name --folderId --startType --integrationWhatsappId --sort]  active defaults to true
chatbotx flows get <id>                              # Includes its versions
chatbotx flows create --name <name>                  # [--folderId --spec --nodes --edges --publish]
                                                     # spec: flow-spec DSL (see `schemas flow-spec`); nodes/edges: raw
                                                     # graph (mutually exclusive with spec); publish: create the first
                                                     # version immediately
chatbotx flows update <id>                           # [--name --active --enableInInbox]
chatbotx flows delete <id>
chatbotx flows duplicate add <id>                    # Copy the draft into a new flow
chatbotx flows publish add <id>                      # [--spec | --nodes --edges]  create a version from the draft
chatbotx flows validate --spec <spec>                # Compile/validate a flow-spec DSL without publishing
chatbotx flows draft update <id>                     # [--spec | --nodes --edges]  overwrite the draft in place
chatbotx flows versions list <id>                    # List immutable published versions, newest first
chatbotx flows import --fileId <fileId>              # [--folderId]  queue async import of an uploaded flow-export file
```

---

### `sequences`

```bash
chatbotx sequences list                              # [--page --perPage --sort]
chatbotx sequences get <id>                          # Includes its steps
chatbotx sequences create --name <name>              # [--folderId]  creates an empty sequence
chatbotx sequences update <id>                       # [--name --active]
chatbotx sequences delete <id>                       # Deletes the sequence and all of its steps
chatbotx sequences steps update <id> --order <order>  # Create (omit --stepId) or update (with --stepId) a step
                                                     # [--stepId --delayDays --delayMinutes --delayUnit
                                                     #  --specificDateTime --flowId --isActive --anytime
                                                     #  --sendTimeStart --sendTimeEnd --sendDays]
chatbotx sequences step delete <id> <stepId>         # Remove one step from the sequence
chatbotx sequences contacts list <id> <stepId> --eventType <eventType>  # Recipients by lifecycle event
                                                     # [--page --perPage]
```

---

### `saved-replies`

```bash
chatbotx saved-replies list
chatbotx saved-replies get <id>
chatbotx saved-replies create --shortcut <shortcut> --text <text>
chatbotx saved-replies update <id> --shortcut <shortcut> --text <text>
chatbotx saved-replies delete <id>
```

---

### `whatsapp`

```bash
chatbotx whatsapp templates                          # [--inboxId --integrationWhatsappId --status]
```

---

### `ai-agents`

```bash
chatbotx ai-agents list
chatbotx ai-agents get <id>
chatbotx ai-agents create --name <name> --prompt <prompt> --temperature <temperature>
                                                     #   --maxOutputTokens <maxOutputTokens> --isDefault <isDefault>
                                                     #   --messages <messages> --models <models> --tools <tools>
                                                     # messages: JSON array of {role,content}; models: JSON array of
                                                     # {provider,model} (or {kind:"openaiCompatible",integrationId,model})
                                                     # fallback list, first entry preferred; tools: JSON array of tool names
                                                     # [--webSearchAuthorizedDomains --isRichResponse]
chatbotx ai-agents update <id>                       # Same fields as create, all optional (partial update)
chatbotx ai-agents delete <id>
```

---

### `integrations`

```bash
chatbotx integrations list                           # List integrations
chatbotx integrations get <id>
chatbotx integrations status-token-errors            # Channel integrations with failed token refresh
chatbotx integrations find-by-ai --provider <provider>  # Get AI provider integration (GET only — connect/disconnect
                                                     # PUT/DELETE on the same path collide, see Known command-name collisions)
```

---

### `keywords`

```bash
chatbotx keywords list                               # List keywords (automated responses) [--type]
chatbotx keywords get <id>                           # [--type]  type: inbound|comment, default inbound
chatbotx keywords create --keywords <keywords>       # [--type --text --flowId --folderId]
                                                     # keywords: JSON array of phrases; text or flowId (not both)
chatbotx keywords update <id>                        # [--type --keywords --text --flowId --folderId]
chatbotx keywords status update <id> --status <status>  # [--type]  enable/disable without touching other fields
chatbotx keywords delete <id>                        # [--type]
```

---

### `triggers`

```bash
chatbotx triggers list                               # [--page --perPage]
chatbotx triggers get <id>                           # Includes real conditions/actions
chatbotx triggers create --name <name>               # [--folderId]  creates an empty trigger
chatbotx triggers update <id> --conditions <conditions> --actions <actions>
                                                     # Replaces the full condition/action set — JSON arrays
chatbotx triggers settings update <id>               # [--name --active]  name/active only, conditions untouched
chatbotx triggers delete <id>
```

---

### `webhooks`

```bash
chatbotx webhooks list
chatbotx webhooks get <id>                             # URL, active state and conditions
chatbotx webhooks create --name <name> --url <url> --conditions <conditions>
                                                     # conditions: JSON array of event conditions, at least one required
chatbotx webhooks update <id> --url <url> --conditions <conditions>  # Full replace; keep a condition's `id` to update it
chatbotx webhooks settings update <id>                 # [--name] [--active]
chatbotx webhooks delete <id>
chatbotx webhooks bulk-delete --ids <ids>
```

---

### `inbound-webhooks`

```bash
chatbotx inbound-webhooks list                       # Includes requestCount (all-time accepted requests)
chatbotx inbound-webhooks get <id>                   # Config + the secret endpoint URL
chatbotx inbound-webhooks create --name <name>       # Inactive; returns the endpoint URL
chatbotx inbound-webhooks update <id> --inboxResolution <json> --identifiers <json> --fieldMappings <json> --actions <json>
                                                     # Full replace; needs an inbox, >=1 identifier (channelUserId|phone|email|fullName, searched in that order) and >=1 mapping. JSON paths are stored as `$.…`. See `inbound-webhook-channels list`
chatbotx inbound-webhooks settings update <id>       # [--name] [--active]  activating needs a complete config (inbox, identifier, mapping)
chatbotx inbound-webhooks regenerate-token add <id>  # New URL; the old one stops working
chatbotx inbound-webhooks preview-mapping --payload <json> --inboxResolution <json> --identifiers <json> --fieldMappings <json>
                                                     # Dry run of a sample payload; shows contactLookup; writes nothing
chatbotx inbound-webhooks requests list <id>         # [--status --page --perPage]  delivery log, 30 days
chatbotx inbound-webhooks request get <id> <requestId>   # [--includePayload true]
chatbotx inbound-webhooks delete <id>
chatbotx inbound-webhooks bulk-delete --ids <ids>
chatbotx inbound-webhook-channels list               # Per-channel inbox identifiers, example paths and creationIdentities
```

---

### `error-logs`

```bash
chatbotx error-logs list                             # [--page --perPage --sort --keyword]
```

---

### `ads`

```bash
chatbotx ads conversion-rules                        # List Ads conversion rules
chatbotx ads create-conversion-rule --event <event> --conversionType <conversionType>
chatbotx ads find-by-conversion-rules <id>           # Get conversion rule
chatbotx ads update-conversion-rule <id>             # Update; `enabled` also enables/disables the rule
chatbotx ads delete-conversion-rule <id>
chatbotx ads funnel                                  # Get ad conversion funnel
chatbotx ads funnel-timeseries                       # Get daily ad conversion funnel
chatbotx ads capi-delivery                           # Get Conversions API delivery status
chatbotx ads conversions-export                      # Export conversion rows [--allChannels]
chatbotx ads ad-accounts list <channel>               # List channel ad accounts
chatbotx ads analytics-overview                      # Get ad analytics overview
chatbotx ads analytics-timeseries                    # Get daily ad analytics
chatbotx ads find-by-conversions <id>                # Get Ads conversion event
chatbotx ads custom-audiences                        # List custom audiences [--adAccountId]
chatbotx ads retarget-audiences                      # Sync retarget audience

# Messaging ad campaigns
chatbotx ads campaigns                               # List messaging ads
chatbotx ads create-campaign                         # Create messaging ad
chatbotx ads campaigns-retry <id>                    # Resume messaging ad creation
chatbotx ads campaigns-publish <id>                  # Publish messaging ad
chatbotx ads campaigns-pause <id>                    # Pause published messaging ad
chatbotx ads find-by-campaigns <id>                  # Delete messaging ad campaign/ad set/ad
chatbotx ads campaigns-insights                      # Get messaging ad insights (POST, adIds up to 500)
chatbotx ads campaigns-ad-accounts <channel> <integrationId>  # List integration ad accounts
chatbotx ads find-by-campaigns-ad-accounts <adAccountId>      # Get ad account details
chatbotx ads campaigns-upload-video                  # Upload campaign video
chatbotx ads campaigns-videos-status <videoId>       # Get campaign video status
chatbotx ads campaigns-messenger-pages               # List Messenger pages (whatsapp channel only)
chatbotx ads campaigns-prerequisites                 # Check messaging ads prerequisites
chatbotx ads connections                             # List messaging-ads connections for channel
chatbotx ads find-by-connections <channel> <integrationId>    # Disconnect messaging ads connection
```

---

### `ai-files`

```bash
chatbotx ai-files list                               # List AI knowledge-base files
chatbotx ai-files get <id>
chatbotx ai-files create --name <name>               # [--file --url] (exactly one required)
chatbotx ai-files delete <id>
```

---

### `ai-functions`

```bash
chatbotx ai-functions list
chatbotx ai-functions get <id>
chatbotx ai-functions create --name <name>
chatbotx ai-functions update <id>
chatbotx ai-functions delete <id>
```

---

### `ai-mcp-servers`

```bash
chatbotx ai-mcp-servers list
chatbotx ai-mcp-servers get <id>
chatbotx ai-mcp-servers create --name <name> --url <url>
chatbotx ai-mcp-servers update <id>
chatbotx ai-mcp-servers delete <id>
```

---

### `analytics`

All commands take a time range (`--from --to --timezone`); several also take `--granularity`.

```bash
chatbotx analytics contact-counts-per-day
chatbotx analytics new-contact-counts-per-day
chatbotx analytics blocked-contacts-per-day
chatbotx analytics blocked-contacts-count
chatbotx analytics new-contacts-count
chatbotx analytics contacts-count
chatbotx analytics active-contacts-count
chatbotx analytics contacts-by-dimension --dimension <country|channel|source>   # [--metric <new|total>]
chatbotx analytics messages-by-admin
chatbotx analytics human-agent-stats
chatbotx analytics conversation-handoffs
chatbotx analytics conversation-followups
chatbotx analytics conversation-archived
chatbotx analytics conversation-assigned
chatbotx analytics conversation-assigned-by-admin
chatbotx analytics unique-conversations-by-admin
chatbotx analytics bot-messages-by-result             # [--granularity]
chatbotx analytics bot-messages-with-response          # [--granularity]
chatbotx analytics bot-messages-no-response            # [--granularity]
chatbotx analytics bot-messages-ai-providers
chatbotx analytics messages-by-sender                  # [--granularity]
chatbotx analytics broadcasts-stats <broadcastId>       # Get broadcast stats
chatbotx analytics sequences-steps-stats <sequenceId> <stepId>  # Get sequence step stats
chatbotx analytics mac-active-count                    # No time range — current billing period
chatbotx analytics flows-stats <flowId>                # Get flow analytics
chatbotx analytics reset-flow-stats <flowId>           # Reset flow analytics
chatbotx analytics magic-links-stats --linkId <linkId>
chatbotx analytics magic-links-contacts --linkId <linkId>
chatbotx analytics ref-links-stats --linkId <linkId>
chatbotx analytics ref-links-contacts --linkId <linkId>
# Comment automation stats — any channel's automation id (fb/ig/threads/tiktok)
chatbotx analytics comment-automation-replies --automationId <id>        # Replies sent per day (--from --to: ISO with offset)
chatbotx analytics comment-automation-user-comments --automationId <id>  # [--keyword] [--page --perPage]
chatbotx analytics comment-automation-bot-replies --automationId <id>    # [--keyword] [--page --perPage]
chatbotx analytics comment-automation-errors --automationId <id>         # Failed replies (kept 30 days)
chatbotx analytics comment-automation-contacts --automationId <id> --eventType <eventType>  # No time range
```

---

### `appointment-calendars`

```bash
chatbotx appointment-calendars list
chatbotx appointment-calendars get <id>
chatbotx appointment-calendars create --name <name>
chatbotx appointment-calendars update <id>
chatbotx appointment-calendars active update <id> --active <active>
chatbotx appointment-calendars duplicate add <id>
chatbotx appointment-calendars delete <id>
chatbotx appointment-calendars availability list <id> --startDate <startDate> --endDate <endDate> --contactId <contactId>
```

---

### `appointment-external-calendars`

```bash
chatbotx appointment-external-calendars list          # Connected Google/Outlook calendars
chatbotx appointment-external-calendars delete <integrationId>  # Disconnect
```

---

### `appointment-reminders`

```bash
chatbotx appointment-reminders list                   # [--page --perPage --status]
```

---

### `appointments`

```bash
chatbotx appointments list                            # [--calendarId --tab --search --page --perPage]
chatbotx appointments get <id>
chatbotx appointments create --calendarId <calendarId> --contactId <contactId> --startAt <startAt> --inviteeTimezone <inviteeTimezone>
                                                       # [--conversationId]  (book appointment)
chatbotx appointments cancel add <id>
chatbotx appointments delete <id>
```

---

### `bot-simulator`

```bash
chatbotx bot-simulator link --webchatId <webchatId> --websiteUrl <websiteUrl>  # { url } — preview link for a website + webchat
```

---

### `capabilities`

```bash
chatbotx capabilities list                            # [--include --channel]  Discover workspace ids/names and channel flow policy
```

---

### `schemas`

```bash
chatbotx schemas flow-spec                            # JSON Schema for the flow-spec DSL
```

---

### `comment-automations`

Any channel's comment automation id (fb/ig/threads/tiktok).

```bash
chatbotx comment-automations accounts --type <messenger|instagram|instagramFacebook|threads|tiktok>  # Accounts an automation can be scoped to (pass one's inboxId on create/update)
chatbotx comment-automations missed-comment-run add <id>    # Process missed comments (last 7 days, single-post automations)
chatbotx comment-automations missed-comment-runs list <id>  # { inProgress } — poll until false
```

---

### `contact-scans`

```bash
chatbotx contact-scans status --inboxId <inboxId>     # Latest Automatic Customer Scan status for inbox
chatbotx contact-scans list                           # [--page --perPage]
chatbotx contact-scans create --inboxId <inboxId> --scanFromAt <scanFromAt>
```

---

### `coupon-topics` / `coupons`

```bash
chatbotx coupon-topics list                           # [--page --perPage]
chatbotx coupon-topics get <id>
chatbotx coupon-topics create --name <name>
chatbotx coupon-topics update <id>
chatbotx coupon-topics archive add <id>
chatbotx coupon-topics unarchive add <id>
chatbotx coupon-topics delete <id>
chatbotx coupons list                                 # [--topicId --status --usage --keyword --page --perPage]
chatbotx coupon-topics issue add <id> --contactId <contactId>       # Issue coupon to contact
chatbotx coupon-topics mark-used add <id> --contactId <contactId>   # Mark issued coupon as used
chatbotx coupon-topics bulk add <topicId> --codes <codes>  # Add coupon codes to a topic
chatbotx coupon-imports upload-url --fileName <name> --mimeType text/csv --size <bytes>
chatbotx coupon-imports create --topicId <id> --fileId <id>
chatbotx coupon-exports create                         # [--topicId --issueStatus --usageStatus --search]
chatbotx coupon-exports get <fileId>                   # Poll a CSV export and obtain its download URL
```

Coupons issued to a specific contact are listed via `contacts coupons list <identifier>` (see `contacts` above).
For CSV imports, use `coupon-imports upload-url`, upload the bytes directly to
the returned URL, then call `coupon-imports create`. MCP clients that only
support JSON tool calls should use `coupon-topics bulk add` instead.

`coupons list` also accepts legacy flags `--issueStatus`, `--usageStatus`, and
`--search`; do not send a legacy flag together with its corresponding PDF name.

---

### `dynamic-images`

```bash
chatbotx dynamic-images list                          # [--page --perPage --name]
chatbotx dynamic-images get <id>
chatbotx dynamic-images create --name <name>
chatbotx dynamic-images update <id>
chatbotx dynamic-images delete <id>
chatbotx dynamic-images enabled update <id> --enabled <enabled>
```

---

### `email-topics`

```bash
chatbotx email-topics list
chatbotx email-topics get <id>
chatbotx email-topics create --name <name>
chatbotx email-topics update <id>
chatbotx email-topics delete <id>
```

---

### `external-webhooks`

```bash
chatbotx external-webhooks list
chatbotx external-webhooks create --url <url> --event <event>  # [--provider make|n8n]
chatbotx external-webhooks delete <id>
```

---

### `facebook-lead-ads`

```bash
chatbotx facebook-lead-ads list
chatbotx facebook-lead-ads get <id>
chatbotx facebook-lead-ads create --pageId <pageId> --formId <formId>
chatbotx facebook-lead-ads update <id>
chatbotx facebook-lead-ads delete <id>
chatbotx facebook-lead-ads pages                      # List eligible Messenger pages
chatbotx facebook-lead-ads forms --pageId <pageId>    # List a page's lead forms
```

---

### `fb-comments`

```bash
chatbotx fb-comments list
chatbotx fb-comments get <id>
chatbotx fb-comments create
chatbotx fb-comments update <id>
chatbotx fb-comments delete <id>
chatbotx fb-comments bulk-delete --ids <ids>
chatbotx fb-comments facebook-posts                   # List eligible Facebook posts [--inboxId]
```

---

### `folders`

```bash
chatbotx folders list --folderType <tag|customField>  # [--parentId]
chatbotx folders create --name <name> --folderType <tag|customField>  # [--parentId]
chatbotx folders update <id> --name <name>
chatbotx folders delete <id>
```

---

### `google-ads`

Read-only (scope `ads`); recording conversions, retrying and connecting stay in the Google Ads settings UI.

```bash
chatbotx google-ads stats --from <YYYY-MM-DD> --to <YYYY-MM-DD>  # Conversion statistics [--tz --channel --conversionActionId]
chatbotx google-ads events                            # List conversion events [--status --channel --conversionActionId --since --until --page --perPage]
chatbotx google-ads connection                        # Connection status, consent and synced conversion actions
```

---

### `ig-comments`

```bash
chatbotx ig-comments list
chatbotx ig-comments get <id>
chatbotx ig-comments create
chatbotx ig-comments update <id>
chatbotx ig-comments delete <id>
chatbotx ig-comments bulk-delete --ids <ids>
chatbotx ig-comments instagram-media --variant <instagram|facebook>  # List eligible media [--inboxId]
```

---

### `ig-stories`

```bash
chatbotx ig-stories list                              # [--trigger <storyReply|storyMention>]
chatbotx ig-stories get <id>
chatbotx ig-stories create                            # --trigger storyReply (default, replies to your story) | storyMention (tagged in their story)
chatbotx ig-stories update <id>                       # trigger is fixed at creation
chatbotx ig-stories delete <id>
chatbotx ig-stories bulk-delete --ids <ids>
chatbotx ig-stories instagram-stories --variant <instagram|facebook>  # List eligible stories [--inboxId]
```

---

### `inboxes`

```bash
chatbotx inboxes list                                 # Connected inboxes; use `id` as `inboxId` elsewhere
chatbotx inboxes update <id> --markReadOnOutbound <true|false>
```

---

### `instagram-channels`

```bash
chatbotx instagram-channels list|get <id>
chatbotx instagram-channels settings list <id>         # Welcome flow, ice breakers, persistent menu
chatbotx instagram-channels settings update <id>       # Full replace; pushes to Instagram
chatbotx instagram-channels settings edit <id>         # PATCH: only the fields you send
chatbotx instagram-channels delete <id>                # Disconnect the account (works after the trial ends)
```

---

### `magic-links`

```bash
chatbotx magic-links list                              # [--keyword]
chatbotx magic-links get <id>
chatbotx magic-links create --name <name> --url <url>
chatbotx magic-links update <id>
chatbotx magic-links delete <id>
```

Click stats: `chatbotx analytics magic-links-stats --linkId <id>`.

---

### `media-library`

```bash
chatbotx media-library folders                        # List (GET) / create (POST) folders (names collide, see note)
chatbotx media-library find-by-folders <folderId>      # Rename (PUT) / delete+contents (DELETE), collide, see note
chatbotx media-library files-upload-url --fileName <fileName> --mimeType <mimeType>  # Get presigned upload URL
chatbotx media-library files                           # List (GET) / register uploaded file (POST), collide, see note
chatbotx media-library find-by-files <fileId>          # Get (GET) / delete (DELETE) file, collide, see note
chatbotx media-library files-favourite <fileId> --isFavourite <isFavourite>
chatbotx media-library files-access <fileId>           # Record file access
chatbotx media-library files-move --fileIds <fileIds>  # [--folderId]
```

---

### `inboxes` AI hand-over (Meta Business AI, scope `integrations`)

```bash
chatbotx inboxes settings list <inboxId>                  # AI hand-over settings + apply-to-all status (applyToAll)
chatbotx inboxes settings update <inboxId> --enabled --scheduleEnabled --timeRanges --gotoFlowId --returnMessage --pauseBotWaitingForStaff
chatbotx inboxes settings edit <inboxId>               # PATCH AI hand-over: only the fields you send, e.g. --enabled false
chatbotx inboxes apply-to-all add <inboxId> --applyToAllCustomers --message <text> --dryRun        # Count only
chatbotx inboxes apply-to-all add <inboxId> --applyToAllCustomers --message <text> --confirmCount <n>
chatbotx inboxes retry add <inboxId>                      # Retry the latest apply-to-all
chatbotx inboxes history list <inboxId>                   # [--page --perPage]
```

### Conversation thread control (scope `inbox`)

```bash
chatbotx conversations thread-control add <id> --contactInboxId <id> --action take|release|pass|sync
# --action sync only refreshes the stored thread owner from the channel
```

### Conversation hand-over by the external agent (scope `inbox`)

```bash
chatbotx conversations external-agent-handover add <conversationId> --reason "<text>" [--category <category>]
# Pauses the bot without automatic resume and saves the reason and category as a note. --category: urgent|return|payment|orderStatus|delivery|priceAndTerm|other (default other). Called by the external AI agent; see docs/external-agent.md

chatbotx conversations manager-callback add <conversationId> --purpose "<text>" --clientTone calm|tense|irritated|angry|unclear --importance low|normal|high|urgent --advice "<text>" [--phone <e164>]
# Queues a live manager callback and returns status plus clientMessage. Repeat clientMessage unchanged. --phone must be the contact card number or a number from this conversation. See docs/external-agent.md
```

### `workspace` settings (scope `settings`)

```bash
chatbotx workspace settings get                       # Get workspace settings
chatbotx workspace settings update --defaultReply --defaultReplyFrequency --smartResponseDelaySeconds --capiLimitedDataUse --logo
                                                    # also --targetCountry --language --timezone --brandColor --developmentMode
```

### `external-agent` (scope `settings`)

The external AI agent (Hermes) that answers client chats. See `docs/external-agent.md`.

```bash
chatbotx external-agent list                          # Get settings; null until configured. The name is derived as "list" but it returns one object
chatbotx external-agent update --enabled <true|false> --baseUrl <url> --apiKey <key> --inboxIds '["<inboxId>"]' --resumeAfterHours <1-720> --maxRunMinutes <1-240> --progressMessage <text> --botName <name> --signMessages <true|false> --announceManager <true|false>
                                                    # Only the flags you pass change; --inboxIds replaces the list ('[]' = no channels). Get inbox ids from `chatbotx inboxes list`. --botName is up to 40 characters (empty clears it). See docs/external-agent.md
chatbotx external-agent test                          # Health check of the Hermes address; stored as the last check
```

### `external-crm` (scope `ecommerce`)

Sync customer/order data from a trusted server and read it from an agent. See `docs/external-crm-sync.md` for matching and retry behavior.

```bash
chatbotx external-crm customers-sync --customer '{"externalCustomerId":"<gkamion-user-id>","email":"<email>","phoneNumber":"<phone>"}'
chatbotx external-crm notifications --externalCustomerId <gkamion-user-id> --eventId <idempotency-key> --text "<rendered text>" --messengerText "<messenger text>" --email <email> --emailSubject "<subject>" --externalOrderId <order-id> --statusId <number>
                                                    # Delivers the already rendered text. Customer id comes from customers-sync. Does not start a flow. Same eventId is one send.
chatbotx external-crm orders-events --eventId <stable-event-id> --externalCustomerId <gkamion-user-id> --externalOrderId <order-id> --eventType orderCreated|paymentReceived|statusChanged|itemStatusChanged --status <status> --statusId <number> --externalOrderItemId <item-id> --occurredAt <ISO-8601> --orderData '<json>'
                                                    # itemStatusChanged requires --externalOrderItemId. statusId starts published order-notification flows. orderData may include deliveryMethod, hasDebt, amount, itemSummary, billUrl, orderNumber, phone, email. See docs/external-crm-sync.md
chatbotx external-crm customers-orders --externalCustomerId <gkamion-user-id>
chatbotx external-crm orders-history --externalOrderId <order-id>
```

### `staff-assistant` (scope `settings`)

```bash
chatbotx staff-assistant list                        # Settings; null until configured
chatbotx staff-assistant update --enabled true --baseUrl <url> --apiKey <key> --botName <name> --apiTokenId <id>
chatbotx staff-assistant test                        # Health check, limited to once per 10 seconds
```

The token id can be obtained from `token.get`; the bound token must explicitly include the `chats` scope. The assistant acts with the full permissions of its token, independently of the employee's permissions. These operations are available through MCP search rather than the default tool set.

### `whatsapp` calls (scope `integrations`)

```bash
chatbotx whatsapp calls                              # [--activity --inboxId --agentUserId --cursor]
chatbotx whatsapp calls-recording <id>               # 15-minute signed playback URL
chatbotx whatsapp calls-transcript <id>
chatbotx whatsapp calls-summary <id>
chatbotx whatsapp calls-summary-providers            # Connected AI providers for a summary
chatbotx whatsapp calls-summary-generate <id> [--provider <provider>]  # Write/replace the AI summary; provider optional when only one is connected
chatbotx whatsapp templates-catalog-products         # [--keyword] Meta Catalog product search
chatbotx whatsapp-channels sync add <id>             # Sync WhatsApp templates from Meta
chatbotx whatsapp-channels dataset update <id> [--datasetId <id>]    # Set the CAPI dataset; omit --datasetId to create one (also instagram/messenger)
chatbotx whatsapp-channels test-event-code update <id> --testEventCode <code>         # "" clears it
chatbotx whatsapp-channels capi delete <id>                       # Disconnect CAPI (also instagram/messenger)
chatbotx whatsapp-channels test-event add <id> --messagingId <id>
```

### `channel-integrations`

```bash
chatbotx channel-integrations list                    # [--channel] Connected WhatsApp/Messenger/Instagram/Zalo/TikTok channels
chatbotx whatsapp-channels list|get <id>              # Same data per channel; also instagram-channels, tiktok-channels
chatbotx whatsapp-channels handover-resume-flow update <id> --handoverResumeFlowId <flowId|null>
```

### `connections`

```bash
chatbotx connection-providers list                    # Connect catalog: strategy + configFields per provider
chatbotx connections list
chatbotx connections get <id>
chatbotx connections create --provider <provider> --config <json>  # [--redirectUrl] token providers connect at once;
                                                      #   OAuth providers return a session to poll
chatbotx connections update <id> --displayName <name> # Rename
chatbotx connections delete <id>                      # Disconnect
chatbotx connections reconnect add <id>               # [--redirectUrl] new OAuth round trip for this connection
chatbotx connections refresh add <id>                 # Force-refresh the stored auth
chatbotx connections verify add <id>                  # Live health check
chatbotx connections pause add <id>                   # Switch off a channel that starts paused (MAX, ZZAP, DROM)
chatbotx connections resume add <id>                  # Switch it on: re-checks the token, subscribes the webhook
                                                      #   (only one system may serve a bot at a time)
                                                      #   ZZAP and DROM are polled, not webhook-driven; resume starts polling
chatbotx connections create --provider zzap \
  --config '{"secretText":"<api-key>","codeObject":"<code>","typeObject":"<type>"}'
                                                      # ZZAP shop; optional testMode, pollIntervalSeconds,
                                                      #   maxThreadsPerPoll, requestMinIntervalSeconds (>= 3)
chatbotx connections create --provider drom \
  --config '{"secretText":"<cookies>","sellerLogin":"<login>"}'
                                                      # DROM seller chat; secretText = Cookie-Editor JSON or a
                                                      #   Cookie header; optional pollIntervalSeconds (>= 15),
                                                      #   maxDialogsPerPoll, requestMinIntervalSeconds
                                                      #   Run the same create again to replace expired cookies
                                                      #   (the channel must be off or need reauth)
chatbotx connect-sessions get <id>                    # Poll an OAuth connect session
chatbotx connect-sessions target add <id> --targetIds <ids>  # Pick accounts of an awaiting_selection session
chatbotx connect-sessions delete <id>                 # Cancel a session
```

### `messenger-channels`

```bash
chatbotx messenger-channels list
chatbotx messenger-channels get <id>
chatbotx messenger-channels handover-resume-flow update <id> --handoverResumeFlowId <flowId|null>
chatbotx messenger-channels tag-sync update <id> --enabled <enabled>
chatbotx messenger-channels settings list <id>         # Welcome flow, persistent menu, personas, ice breakers
chatbotx messenger-channels settings update <id>       # Full replace; pushes to Facebook
chatbotx messenger-channels settings edit <id>         # PATCH: only the fields you send; personas take {name, profilePictureUrl}
chatbotx messenger-channels delete <id>                # Disconnect the Page (works after the trial ends)
```

---

### `messenger-personas`

```bash
chatbotx messenger-personas list                       # Personas across every connected page
```

---

### `leaderboards`

```bash
chatbotx leaderboards list                              # [--status --platform --keyword --page --perPage] with live counters + per-status summary
chatbotx leaderboards get <id>
chatbotx leaderboards default-rules --platform <platform>   # Recommended scoring rules to start `create` from
chatbotx leaderboards telegram-chats --inboxId <id>     # Telegram groups/channels (bot is admin) for scope.telegramChatIds
chatbotx leaderboards create --name <name> --platform <platform> --startsAt <iso> --endsAt <iso>   # Draft; --inboxId from `inboxes list` (--minigameId for gamification)
chatbotx leaderboards update <id>
chatbotx leaderboards delete <id>                       # Draft, paused or finished only
chatbotx leaderboards publish add <id>                  # Draft → active (starts scoring)
chatbotx leaderboards pause add <id>
chatbotx leaderboards start add <id>                    # Resume a paused leaderboard
chatbotx leaderboards finish add <id>                   # Freeze scores (also automatic at endsAt)
chatbotx leaderboards reset-point add <id>              # Danger: every score → 0 (active only)
chatbotx leaderboards top list <id>                     # [--limit] current top N with names
chatbotx leaderboards view-link list <id>               # [--contactId] public page URL (signed for that contact when given)
chatbotx leaderboards export add <id>                   # Queue participants CSV → fileId
chatbotx leaderboards find-by-exports <fileId>          # Export status + downloadUrl
chatbotx leaderboards trigger-reward add <id>           # Send the reward flow to the top N (finished only, once)
chatbotx leaderboards participants list <id>            # [--keyword --filter top10|top50|banned]
chatbotx leaderboards adjust add <id> <contactId> --delta <n> --reason <text>
chatbotx leaderboards ban add <id> <contactId>          # [--reason]
chatbotx leaderboards unban add <id> <contactId>        # [--reason]
chatbotx leaderboards reset <id> <contactId>            # One participant's score → 0
chatbotx leaderboards history list <id> <contactId>     # Score changes during the campaign (anti-cheat)
chatbotx leaderboards audit-log list <id>               # Manual adjustments, resets, bans
```

---

### `mini-apps` (scope `mini-apps`)

Mini Apps are WhatsApp Flow forms (Flow JSON 7.3) with a public web link for any channel. `customFieldMappings` (`{ "<input name>": "<custom field id>" | null }`) saves answers submitted through the link to the contact's custom fields; a new `flowJson` keeps existing mappings by input name.

```bash
chatbotx mini-apps list                                 # [--name --page --perPage]
chatbotx mini-apps get <id>                             # Flow JSON, validation issues, public URL, WhatsApp publications
chatbotx mini-apps flow-json <id>                       # Only the WhatsApp Flow JSON (same as the dashboard's Copy JSON)
chatbotx mini-apps validate --flowJson <json>           # Check Flow JSON against Meta's rules without saving
chatbotx mini-apps create --name <name>                 # [--flowJson <json> --customFieldMappings <json>]; no --flowJson = one-screen starter
chatbotx mini-apps update <id>                          # [--name --enabled --flowJson --customFieldMappings]
chatbotx mini-apps delete <id>                          # [--deleteWhatsappFlows] also deletes draft Flows / deprecates published ones on Meta; returns each Flow's outcome
chatbotx mini-apps bulk-delete --ids <ids>              # [--deleteWhatsappFlows]
chatbotx mini-apps duplicate <id>                       # Copy as "<name> - Copy" (answers and WhatsApp publications are not copied)
chatbotx mini-apps publish-whatsapp <id> --integrationWhatsappId <id>   # Push and publish at once; id from `whatsapp-channels list`
chatbotx mini-apps whatsapp-draft push <id> --integrationWhatsappId <id>      # Push to WhatsApp as a DRAFT (not published); refused while the Flow is live on that number — use publish-whatsapp to update it
chatbotx mini-apps whatsapp-preview <id> --integrationWhatsappId <id>         # Meta's temporary preview link (draft or published)
chatbotx mini-apps whatsapp-draft publish <id> --integrationWhatsappId <id>   # Publish the draft exactly as previewed
chatbotx mini-apps whatsapp-draft delete <id> <integrationWhatsappId>         # Delete the draft from Meta; a Flow live there (by Meta's current status) is refused and never deprecated. Returns `deleted` or `missing`
chatbotx mini-apps submissions list <id>                # Answers from the public link (uploaded files as public URLs)
```

---

### `minigames`

```bash
chatbotx minigames list                                # [--page --perPage]
chatbotx minigames get <id>
chatbotx minigames create --name <name> --type <type>
chatbotx minigames update <id>                          # Full replace (PUT) / partial (PATCH) collide, see note
chatbotx minigames delete <id>
chatbotx minigames bulk-delete --ids <ids>
chatbotx minigames enabled update <id> --enabled <enabled>
chatbotx minigames plays list <id> --contactId <contactId>   # Contact's play records
chatbotx minigames players list <id>                    # Contacts who played, with counts/prizes
```

---

### `product-categories`

```bash
chatbotx product-categories list
chatbotx product-categories create --name <name>       # [--parentId --rank]
chatbotx product-categories update <id>                 # [--name --parentId]
chatbotx product-categories delete <id>
```

---

### `products`

```bash
chatbotx products list                                 # [--page --perPage]
chatbotx products get <id>
chatbotx products sendable --channel <channel>          # Products a `sendProducts` flow step can show [--keyword --page --perPage]; ready=false + reason when unsupported/no catalog
chatbotx products create --name <name>
chatbotx products update <id>                           # Full replace
chatbotx products active update <id> --isActive <isActive>  # Show/hide without replacing
chatbotx products delete <id>
chatbotx products bulk-delete --ids <ids>
chatbotx products import-template                       # XLSX template as base64 [--language]
chatbotx products imports-upload-url --fileName <name> --mimeType <mime> --fileSize <bytes>
chatbotx products imports-files-headers <fileId>        # Column headers + suggestedColumnMap
chatbotx products imports create --fileId <id>          # [--columnMap <json> --format <csv|xlsx>] columns recognised by name when omitted; 409 while one runs
chatbotx products imports list                          # [--page --perPage --status --keyword --sort]
chatbotx products find-by-imports <id>                  # Get one product import job
chatbotx products meta-catalog delete                   # Disconnect Meta Catalog; 409 while a sync runs
chatbotx products meta-catalog-items                    # [--keyword] Search catalog items (max 20, ordered by name; use --keyword); returns each `retailerId` (e.g. a `sendViewCatalog` step's `thumbnailProductId`); `connected` false when none
```

---

### `qr-codes`

```bash
chatbotx qr-codes list
chatbotx qr-codes get <id>
chatbotx qr-codes create --name <name>
chatbotx qr-codes update <id>
chatbotx qr-codes delete <id>
```

---

### `questionnaires`

```bash
chatbotx questionnaires list
chatbotx questionnaires get <id>
chatbotx questionnaires create --name <name>
chatbotx questionnaires update <id>                     # Full replace
chatbotx questionnaires delete <id>
chatbotx questionnaires rename update <id> --name <name>
chatbotx questionnaires duplicate add <id>
chatbotx questionnaires submissions list <id>           # [--page --perPage]
chatbotx questionnaires submission get <id> <submissionId>
chatbotx questionnaires submission delete <id> <submissionId>
chatbotx questionnaires stats list <id>                 # Submission/completion stats
```

---

### `ref-links`

```bash
chatbotx ref-links list                              # [--keyword --sort]
chatbotx ref-links get <id>
chatbotx ref-links create --name <name>
chatbotx ref-links update <id>
chatbotx ref-links delete <id>
chatbotx ref-links chat-widget list <id>             # Chat widget settings + embedCode (<script> tag)
chatbotx ref-links chat-widget update <id>           # Replace all widget settings (--authorizedDomains --hiddenInboxIds --logoFileId --logoBackgroundColor --brandName --brandUrl)
```

---

### `smtp-integrations`

```bash
chatbotx smtp-integrations list
chatbotx smtp-integrations get <id>
chatbotx smtp-integrations create --username <username> --password <password> --fromAddress <fromAddress>
                                                        # [--provider]
chatbotx smtp-integrations update <id>
chatbotx smtp-integrations delete <id>
```

---

### `spreadsheets`

```bash
chatbotx spreadsheets list
chatbotx spreadsheets get <id>
chatbotx spreadsheets create --url <url>               # Connect a Google Sheets spreadsheet
chatbotx spreadsheets update <id>
chatbotx spreadsheets delete <id>
chatbotx spreadsheets worksheets list <id>
chatbotx spreadsheets headers list <id> <worksheetName>
```

---

### `tasks` (scope `tasks`)

```bash
chatbotx tasks queue                                 # deadline groups plus the first waiting page
chatbotx tasks queue --bucket overdue --page 2 --perPage 50
chatbotx tasks list                                  # [--status open --due tomorrow --requestState review --waiting true ...]
chatbotx tasks reviewers                             # owner and granted supervisors; needs a bound token
chatbotx tasks control-summary                       # supervisor counters; needs a bound token
chatbotx tasks control-performance                   # per member or team; a team task is counted once
chatbotx tasks control-items --metric unclaimed --assigneeTeamId <teamId>
chatbotx tasks control-activity                      # recent feed events with the task attached
chatbotx tasks control-settings                      # weeks and response limits; needs a bound token
chatbotx tasks control-settings update --warningMinutes 60 --responseMinutes 120
chatbotx tasks find-by-control-grants <userId> --enabled true   # owner-bound token only
chatbotx tasks request add <id> --kind review --reviewerUserId <userId> --text "..."
chatbotx tasks claim add <id> <requestId> --revision <n>
chatbotx tasks reply add <id> <requestId> --revision <n> --reply accepted
chatbotx tasks supplement add <id> <requestId> --revision <n> --text "..."
chatbotx tasks intervention add <id> --action explain --text "..."
chatbotx tasks list --bucket today --q "stock"       # remainder of today; title, visible contact name, or callback phone
chatbotx tasks count                                 # same filters as list; returns { total }
chatbotx tasks create --title "..." --assigneeUserId <userId>   # or --assigneeTeamId; [--conversationId --messageId]
chatbotx tasks callback --externalRequestId <key> --phone <phone> --assigneeUserId <userId> --reason "..." --requestType after_hours --requestedAt "2027-01-05T09:00:00Z" --attempts 0   # needs tasks + contacts scopes; requestType: operators_no_answer | after_hours | client_chat_request; [--contactId --conversationId]
chatbotx tasks callback-relink --dryRun true   # repairs open callback tasks; run with true first (writes nothing), then false
chatbotx tasks get <id>
chatbotx tasks update <id> --status in_progress
chatbotx tasks update <id> --dueAt "2027-01-05T12:00:00Z" --reason "Waiting for supplier"
chatbotx tasks complete add <id> --result "Sent quote"  # result optional for workspace tokens
chatbotx tasks correction add <id> <messageId> --result "Sent revised quote"  # result event id from comments list
chatbotx tasks take add <id> --userId <userId>       # claim a team-assigned task for a member
chatbotx tasks delete <id>
chatbotx tasks watcher add <id> --userId <userId>
chatbotx tasks watcher delete <id> <userId>
chatbotx tasks comments list <id>
chatbotx tasks comment add <id> --text "..."   # optional --attachments (JSON); mention format below
chatbotx tasks comments update <id> <commentId> --text "..."
chatbotx tasks comment delete <id> <commentId>
chatbotx tasks attachment add <id> --file <path>   # multipart; returns key/name for comments.create
```

List/count responses include task `url` (web UI link) and contact `label` on visible contact targets. Personal request and control commands need a token bound to a member; `tasks callback-relink` is refused for member-bound tokens. `tasks callback` returns the task plus `url` and a `callback` object (request phone, reason, attempts); repeating an open request updates reason and attempts, a closed task is unchanged. `tasks get` returns `request.id` and `request.revision` for later claim, reply or supplement. A stale revision returns `409`.

Comment text may mention members or teams as `@[Name](user:<userId>)` or `@[Team name](team:<teamId>)` (ids from `workspaceMembers.list` / `inboxTeams.list`). Mentioned members are added as watchers; team mentions are stored in the comment only (no team-wide notifications yet).

Attachments: upload each file with `tasks attachment add` (one file, up to 25 MB), then pass `{ key, name }` in `tasks comment add` (at most 10 per comment). Comment responses include signed download URLs (about one hour) on `/media/task-attachment/<token>` — not direct `/storage/private/…` links.

---

### `chats` (scope `chats`)

```bash
chatbotx chats list                                  # [--userId --includeEmpty --page --perPage]
chatbotx chats get <id>
chatbotx chats open --userIds <userId>               # one member creates an API-agent chat; two create a direct chat
chatbotx chats messages list <id>                    # [--beforeId --afterId --limit]
chatbotx chats message add <id> --text "..."          # optional --attachments JSON [{"key":"...","name":"..."}]
chatbotx chats messages update <id> <messageId> --text "..."
chatbotx chats message delete <id> <messageId>
chatbotx chats attachment add <id> --file <path>     # returns key/name for message add
chatbotx chats presence
```

Chats are not in the MCP default tool set; search for them when needed. The API key must have the explicit `chats` scope. Attachment links expire after about one hour, and chat messages do not support mentions.

---

### `threads-comments`

```bash
chatbotx threads-comments list
chatbotx threads-comments get <id>
chatbotx threads-comments create
chatbotx threads-comments update <id>
chatbotx threads-comments delete <id>
chatbotx threads-comments bulk-delete --ids <ids>
chatbotx threads-comments threads-posts                # List eligible Threads posts [--inboxId]
```

---

### `tiktok-channels`

```bash
chatbotx tiktok-channels list|get <id>
chatbotx tiktok-channels comment-to-message list <id>  # Live state from TikTok
chatbotx tiktok-channels comment-to-message update <id> --enabled <enabled>
```

---

### `tiktok-comments`

```bash
chatbotx tiktok-comments list
chatbotx tiktok-comments get <id>
chatbotx tiktok-comments create
chatbotx tiktok-comments update <id>
chatbotx tiktok-comments delete <id>
chatbotx tiktok-comments bulk-delete --ids <ids>
```

---

### `token`

```bash
chatbotx token list                                    # Calling token's workspaceId, permission, and scopes
```

---

### `user-persistent-menus`

```bash
chatbotx user-persistent-menus list
chatbotx user-persistent-menus get <id>
chatbotx user-persistent-menus create --name <name> --persistentMenus <persistentMenus>
chatbotx user-persistent-menus update <id>
chatbotx user-persistent-menus delete <id>
```

---

### `webchats`

```bash
chatbotx webchats list
chatbotx webchats get <id>
chatbotx webchats create --name <name>
chatbotx webchats update <id>
chatbotx webchats delete <id>
```

---

### `zalo-channels`

```bash
chatbotx zalo-channels list|get <id>
chatbotx zalo-channels tag-sync update <id> --enabled <enabled>
```

---

## Known command-name collisions

Commands are named by `pathAndMethodToCommandName` (`apps/cli/src/openapi-loader.ts`) from `{path, method}` alone, ignoring the router's own action key. When two operations under the same resource reduce to the same name, `toolsToCommands` keeps the first and silently drops the second (a `Warning: duplicate command name "..." — skipping` line on stderr). Every entry below was verified against source, not just the stderr warning.

| Command name | Colliding operations | What's reachable |
|---|---|---|
| `media-library:folders` | `POST` (create) vs `GET` (list) `/v1/media-library/folders` | Only `list` |
| `media-library:find-by-folders` | `PUT` (rename) vs `DELETE` (delete+contents) `/v1/media-library/folders/{folderId}` | Only one |
| `media-library:files` | `POST` (register) vs `GET` (list) `/v1/media-library/files` | Only `list` |
| `media-library:find-by-files` | `GET` vs `DELETE` `/v1/media-library/files/{fileId}` | Only `get` |
| `minigames:update` | `PUT` (full) vs `PATCH` (partial) `/v1/minigames/{id}` | Only one |
| `integrations:find-by-ai` | `GET`/`PUT`/`DELETE /v1/integrations/ai/{provider}` (get/connect/disconnect) | Only `GET` — connecting or disconnecting an AI provider has no CLI command |

Resolved by explicit names in `COMMAND_NAME_OVERRIDES` (`apps/cli/src/openapi-loader.ts`): `bot-fields set`, `bot-fields edit`, `contacts set-custom-field`, `contacts clear-all-custom-fields` (the old `contacts custom-field delete <identifier>` cleared **every** field; it now clears one and needs `<idOrName>`), `ads create-campaign`, `ads create-conversion-rule` / `update-conversion-rule` / `delete-conversion-rule`, `analytics reset-flow-stats`, `tasks control-settings` / `tasks control-settings update`.

Root cause for the remaining `integrations:find-by-ai` row: `pathAndMethodToCommandName`'s remainder branch derives `${group}:${subResource}:update` (or its GET/DELETE equivalents) without folding the HTTP method into the name when a literal second path segment is followed by a param — unlike the sibling GET/DELETE branches, which already do this for the two-segment case.

All of these operations remain reachable over HTTP directly; only the CLI's generated command for the losing operation is missing.

## Caching

The CLI caches the API spec at `~/.chatbotX/openapi-cache.json` for 1 hour to avoid fetching on every run.

```bash
# Force refresh the spec cache
chatbotx --refresh-spec <command>

# Or delete the cache manually
rm ~/.chatbotX/openapi-cache.json
```

Cache TTL can be overridden via environment variable:

```bash
CHATBOTX_SPEC_CACHE_TTL_SECONDS=300 chatbotx tags list
```

---

## Getting Help

```bash
chatbotx --help                          # List all command groups
chatbotx contacts --help                 # List actions for a group
chatbotx contacts message --help         # List subactions
chatbotx contacts message send --help    # Show options for a specific action
```

---

## Releasing (maintainers)

`chatbotx` on npm is published automatically by `.github/workflows/publish-cli.yml` when a `v*` release tag is pushed: tag `v1.9.0` publishes `chatbotx@1.9.0`. A tag with a prerelease suffix (`v2.0.0-rc.1`) publishes under the `next` dist-tag instead of `latest`.

`version` in `apps/cli/package.json` is intentionally the placeholder `0.0.0-dev` — the workflow stamps the tag's version in before building, so it is never committed. Do not publish by hand; use the workflow's `Run workflow` button (with `dry_run` to rehearse) if you need an off-cycle release.
