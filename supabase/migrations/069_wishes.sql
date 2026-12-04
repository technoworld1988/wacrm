-- ============================================================
-- Birthday & anniversary wishes.
--
-- Contacts get two optional month-day fields ("MM-DD"; no year, so a
-- client can store a birthday without asking someone's age). Once a day
-- (from the account's chosen hour, India time) the cron sends the
-- account's approved birthday / anniversary template to every contact
-- whose day it is. wish_log keeps one row per contact, kind and year, so
-- nobody is wished twice even if the cron overlaps.
--
-- Additive only: two nullable columns + two new tables.
-- ============================================================

ALTER TABLE public.contacts ADD COLUMN IF NOT EXISTS birthday TEXT;
ALTER TABLE public.contacts ADD COLUMN IF NOT EXISTS anniversary TEXT;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'contacts_birthday_md_check') THEN
    ALTER TABLE public.contacts ADD CONSTRAINT contacts_birthday_md_check
      CHECK (birthday IS NULL OR birthday ~ '^(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'contacts_anniversary_md_check') THEN
    ALTER TABLE public.contacts ADD CONSTRAINT contacts_anniversary_md_check
      CHECK (anniversary IS NULL OR anniversary ~ '^(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$');
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_contacts_birthday ON public.contacts(account_id, birthday) WHERE birthday IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_contacts_anniversary ON public.contacts(account_id, anniversary) WHERE anniversary IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.wish_settings (
  account_id                    UUID PRIMARY KEY REFERENCES public.accounts(id) ON DELETE CASCADE,
  enabled                       BOOLEAN NOT NULL DEFAULT true,
  send_hour                     INTEGER NOT NULL DEFAULT 9 CHECK (send_hour BETWEEN 7 AND 19),
  birthday_template_name        TEXT,
  birthday_template_language    TEXT NOT NULL DEFAULT 'en_US',
  birthday_variables            JSONB NOT NULL DEFAULT '[]'::jsonb,
  anniversary_template_name     TEXT,
  anniversary_template_language TEXT NOT NULL DEFAULT 'en_US',
  anniversary_variables         JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at                    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.wish_log (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  contact_id  UUID NOT NULL REFERENCES public.contacts(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('birthday', 'anniversary')),
  year        INTEGER NOT NULL,
  status      TEXT NOT NULL DEFAULT 'sending' CHECK (status IN ('sending', 'sent', 'failed')),
  error       TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at     TIMESTAMPTZ,
  UNIQUE (contact_id, kind, year)
);
CREATE INDEX IF NOT EXISTS idx_wish_log_account ON public.wish_log(account_id, created_at DESC);

-- Read for members; writes go through the service role (API + cron).
ALTER TABLE public.wish_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wish_log      ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS wish_settings_select ON public.wish_settings;
CREATE POLICY wish_settings_select ON public.wish_settings
  FOR SELECT USING (is_account_member(account_id));

DROP POLICY IF EXISTS wish_log_select ON public.wish_log;
CREATE POLICY wish_log_select ON public.wish_log
  FOR SELECT USING (is_account_member(account_id));
