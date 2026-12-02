# Local SMTP submit for channel mail

**Date:** 2026-12-02  
**Base branch:** `feat/reply-channel-dropdown` (live production branch)  
**Status:** Revised after second audit; awaits owner approval before implementation plan.  
**Scope:** Outbound SMTP submit via local Exim (`127.0.0.1:25`) for explicitly allow-listed sender domains. Inbound IMAP, mailbox passwords, and MX stay on AdminVPS.

## Summary

`mail.gkamion.ru` (`185.240.102.249`, `ru-ru1-srv-shrd-30.adminvps.net`) rejects outbound SMTP greetings with `421 Too many concurrent SMTP connections`. This VPS (`78.17.117.235`) already runs Exim, has outbound TCP 25 open, is listed in `gkamion.ru` SPF, and holds a matching DKIM private key for selector `vps`.

When `SMTP_SUBMIT_HOST=127.0.0.1` is set and the sender domain is in `SMTP_SUBMIT_DOMAINS` (e.g. `gkamion.ru`), `sendMail` submits to `127.0.0.1:25` without authentication or STARTTLS, keeping the channel `From` address (`sales@gkamion.ru`, `s.barinov@gkamion.ru`). Channels on any other domain keep using their configured `auth.host`. Reading replies stays on AdminVPS IMAP (`mail.gkamion.ru:993`).

Before enabling in production, three existing misconfigurations of this VPS Exim must be fixed: it listens on public interfaces (brute-force target and relay risk), it delivers `gkamion.ru` locally (breaks bounces and `@gkamion.ru` recipients), and its FCrDNS does not match (`PTR ↔ A ↔ primary_hostname`).

## Verified context

- **Outbound code paths:** `integrations/smtp/src/actions.ts` (`sendMail`) handles all channel sends:
  - `integrations/smtp/src/handlers/message/outgoing.ts` — chat replies, flow steps, order notifications, broadcasts.
  - `apps/worker/src/integration/handlers/send-email.ts` — "Send Email" flow step (`integrationSmtp.runAction("sendMail", ...)`).
- **Channel verification path:** `apps/builder/src/features/integration-smtp/lib/verify-connection.ts` creates its own transporter to the form's `auth.host` and does not call `sendMail`. While AdminVPS returns `421`, saving/editing SMTP credentials in the UI may still fail verification (accepted limitation).
- **Production channels:** `sales@gkamion.ru` (GKamion) and `s.barinov@gkamion.ru` (b2b.gkamion.ru) both store SMTP `mail.gkamion.ru:587` and IMAP `mail.gkamion.ru:993`. Stored `fromAddress` values carry display names (`Автозапчасти "GKamion" <sales@gkamion.ru>`, `Баринов Станислав <s.barinov@gkamion.ru>`); `extractEmailAddress` and Exim `${domain:$h_from:}` both resolve them to `gkamion.ru`.
- **Worker:** `chatbotx-prod-worker-1` runs with `network_mode: host`, so `127.0.0.1:25` reaches the host Exim directly (verified `220`). Production leaves `CHAT_WORKER_CONCURRENCY` (5) and `INTEGRATION_WORKER_CONCURRENCY` (10) at defaults, so up to ~15 parallel loopback connections are possible. Its env comes from `/GKamion/chatbotX/.env` and `.env.prod` (shared `x-app` anchor in `deploy/gkamion/docker-compose.prod.yml`); the image is pinned by commit SHA in the same file.
- **Bounces:** `integrations/smtp/src/inbound-mail.ts` drops `mailer-daemon` reports, so delivery-status mail polled from AdminVPS never appears as a client message.
- **Local Exim & DNS (verified 2026-12-02):**
  - Outbound TCP 25 works (`mxs.mail.ru:25` answers `220`).
  - `gkamion.ru` SPF includes `ip4:78.17.117.235`; DMARC is `p=none`.
  - `/etc/exim4/dkim/gkamion.ru.private` matches DNS `vps._domainkey.gkamion.ru`.
  - Exim relays unauthenticated mail from `127.0.0.1` (`relay_from_hosts = 127.0.0.1`, `untrusted_set_sender = *`). IPv6 `::1` is **not** in `relay_from_hosts`.
  - In the last 7 days the only submissions through this Exim came from the local `hermes` cron user; no external client submits mail here. MX for `gkamion.ru` is AdminVPS, so nothing needs inbound SMTP on this VPS.
  - `78.17.117.235` (RIPE org Snowd-Security-OU, leased via InterLIR) is not listed on Spamhaus ZEN, SpamCop, Barracuda, SORBS, or PSBL.
  - **Defect 1 (public listener):** Exim listens on `0.0.0.0` and `[::]` for 25/465/587 with `smtp_accept_max = 20`. Since midnight 2026-12-02 `/var/log/exim4/mainlog` logged 8025 `dovecot_login authenticator failed` attempts and `refused: too many connections`. Local Dovecot holds `sales@`, `konkovo@`, `uzhnaya@`; a guessed password would let an attacker relay spam from the IP and DKIM key this design relies on.
  - **Defect 2 (local delivery):** `/etc/exim4/domains` lists `gkamion.ru::no` in `local_domains`. `exim4 -bt` routes `sales@gkamion.ru` to local Maildir on this VPS and rewrites `s.barinov@gkamion.ru` to `no@mail.gkamion.ru` via `catchall_for_domains`.
  - **Defect 3 (FCrDNS mismatch):** `PTR 78.17.117.235` is `mail.gkamion.ru.` (and `primary_hostname = mail.gkamion.ru`), but `A mail.gkamion.ru` is `185.240.102.249`.

