# Local SMTP submit for channel mail

**Date:** 2026-12-02  
**Base branch:** `feat/reply-channel-dropdown` (live production branch)  
**Status:** Rewritten after technical audit; awaits owner approval before implementation plan.  
**Scope:** Outbound SMTP submit via local Exim (`127.0.0.1:25`) for explicitly allow-listed sender domains. Inbound IMAP, mailbox passwords, and MX stay on AdminVPS.

## Summary

`mail.gkamion.ru` (`185.240.102.249`, `ru-ru1-srv-shrd-30.adminvps.net`) rejects outbound SMTP greetings with `421 Too many concurrent SMTP connections`. This VPS (`78.17.117.235`) already runs Exim on `127.0.0.1:25`, has outbound TCP 25 open, is listed in `gkamion.ru` SPF, and holds a matching DKIM private key for selector `vps`.

When `SMTP_SUBMIT_HOST=127.0.0.1` is set and the sender domain is in `SMTP_SUBMIT_DOMAINS` (e.g. `gkamion.ru`), `sendMail` submits to `127.0.0.1:25` without authentication or STARTTLS, keeping the channel `From` address (`sales@gkamion.ru`, `s.barinov@gkamion.ru`). Channels on any other domain keep using their configured `auth.host`. Reading replies stays on AdminVPS IMAP (`mail.gkamion.ru:993`).

Before enabling in production, three existing server misconfigurations on this VPS Exim must be fixed: local delivery for `gkamion.ru` (breaks bounces and `@gkamion.ru` recipients), unreserved connection slots (vulnerable to external brute-force), and mismatched FCrDNS (`PTR ↔ A ↔ primary_hostname`).

## Verified context

- **Outbound code paths:** `integrations/smtp/src/actions.ts` (`sendMail`) handles all channel sends:
  - `integrations/smtp/src/handlers/message/outgoing.ts` — chat replies, flow steps, order notifications, broadcasts.
  - `apps/worker/src/integration/handlers/send-email.ts` — "Send Email" flow step (`integrationSmtp.runAction("sendMail", ...)`).
- **Channel verification path:** `apps/builder/src/features/integration-smtp/lib/verify-connection.ts` creates its own transporter to the form's `auth.host` and does not call `sendMail`. While AdminVPS returns `421`, saving/editing SMTP credentials in the UI may still fail verification (accepted limitation).
- **Production channels:** `sales@gkamion.ru` (GKamion) and `s.barinov@gkamion.ru` (b2b.gkamion.ru) both store SMTP `mail.gkamion.ru:587` and IMAP `mail.gkamion.ru:993`.
- **Worker network:** `chatbotx-prod-worker-1` runs with `network_mode: host`, so `127.0.0.1:25` reaches the host Exim directly (verified `220`).
- **Local Exim & DNS (verified 2026-12-02):**
  - Outbound TCP 25 works (`mxs.mail.ru:25` answers `220`).
  - `gkamion.ru` SPF includes `ip4:78.17.117.235`.
  - `/etc/exim4/dkim/gkamion.ru.private` matches DNS `vps._domainkey.gkamion.ru`.
  - Exim relays unauthenticated mail from `127.0.0.1` (`relay_from_hosts = 127.0.0.1`, `untrusted_set_sender = *`). IPv6 `::1` is **not** in `relay_from_hosts`.
  - **Defect 1 (local delivery):** `/etc/exim4/domains` lists `gkamion.ru::no` in `local_domains`. `exim4 -bt` routes `sales@gkamion.ru` to local Maildir on this VPS and rewrites `s.barinov@gkamion.ru` to `no@mail.gkamion.ru` via `catchall_for_domains`.
  - **Defect 2 (connection starvation):** `smtp_accept_max = 20` with `smtp_accept_reserve = 0`, while external `dovecot_login` brute-force already causes `refused: too many connections` in `/var/log/exim4/mainlog`.
  - **Defect 3 (FCrDNS mismatch):** `PTR 78.17.117.235` is `mail.gkamion.ru.` (and `primary_hostname = mail.gkamion.ru`), but `A mail.gkamion.ru` is `185.240.102.249`.

