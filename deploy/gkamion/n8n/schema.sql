-- Additive n8n data-table columns. Apply only at rollout.
-- Physical table: data_table_user_x06wOXN4fAjgekHO (novofon_callbacks).
-- Also insert matching rows into data_table_column.

ALTER TABLE "data_table_user_x06wOXN4fAjgekHO" ADD COLUMN IF NOT EXISTS request_id text;
ALTER TABLE "data_table_user_x06wOXN4fAjgekHO" ADD COLUMN IF NOT EXISTS briefing text;
ALTER TABLE "data_table_user_x06wOXN4fAjgekHO" ADD COLUMN IF NOT EXISTS importance text;
ALTER TABLE "data_table_user_x06wOXN4fAjgekHO" ADD COLUMN IF NOT EXISTS conversation_id text;
ALTER TABLE "data_table_user_x06wOXN4fAjgekHO" ADD COLUMN IF NOT EXISTS contact_id text;
ALTER TABLE "data_table_user_x06wOXN4fAjgekHO" ADD COLUMN IF NOT EXISTS attempts integer;
ALTER TABLE "data_table_user_x06wOXN4fAjgekHO" ADD COLUMN IF NOT EXISTS next_attempt_at text;
ALTER TABLE "data_table_user_x06wOXN4fAjgekHO" ADD COLUMN IF NOT EXISTS call_session_id text;
ALTER TABLE "data_table_user_x06wOXN4fAjgekHO" ADD COLUMN IF NOT EXISTS employee_id text;
ALTER TABLE "data_table_user_x06wOXN4fAjgekHO" ADD COLUMN IF NOT EXISTS last_error text;
ALTER TABLE "data_table_user_x06wOXN4fAjgekHO" ADD COLUMN IF NOT EXISTS call_until text;
ALTER TABLE "data_table_user_x06wOXN4fAjgekHO" ADD COLUMN IF NOT EXISTS briefing_at text;

-- PVZ callback storage contract. Source only: apply at rollout, after the
-- owner's separate permission. Nothing applies this file automatically.
-- All times are UTC.

-- Request fields. call_session_id stays the dial attempt's session.
ALTER TABLE "data_table_user_x06wOXN4fAjgekHO" ADD COLUMN IF NOT EXISTS version integer DEFAULT 0;
ALTER TABLE "data_table_user_x06wOXN4fAjgekHO" ADD COLUMN IF NOT EXISTS first_miss_at text;
ALTER TABLE "data_table_user_x06wOXN4fAjgekHO" ADD COLUMN IF NOT EXISTS last_miss_at text;
ALTER TABLE "data_table_user_x06wOXN4fAjgekHO" ADD COLUMN IF NOT EXISTS miss_count integer;
ALTER TABLE "data_table_user_x06wOXN4fAjgekHO" ADD COLUMN IF NOT EXISTS inbound_session_id text;
ALTER TABLE "data_table_user_x06wOXN4fAjgekHO" ADD COLUMN IF NOT EXISTS closed_at text;
ALTER TABLE "data_table_user_x06wOXN4fAjgekHO" ADD COLUMN IF NOT EXISTS closed_session_id text;
ALTER TABLE "data_table_user_x06wOXN4fAjgekHO" ADD COLUMN IF NOT EXISTS closed_reason text;

-- Every dispatcher write is filtered by the version it read, and a NULL never
-- matches `version = 0`.
UPDATE "data_table_user_x06wOXN4fAjgekHO" SET version = 0 WHERE version IS NULL;

-- Incoming events. A plain Postgres table, so that event_key uniqueness is
-- enforced by the database. Keys: novofon:<session_id>, chat:<request_id>,
-- or a provisional key with status 'unconfirmed'.
CREATE TABLE IF NOT EXISTS novofon_callback_events (
  event_key text PRIMARY KEY,
  status text NOT NULL CHECK (status IN ('confirmed', 'unconfirmed')),
  phone text NOT NULL,
  reason text NOT NULL,
  session_id text,
  request_id text,
  occurred_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- One dialing request per normalized phone; task_pending is deliberately out.
-- Before creating it, resolve existing duplicate active rows. Roll it out with
-- the merging intake: the current intake always inserts and would fail here.
CREATE UNIQUE INDEX IF NOT EXISTS novofon_callbacks_active_phone_key
  ON "data_table_user_x06wOXN4fAjgekHO"
  ((regexp_replace(regexp_replace(phone, '\D', '', 'g'), '^8(\d{10})$', '7\1')))
  WHERE status IN ('pending', 'calling', 'verifying')
    AND regexp_replace(phone, '\D', '', 'g') <> '';

-- Reconciliation boundary: the report is fully processed up to this time (last
-- completed page). A failed run leaves it, and the next run rereads the rest.
CREATE TABLE IF NOT EXISTS novofon_reconcile_state (
  stream text PRIMARY KEY,
  processed_until timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