## Design

### 1. Application code (`integrations/smtp` + `apps/worker`)

Add `integrations/smtp/src/lib/submit-config.ts` with `parseSmtpSubmitConfig(env)`, following the env-reading pattern of `integrations/messenger/src/lib/thread-control-config.ts`. Export it from `@chatbotx.io/integration-smtp` so `sendMail` and `apps/worker/src/env.ts` share one set of validation rules.

**Environment variables:**

- `SMTP_SUBMIT_HOST` — optional. Only empty/unset or `"127.0.0.1"` is allowed (`::1` is rejected because Exim does not relay it).
- `SMTP_SUBMIT_DOMAINS` — optional comma-separated sender domains (split on `,`, trimmed, lowercased, empty segments dropped, e.g. `gkamion.ru`). Must yield at least one domain whenever `SMTP_SUBMIT_HOST` is set.

**Validation & routing behavior:**

| `SMTP_SUBMIT_HOST` | `SMTP_SUBMIT_DOMAINS` | Sender domain (`extractEmailAddress(mail.from)`) | Behavior |
| --- | --- | --- | --- |
| Unset / empty | Any | Any | Current behavior: `auth.host`, `auth.port`, `secure: auth.port === 465`, channel `auth`. |
| `127.0.0.1` | Non-empty | Matches allow-list | Submit to `127.0.0.1`, fixed port `25`, `secure: false`, `ignoreTLS: true`, no `auth`. Keep `from`, `to`, headers, and body unchanged. |
| `127.0.0.1` | Non-empty | Missing or not in allow-list | Current behavior (`auth.host` with channel credentials). Protects third-party mailboxes (Gmail, Yandex, other domains) from unsigned/SPF-failing sends. |
| `127.0.0.1` | Unset / empty | Any | Invalid config: worker fails startup; `sendMail` throws a plain `Error` before connecting. |
| Any other host | Any | Any | Invalid config: worker fails startup; `sendMail` throws a plain `Error` before connecting. |

**Startup & failure rules:**

- `apps/worker/src/env.ts` declares `SMTP_SUBMIT_HOST` and `SMTP_SUBMIT_DOMAINS` as optional strings and calls `parseSmtpSubmitConfig` right after `createEnv` (skipped when `SKIP_ENV_CHECK === "true"`).
- `sendMail` resolves config via `parseSmtpSubmitConfig(process.env)` on send so any caller outside the worker obeys the same allow-list.
- Invalid config is a plain `Error`, not `ChannelError(PAYLOAD_INVALID)`: `PAYLOAD_INVALID` is a permanent category, and the order-notification cascade would delete the notification and silently move to the next channel. `outgoing.ts` wraps a plain `Error` as a network `ChannelError`, so the failure stays visible.
- STARTTLS is disabled on loopback submit because Exim's certificate is for `mail.gkamion.ru` and the hop never leaves the host.
- If local Exim is down or rejects a message, `sendMail` fails with the existing network `ChannelError`. There is no silent fallback to `auth.host` and no in-app retry queue for `421`.
- Channel DB schema, UI forms, `verifySmtpConnection`, and IMAP polling are unchanged.

### 2. Server Exim & DNS prerequisites (outside repo)

Apply all three changes before enabling `SMTP_SUBMIT_HOST` on the production worker. Back up `/etc/exim4/exim4.conf.template` first. Do **not** delete `gkamion.ru` in FastPanel, because FastPanel manages `/etc/exim4/dkim/gkamion.ru.private`.

1. **Listen on loopback only** — main section of `/etc/exim4/exim4.conf.template`:
   ```text
   local_interfaces = <; 127.0.0.1 ; ::1
   smtp_accept_max = 100
   ```
   External SMTP on this VPS (25/465/587) closes, which ends the brute-force traffic and the relay risk from guessed local Dovecot passwords. `smtp_accept_max = 100` leaves headroom above the worker's ~15 parallel connections. No `smtp_accept_reserve` or `smtp_accept_max_per_host` is needed once only loopback can connect. Local `sendmail`-binary submissions (the `hermes` cron) are unaffected.

2. **Disable local delivery for `gkamion.ru`**:
   ```text
   domainlist local_domains =
   domainlist relay_to_domains =
   ```
   Effect: `dnslookup` delivers all bounces and `@gkamion.ru` recipients to MX `mail.gkamion.ru` (`185.240.102.249`); `127.0.0.1` still relays via `accept hosts = +relay_from_hosts` and signs DKIM (`selector = vps`). The `unauthenticated local mail prohibited` ACL becomes a no-op, which is harmless with no public listener.