## Design

### 1. Application code (`integrations/smtp` + `apps/worker`)

Add one shared helper `parseSmtpSubmitConfig` (exported from `@chatbotx.io/integration-smtp`) used by both `sendMail` and `apps/worker/src/env.ts` so validation rules never drift.

**Environment variables:**

- `SMTP_SUBMIT_HOST` — optional. Only empty/unset or `"127.0.0.1"` is allowed (`::1` is rejected because Exim does not relay it).
- `SMTP_SUBMIT_DOMAINS` — optional comma-separated sender domains (split on `,`, trimmed, lowercased, empty segments dropped, e.g. `gkamion.ru`). Must yield at least one domain whenever `SMTP_SUBMIT_HOST` is set.

**Validation & routing behavior:**

| `SMTP_SUBMIT_HOST` | `SMTP_SUBMIT_DOMAINS` | Sender domain (`extractEmailAddress(mail.from)`) | Behavior |
| --- | --- | --- | --- |
| Unset / empty | Any | Any | Current behavior: `auth.host`, `auth.port`, `secure: auth.port === 465`, channel `auth`. |
| `127.0.0.1` | Non-empty | Matches allow-list | Submit to `127.0.0.1`, fixed port `25`, `secure: false`, `ignoreTLS: true`, no `auth`. Keep `from`, `to`, headers, and body unchanged. |
| `127.0.0.1` | Non-empty | Missing or not in allow-list | Current behavior (`auth.host` with channel credentials). Protects third-party mailboxes (Gmail, Yandex, other domains) from unsigned/SPF-failing sends. |
| `127.0.0.1` | Unset / empty | Any | Invalid config: worker fails startup; `sendMail` throws `ChannelError(PAYLOAD_INVALID)` before connecting. |
| Any other host | Any | Any | Invalid config: worker fails startup; `sendMail` throws `ChannelError(PAYLOAD_INVALID)` before connecting. |

**Startup & failure rules:**

- `apps/worker/src/env.ts` declares `SMTP_SUBMIT_HOST` and `SMTP_SUBMIT_DOMAINS` as optional strings and calls `parseSmtpSubmitConfig` right after `createEnv` (skipped when `SKIP_ENV_CHECK === "true"`).
- `sendMail` resolves config via `parseSmtpSubmitConfig(process.env)` on send so any caller outside the worker obeys the same allow-list.
- STARTTLS is disabled on loopback submit because Exim's certificate is for `mail.gkamion.ru` and the hop never leaves the host.
- If local Exim is down or rejects a message, `sendMail` fails with the existing network `ChannelError`. There is no silent fallback to `auth.host` and no in-app retry queue for `421`.
- Channel DB schema, UI forms, `verifySmtpConnection`, and IMAP polling are unchanged.

### 2. Server Exim & DNS prerequisites (outside repo)

Apply all three changes before enabling `SMTP_SUBMIT_HOST` on the production worker. Do **not** delete `gkamion.ru` in FastPanel, because FastPanel manages `/etc/exim4/dkim/gkamion.ru.private`.

1. **Harden Exim connection limits** in the main section of `/etc/exim4/exim4.conf.template`:
   ```text
   smtp_accept_max = 100
   smtp_accept_reserve = 20
   smtp_reserve_hosts = 127.0.0.1
   smtp_accept_max_per_host = 10
   ```
   Reserved slots ensure external brute-force traffic cannot starve `127.0.0.1`. (Optional follow-up: block external TCP 465/587 at the firewall if no external mail clients use local Dovecot.)

2. **Disable local delivery for `gkamion.ru`** in `/etc/exim4/exim4.conf.template`:
   ```text
   domainlist local_domains =
   domainlist relay_to_domains =
   ```
   Effect: `dnslookup` delivers all bounces and `@gkamion.ru` recipients to MX `mail.gkamion.ru` (`185.240.102.249`); unauthenticated external hosts get `550 relay not permitted`; `127.0.0.1` still relays via `accept hosts = +relay_from_hosts` and signs DKIM (`selector = vps`).

