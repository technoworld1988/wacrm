-- ============================================================
-- Facebook Pages + Lead Ads (and the Instagram account linked to a Page).
--
--   meta_pages     one row per Facebook Page a client connected through
--                  "Continue with Facebook". Holds the Page token
--                  (encrypted, same scheme as whatsapp_config) and the
--                  linked Instagram professional account, if any.
--   lead_settings  what WCRM does when a lead arrives: tag, welcome
--                  WhatsApp template, follow-up sequence.
--   meta_leads     every lead form submission received, with its
--                  answers, so the client can see exactly what came in.
--
-- Additive only.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.meta_pages (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id            UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  page_id               TEXT NOT NULL,
  page_name             TEXT,
  page_access_token     TEXT NOT NULL,           -- encrypted
  instagram_id          TEXT,                    -- Instagram professional account id
  instagram_username    TEXT,
  leads_enabled         BOOLEAN NOT NULL DEFAULT true,
  instagram_enabled     BOOLEAN NOT NULL DEFAULT true,
  subscribed_at         TIMESTAMPTZ,
  last_error            TEXT,
  connected_by          UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- A Page delivers its webhooks to one WCRM account.
  UNIQUE (page_id)
);
CREATE INDEX IF NOT EXISTS idx_meta_pages_account ON public.meta_pages(account_id);
CREATE INDEX IF NOT EXISTS idx_meta_pages_instagram ON public.meta_pages(instagram_id) WHERE instagram_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.lead_settings (
  account_id                UUID PRIMARY KEY REFERENCES public.accounts(id) ON DELETE CASCADE,
  tag_id                    UUID REFERENCES public.tags(id) ON DELETE SET NULL,
  welcome_template_name     TEXT,
  welcome_template_language TEXT NOT NULL DEFAULT 'en_US',
  welcome_variables         JSONB NOT NULL DEFAULT '[]'::jsonb,
  followup_sequence_id      UUID REFERENCES public.followup_sequences(id) ON DELETE SET NULL,
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.meta_leads (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id      UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  page_id         TEXT NOT NULL,
  leadgen_id      TEXT NOT NULL UNIQUE,
  form_id         TEXT,
  form_name       TEXT,
  ad_id           TEXT,
  ad_name         TEXT,
  contact_id      UUID REFERENCES public.contacts(id) ON DELETE SET NULL,
  full_name       TEXT,
  phone           TEXT,
  email           TEXT,
  answers         JSONB NOT NULL DEFAULT '[]'::jsonb,   -- [{name, label?, values[]}]
  status          TEXT NOT NULL DEFAULT 'received'
                    CHECK (status IN ('received', 'saved', 'messaged', 'no_phone', 'failed')),
  error           TEXT,
  submitted_at    TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_meta_leads_account ON public.meta_leads(account_id, created_at DESC);

-- Members can read; writes go through the service role (API + webhook).
-- meta_pages is NOT readable from the browser: it holds the Page token.
ALTER TABLE public.meta_pages    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lead_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_leads    ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS lead_settings_select ON public.lead_settings;
CREATE POLICY lead_settings_select ON public.lead_settings
  FOR SELECT USING (is_account_member(account_id));

DROP POLICY IF EXISTS meta_leads_select ON public.meta_leads;
CREATE POLICY meta_leads_select ON public.meta_leads
  FOR SELECT USING (is_account_member(account_id));

-- ------------------------------------------------------------
-- Instagram messages in the same inbox.
-- An Instagram sender becomes a contact keyed by their Instagram-scoped
-- id (no phone: phone stays '' like BSUID-only WhatsApp contacts), and
-- their thread is a conversation with channel = 'instagram'.
-- ------------------------------------------------------------
ALTER TABLE public.contacts ADD COLUMN IF NOT EXISTS instagram_id TEXT;
ALTER TABLE public.contacts ADD COLUMN IF NOT EXISTS instagram_username TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_contacts_account_instagram
  ON public.contacts(account_id, instagram_id) WHERE instagram_id IS NOT NULL;

ALTER TABLE public.conversations ADD COLUMN IF NOT EXISTS channel TEXT NOT NULL DEFAULT 'whatsapp';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conversations_channel_check') THEN
    ALTER TABLE public.conversations ADD CONSTRAINT conversations_channel_check
      CHECK (channel IN ('whatsapp', 'instagram'));
  END IF;
END $$;
