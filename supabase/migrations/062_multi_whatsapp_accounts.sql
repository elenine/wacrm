-- ============================================================
-- 062_multi_whatsapp_accounts.sql
--
-- Allow a single workspace (`accounts` row) to connect and operate
-- multiple WhatsApp Business phone numbers / WABAs under one unified
-- inbox and shared contact/pipeline/team workspace.
--
-- What this migration does:
--   1. `whatsapp_config`:
--      - Drops `UNIQUE(account_id)` (`whatsapp_config_account_id_key`)
--        while keeping `UNIQUE(phone_number_id)` intact.
--      - Adds `label`, `display_phone_number`, `verified_name`, and
--        `is_default`.
--      - Backfills `is_default = TRUE` on the oldest row per account.
--      - Adds partial unique index enforcing at most one default per
--        account.
--      - Adds `set_default_whatsapp_config(UUID)` RPC (admin-only) and
--        an `AFTER DELETE` trigger to promote the next oldest row if
--        the default config is removed.
--   2. `conversations`:
--      - Adds `whatsapp_config_id` FK (`ON DELETE SET NULL`), backfills
--        from the account's default config, and replaces
--        `idx_conversations_account_contact` with
--        `(account_id, contact_id, whatsapp_config_id) WHERE whatsapp_config_id IS NOT NULL`.
--   3. `message_templates`:
--      - Adds `waba_id`, backfills from the account's default config,
--        and replaces `message_templates_account_name_language_key` with
--        `(account_id, COALESCE(waba_id, ''), name, language)`.
--   4. `broadcasts`:
--      - Adds `whatsapp_config_id` FK (`ON DELETE SET NULL`) and
--        backfills from the account's default config.
--   5. `flow_runs`:
--      - Replaces `idx_one_active_run_per_contact` with
--        `idx_one_active_run_per_conversation` on
--        `(account_id, conversation_id) WHERE status = 'active' AND conversation_id IS NOT NULL`.
--
-- Idempotent — safe to run multiple times.
-- ============================================================

-- 1. whatsapp_config: allow multiple numbers per account
ALTER TABLE whatsapp_config
  DROP CONSTRAINT IF EXISTS whatsapp_config_account_id_key;

ALTER TABLE whatsapp_config
  ADD COLUMN IF NOT EXISTS label TEXT,
  ADD COLUMN IF NOT EXISTS display_phone_number TEXT,
  ADD COLUMN IF NOT EXISTS verified_name TEXT,
  ADD COLUMN IF NOT EXISTS is_default BOOLEAN NOT NULL DEFAULT FALSE;

-- Backfill is_default = TRUE on the oldest row for any account that
-- currently has configs and no default.
WITH oldest_per_account AS (
  SELECT DISTINCT ON (account_id) id
  FROM whatsapp_config
  WHERE account_id IS NOT NULL
  ORDER BY account_id, is_default DESC, created_at ASC, id ASC
)
UPDATE whatsapp_config wc
SET is_default = TRUE
FROM oldest_per_account opa
WHERE wc.id = opa.id
  AND wc.is_default = FALSE
  AND NOT EXISTS (
    SELECT 1
    FROM whatsapp_config other
    WHERE other.account_id = wc.account_id
      AND other.is_default = TRUE
  );

CREATE UNIQUE INDEX IF NOT EXISTS idx_whatsapp_config_one_default_per_account
  ON whatsapp_config (account_id)
  WHERE is_default = TRUE;