3. **Align FCrDNS for `78.17.117.235`:**
   - Create DNS `A relay.gkamion.ru → 78.17.117.235` (unused hostname; `vps.gkamion.ru` currently resolves via `gkamion.ru` to `109.172.31.236`).
   - Set PTR of `78.17.117.235` at the VPS provider to `relay.gkamion.ru`.
   - Set `primary_hostname = relay.gkamion.ru` in `/etc/exim4/exim4.conf.template`.

Regenerate and restart Exim:
```bash
update-exim4.conf && systemctl restart exim4
```
Verify before touching the worker:
- `exim4 -bP smtp_accept_max smtp_accept_reserve smtp_reserve_hosts smtp_accept_max_per_host primary_hostname` prints the new values.
- `exim4 -bt sales@gkamion.ru` and `exim4 -bt s.barinov@gkamion.ru` both resolve to `router = dnslookup, transport = remote_smtp, host mail.gkamion.ru [185.240.102.249]`.
- `dig +short -x 78.17.117.235` → `relay.gkamion.ru.` and `dig +short A relay.gkamion.ru` → `78.17.117.235`.

### 3. Production rollout & rollback

1. Deploy the new worker image with `SMTP_SUBMIT_HOST` **unset** (no traffic change).
2. Run a one-off smoke check inside `chatbotx-prod-worker-1` with `docker exec -e SMTP_SUBMIT_HOST=127.0.0.1 -e SMTP_SUBMIT_DOMAINS=gkamion.ru` that invokes the built `sendMail` handler once as `sales@gkamion.ru` and once as `s.barinov@gkamion.ru` to external test mailboxes (Mail.ru and Gmail).
3. Gate criteria before turning on in `deploy/gkamion`:
   - `/var/log/exim4/mainlog` shows `=>` delivery for both messages.
   - Receiver `Authentication-Results` headers report `spf=pass` and `dkim=pass` (`s=vps`, `d=gkamion.ru`) with no FCrDNS failure.
   - Replying to each test email appears in the corresponding ChatbotX thread via AdminVPS IMAP.
4. Set `SMTP_SUBMIT_HOST=127.0.0.1` and `SMTP_SUBMIT_DOMAINS=gkamion.ru` in worker environment and restart `worker`.
5. **Rollback:** remove `SMTP_SUBMIT_HOST` (and `SMTP_SUBMIT_DOMAINS`) and restart `worker`.

## Testing

Automated tests:

- `integrations/smtp`:
  - `parseSmtpSubmitConfig`: unset/empty → disabled; `127.0.0.1` + `gkamion.ru, Example.COM` → normalized `{ host: "127.0.0.1", domains: Set(["gkamion.ru", "example.com"]) }`; `::1` or non-loopback host → throws `ChannelError(PAYLOAD_INVALID)`; `127.0.0.1` with empty/whitespace domains → throws `ChannelError(PAYLOAD_INVALID)`.
  - `sendMail`:
    - Unset env → uses `auth.host`, `auth.port`, `auth` credentials.
    - `SMTP_SUBMIT_HOST=127.0.0.1`, `SMTP_SUBMIT_DOMAINS=gkamion.ru`, `from: "Sales <sales@gkamion.ru>"` → `createTransport` called with `{ host: "127.0.0.1", port: 25, secure: false, ignoreTLS: true }` (no `auth`); `from` preserved.
    - Same env, `from: "user@gmail.com"` → uses `auth.host` and channel credentials.
    - Invalid `SMTP_SUBMIT_HOST` → throws `ChannelError(PAYLOAD_INVALID)` without calling `createTransport`.
- `apps/worker`:
  - Env validation accepts unset, accepts `127.0.0.1` + `gkamion.ru`, and rejects `::1`, external hosts, or `127.0.0.1` without `SMTP_SUBMIT_DOMAINS`.

## Out of scope

- Moving MX or IMAP onto this VPS.
- Creating `s.barinov@` or syncing passwords in local Dovecot.
- Retrying or queueing `421` inside ChatbotX.
- Changing `verifySmtpConnection` in builder.
- Changing broadcast rate limits.
