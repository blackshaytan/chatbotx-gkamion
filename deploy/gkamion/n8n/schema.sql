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
