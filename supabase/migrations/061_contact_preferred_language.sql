-- ============================================================
-- 061_contact_preferred_language
--
-- Customer language picker (English / Sinhala / Tamil).
--
-- When enabled per account, the WhatsApp webhook answers a contact's
-- first message with a 3-button "choose your language" prompt. The tap
-- is stored on the contact, the AI auto-reply then answers in that
-- language, and agents see / change it from the inbox sidebar.
--
--   1. `contacts.preferred_language` — 'en' | 'si' | 'ta', NULL = not
--      chosen yet. Account members with the agent role can already
--      UPDATE contacts (migration 017), so no new policy is needed.
--
--   2. `contacts.language_prompted_at` — set once when the picker is
--      sent. The webhook claims it atomically (UPDATE … WHERE
--      language_prompted_at IS NULL) so two concurrent inbound messages
--      can never send the picker twice, and a customer who ignores it is
--      not asked again on every message.
--
--   3. `whatsapp_config.language_picker_enabled` — per-account opt-in.
--      Defaults to FALSE so existing deployments behave exactly as
--      before until an admin turns it on.
--
-- Idempotent — safe to re-run.
-- ============================================================

ALTER TABLE contacts
  ADD COLUMN IF NOT EXISTS preferred_language TEXT;

ALTER TABLE contacts
  ADD COLUMN IF NOT EXISTS language_prompted_at TIMESTAMPTZ;

ALTER TABLE contacts
  DROP CONSTRAINT IF EXISTS contacts_preferred_language_check;

ALTER TABLE contacts
  ADD CONSTRAINT contacts_preferred_language_check
  CHECK (preferred_language IS NULL OR preferred_language IN ('en', 'si', 'ta'));

COMMENT ON COLUMN contacts.preferred_language IS
  'Customer''s chosen conversation language: en (English), si (Sinhala), '
  'ta (Tamil). NULL until chosen via the WhatsApp language picker or set '
  'by an agent in the inbox.';

COMMENT ON COLUMN contacts.language_prompted_at IS
  'When the WhatsApp language picker was sent to this contact. Claimed '
  'atomically by the webhook so the picker is sent at most once.';

ALTER TABLE whatsapp_config
  ADD COLUMN IF NOT EXISTS language_picker_enabled BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN whatsapp_config.language_picker_enabled IS
  'When TRUE, a contact''s first inbound message is answered with an '
  'English / Sinhala / Tamil language picker before any AI reply.';