3. **Align FCrDNS for `78.17.117.235`:**
   - Create DNS `A relay.gkamion.ru → 78.17.117.235` (unused hostname; `vps.gkamion.ru` currently resolves via `gkamion.ru` to `109.172.31.236`).
   - Set PTR of `78.17.117.235` to `relay.gkamion.ru` with the VPS provider, where the current `mail.gkamion.ru` PTR was set. This may require a support ticket.
   - Set `primary_hostname = relay.gkamion.ru` (Exim uses it as outbound HELO).

Regenerate and restart Exim:
```bash
update-exim4.conf && systemctl restart exim4
```
Verify before touching the worker:
- `ss -ltnp | grep exim` lists only `127.0.0.1` and `[::1]` listeners.
- `exim4 -bP local_interfaces smtp_accept_max primary_hostname` prints the new values.
- `exim4 -bt sales@gkamion.ru` and `exim4 -bt s.barinov@gkamion.ru` both resolve to `router = dnslookup, transport = remote_smtp, host mail.gkamion.ru [185.240.102.249]`.
- `dig +short -x 78.17.117.235` → `relay.gkamion.ru.` and `dig +short A relay.gkamion.ru` → `78.17.117.235`.

FastPanel 2 (with its auto-updater cron) runs on this host and the template is already hand-edited. Re-run `exim4 -bP local_interfaces local_domains primary_hostname` after FastPanel updates; restore from the backup if values reverted.

### 3. Production rollout & rollback

1. **Server smoke test** (after §2, before any app change): from the host, submit to `127.0.0.1:25` (`swaks --server 127.0.0.1 --port 25` or a short Python `smtplib` script) once with `From: sales@gkamion.ru` and once with `From: s.barinov@gkamion.ru`, to external test mailboxes on Mail.ru and Gmail. Gates:
   - `/var/log/exim4/mainlog` shows `=>` delivery for all messages.
   - Receiver `Authentication-Results` report `spf=pass` and `dkim=pass` (`s=vps`, `d=gkamion.ru`), and the message lands in Inbox, not Spam.
2. **Deliverability monitoring:** register `gkamion.ru` in Mail.ru Postmaster and Google Postmaster Tools. Final delivery moves from the AdminVPS IP (which also enforced 200 messages/hour) to `78.17.117.235`; keep broadcast rates unchanged during the first days.
3. **Ship the code:** build and push the worker image, pin it in `deploy/gkamion/docker-compose.prod.yml`, and deploy with `SMTP_SUBMIT_HOST` **unset** (no traffic change).
4. **Enable:** add `SMTP_SUBMIT_HOST=127.0.0.1` and `SMTP_SUBMIT_DOMAINS=gkamion.ru` to `/GKamion/chatbotX/.env.prod` and recreate the worker (`docker compose -f deploy/gkamion/docker-compose.prod.yml up -d worker`).
5. **Live check:** send one chat reply from each channel to a test contact; confirm `<= ... H=localhost [127.0.0.1]` and `=>` in `mainlog`, then reply from the test mailbox and confirm the reply lands in the same ChatbotX conversation via AdminVPS IMAP.
6. **Rollback:** remove both variables from `.env.prod` and recreate the worker. Exim changes from §2 can stay; they do not affect sends through AdminVPS.

## Testing

Automated tests:

- `integrations/smtp`:
  - `parseSmtpSubmitConfig`: unset/empty → disabled; `127.0.0.1` + `gkamion.ru, Example.COM` → normalized `{ host: "127.0.0.1", domains: Set(["gkamion.ru", "example.com"]) }`; `::1` or non-loopback host → throws; `127.0.0.1` with empty/whitespace domains → throws.
  - `sendMail`:
    - Unset env → uses `auth.host`, `auth.port`, `auth` credentials.
    - `SMTP_SUBMIT_HOST=127.0.0.1`, `SMTP_SUBMIT_DOMAINS=gkamion.ru`, `from: 'Автозапчасти "GKamion" <sales@gkamion.ru>'` → `createTransport` called with `{ host: "127.0.0.1", port: 25, secure: false, ignoreTLS: true }` (no `auth`); `from` preserved.
    - Same env, `from: "user@gmail.com"` → uses `auth.host` and channel credentials.
    - Invalid `SMTP_SUBMIT_HOST` → throws without calling `createTransport`.
- `apps/worker`:
  - Env validation accepts unset, accepts `127.0.0.1` + `gkamion.ru`, and rejects `::1`, external hosts, or `127.0.0.1` without `SMTP_SUBMIT_DOMAINS`.

## Out of scope

- Moving MX or IMAP onto this VPS.
- Creating `s.barinov@` or syncing passwords in local Dovecot.
- Retrying or queueing `421` inside ChatbotX.
- Changing `verifySmtpConnection` in builder.
- Changing broadcast rate limits.