-- Admin-only RPC to atomically switch the workspace's default WhatsApp config.
CREATE OR REPLACE FUNCTION public.set_default_whatsapp_config(
  p_config_id UUID
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account_id UUID;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  SELECT account_id INTO v_account_id
  FROM whatsapp_config
  WHERE id = p_config_id
  FOR UPDATE;

  IF v_account_id IS NULL OR NOT is_account_member(v_account_id, 'admin') THEN
    RAISE EXCEPTION 'WhatsApp configuration not found' USING ERRCODE = '42501';
  END IF;

  UPDATE whatsapp_config
  SET is_default = FALSE,
      updated_at = NOW()
  WHERE account_id = v_account_id
    AND is_default = TRUE
    AND id <> p_config_id;

  UPDATE whatsapp_config
  SET is_default = TRUE,
      updated_at = NOW()
  WHERE id = p_config_id;
END;
$$;

REVOKE ALL ON FUNCTION public.set_default_whatsapp_config(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_default_whatsapp_config(UUID) TO authenticated, service_role;

-- Promote the oldest remaining config when a default config is deleted.
CREATE OR REPLACE FUNCTION public.promote_default_whatsapp_config_on_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_next_id UUID;
BEGIN
  IF OLD.is_default = TRUE AND NOT EXISTS (
    SELECT 1
    FROM whatsapp_config
    WHERE account_id = OLD.account_id
      AND is_default = TRUE
  ) THEN
    SELECT id INTO v_next_id
    FROM whatsapp_config
    WHERE account_id = OLD.account_id
    ORDER BY created_at ASC, id ASC
    LIMIT 1;

    IF v_next_id IS NOT NULL THEN
      UPDATE whatsapp_config
      SET is_default = TRUE,
          updated_at = NOW()
      WHERE id = v_next_id;
    END IF;
  END IF;

  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS whatsapp_config_promote_default_on_delete ON whatsapp_config;
CREATE TRIGGER whatsapp_config_promote_default_on_delete
  AFTER DELETE ON whatsapp_config
  FOR EACH ROW
  EXECUTE FUNCTION public.promote_default_whatsapp_config_on_delete();

-- 2. conversations: link each thread to its WhatsApp channel
ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS whatsapp_config_id UUID REFERENCES whatsapp_config(id) ON DELETE SET NULL;

UPDATE conversations c
SET whatsapp_config_id = (
  SELECT wc.id
  FROM whatsapp_config wc
  WHERE wc.account_id = c.account_id
  ORDER BY wc.is_default DESC, wc.created_at ASC, wc.id ASC
  LIMIT 1
)
WHERE c.whatsapp_config_id IS NULL;

DROP INDEX IF EXISTS idx_conversations_account_contact;

-- Unique per (account_id, contact_id, whatsapp_config_id) when config is present.
-- Intentionally omits a WHERE whatsapp_config_id IS NULL unique index so deleting
-- multiple configs via ON DELETE SET NULL never hits a 23505 collision.
CREATE UNIQUE INDEX IF NOT EXISTS idx_conversations_account_contact_config
  ON conversations (account_id, contact_id, whatsapp_config_id)
  WHERE whatsapp_config_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_conversations_account_whatsapp_config
  ON conversations (account_id, whatsapp_config_id, last_message_at DESC);

-- 3. message_templates: scope templates by WABA within an account
ALTER TABLE message_templates
  ADD COLUMN IF NOT EXISTS waba_id TEXT;

UPDATE message_templates mt
SET waba_id = (
  SELECT wc.waba_id
  FROM whatsapp_config wc
  WHERE wc.account_id = mt.account_id
    AND wc.waba_id IS NOT NULL
  ORDER BY wc.is_default DESC, wc.created_at ASC, wc.id ASC
  LIMIT 1
)
WHERE mt.waba_id IS NULL;

DROP INDEX IF EXISTS message_templates_account_name_language_key;

CREATE UNIQUE INDEX IF NOT EXISTS message_templates_account_waba_name_language_key
  ON message_templates (account_id, COALESCE(waba_id, ''), name, language);

CREATE INDEX IF NOT EXISTS idx_message_templates_account_waba
  ON message_templates (account_id, waba_id);

-- 4. broadcasts: record which WhatsApp number sends each broadcast
ALTER TABLE broadcasts
  ADD COLUMN IF NOT EXISTS whatsapp_config_id UUID REFERENCES whatsapp_config(id) ON DELETE SET NULL;

UPDATE broadcasts b
SET whatsapp_config_id = (
  SELECT wc.id
  FROM whatsapp_config wc
  WHERE wc.account_id = b.account_id
  ORDER BY wc.is_default DESC, wc.created_at ASC, wc.id ASC
  LIMIT 1
)
WHERE b.whatsapp_config_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_broadcasts_account_whatsapp_config
  ON broadcasts (account_id, whatsapp_config_id);

-- 5. flow_runs: allow one active run per conversation (channel) instead of per contact
DROP INDEX IF EXISTS idx_one_active_run_per_contact;

CREATE UNIQUE INDEX IF NOT EXISTS idx_one_active_run_per_conversation
  ON flow_runs (account_id, conversation_id)
  WHERE status = 'active' AND conversation_id IS NOT NULL;
