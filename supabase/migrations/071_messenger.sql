-- ============================================================
-- 071 — Facebook Messenger in the WCRM inbox.
--
-- Additive only:
--   * contacts.messenger_psid — the Page-scoped id of a Messenger user,
--     unique per account (a Messenger sender becomes one contact).
--   * meta_pages.messenger_enabled — per-Page switch, like instagram_enabled.
--   * conversations.channel now also allows 'messenger'.
-- ============================================================

ALTER TABLE public.contacts ADD COLUMN IF NOT EXISTS messenger_psid TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_contacts_account_messenger
  ON public.contacts(account_id, messenger_psid) WHERE messenger_psid IS NOT NULL;

ALTER TABLE public.meta_pages ADD COLUMN IF NOT EXISTS messenger_enabled BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE public.conversations DROP CONSTRAINT IF EXISTS conversations_channel_check;
ALTER TABLE public.conversations ADD CONSTRAINT conversations_channel_check
  CHECK (channel IN ('whatsapp', 'instagram', 'messenger'));
