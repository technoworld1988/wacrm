-- ============================================================
-- Several WhatsApp numbers per account.
--
-- Until now whatsapp_config was UNIQUE(account_id): one number per
-- account (migration 017). Ultra promises 3 numbers, so:
--
--   whatsapp_config.label        a name the client chooses ("Sales",
--                                "Salt Lake branch"); NULL = show the number
--   whatsapp_config.is_default   the number used when nothing else decides
--                                (new chats, broadcasts, templates). Exactly
--                                one per account (partial unique index).
--   conversations.whatsapp_config_id
--                                the number this customer last wrote to.
--                                Replies go out from it, because Meta's
--                                24-hour window is per number. NULL = default.
--   broadcasts.whatsapp_config_id
--                                which number a broadcast sends from.
--                                NULL = default.
--   accounts.limit_numbers       how many numbers this client may connect.
--                                Copied from the plan when a plan is set,
--                                editable per client, NULL = unlimited —
--                                same as limit_users (062). Backfilled
--                                from each account's current plan (1 if
--                                it has none).
--
-- phone_number_id stays globally UNIQUE (013): one number, one account.
-- Additive except dropping whatsapp_config_account_id_key. Existing
-- rows become their account's default, so nothing changes for anyone
-- until they add a second number.
-- ============================================================

ALTER TABLE public.whatsapp_config ADD COLUMN IF NOT EXISTS label TEXT;
ALTER TABLE public.whatsapp_config ADD COLUMN IF NOT EXISTS is_default BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.whatsapp_config ADD COLUMN IF NOT EXISTS display_phone_number TEXT;

-- Every account's existing (single) number becomes its default.
UPDATE public.whatsapp_config w
   SET is_default = true
 WHERE w.id = (
   SELECT w2.id FROM public.whatsapp_config w2
    WHERE w2.account_id = w.account_id
    ORDER BY w2.created_at ASC NULLS LAST, w2.id
    LIMIT 1
 )
   AND NOT EXISTS (
   SELECT 1 FROM public.whatsapp_config w3
    WHERE w3.account_id = w.account_id AND w3.is_default
 );

CREATE UNIQUE INDEX IF NOT EXISTS idx_whatsapp_config_one_default
  ON public.whatsapp_config(account_id) WHERE is_default;

ALTER TABLE public.whatsapp_config DROP CONSTRAINT IF EXISTS whatsapp_config_account_id_key;

ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS whatsapp_config_id UUID REFERENCES public.whatsapp_config(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_conversations_whatsapp_config
  ON public.conversations(whatsapp_config_id) WHERE whatsapp_config_id IS NOT NULL;

ALTER TABLE public.broadcasts
  ADD COLUMN IF NOT EXISTS whatsapp_config_id UUID REFERENCES public.whatsapp_config(id) ON DELETE SET NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'accounts' AND column_name = 'limit_numbers'
  ) THEN
    ALTER TABLE public.accounts ADD COLUMN limit_numbers INTEGER;
    UPDATE public.accounts a
       SET limit_numbers = COALESCE(
         (SELECT p.limit_numbers FROM public.platform_plans p WHERE p.key = a.plan),
         1);
  END IF;
END $$;
