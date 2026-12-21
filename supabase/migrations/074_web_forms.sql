-- ============================================================
-- Website enquiry forms.
--
-- A client puts a WCRM form on their own website (iframe, plain HTML
-- form, or the hosted link /f/<public_key>). Each submission becomes a
-- contact, gets the chosen tag, an optional welcome WhatsApp template
-- and follow-up sequence, and fires new_contact_created / tag_added
-- automations — the same as a Facebook lead.
--
--   web_forms             one row per form; public_key is the only thing
--                         the public endpoint knows (random, 32 hex).
--   web_form_submissions  every accepted submission, with what happened.
--
-- The public endpoint writes with the service role; members can read.
-- Abuse guards (in code): honeypot field, minimum fill time, per-IP
-- rate limit, per-form daily_limit, one welcome per phone per 24 h.
-- Additive only.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.web_forms (
  id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id                UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  name                      TEXT NOT NULL,
  public_key                TEXT NOT NULL UNIQUE,
  enabled                   BOOLEAN NOT NULL DEFAULT true,
  title                     TEXT,
  intro                     TEXT,
  button_label              TEXT,
  success_message           TEXT,
  ask_email                 BOOLEAN NOT NULL DEFAULT true,
  ask_message               BOOLEAN NOT NULL DEFAULT true,
  message_label             TEXT,
  tag_id                    UUID REFERENCES public.tags(id) ON DELETE SET NULL,
  welcome_template_name     TEXT,
  welcome_template_language TEXT NOT NULL DEFAULT 'en_US',
  welcome_variables         JSONB NOT NULL DEFAULT '[]'::jsonb,
  followup_sequence_id      UUID REFERENCES public.followup_sequences(id) ON DELETE SET NULL,
  daily_limit               INTEGER NOT NULL DEFAULT 200 CHECK (daily_limit BETWEEN 1 AND 5000),
  created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_web_forms_account ON public.web_forms(account_id);

CREATE TABLE IF NOT EXISTS public.web_form_submissions (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  form_id     UUID NOT NULL REFERENCES public.web_forms(id) ON DELETE CASCADE,
  contact_id  UUID REFERENCES public.contacts(id) ON DELETE SET NULL,
  name        TEXT,
  phone       TEXT,
  email       TEXT,
  message     TEXT,
  extra       JSONB NOT NULL DEFAULT '{}'::jsonb,
  page_url    TEXT,
  status      TEXT NOT NULL DEFAULT 'received'
                CHECK (status IN ('received', 'saved', 'messaged', 'no_phone', 'failed')),
  error       TEXT,
  ip_hash     TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_web_form_submissions_form
  ON public.web_form_submissions(form_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_web_form_submissions_account
  ON public.web_form_submissions(account_id, created_at DESC);
-- Abuse guards: per-IP and per-phone recent counts.
CREATE INDEX IF NOT EXISTS idx_web_form_submissions_ip
  ON public.web_form_submissions(ip_hash, created_at DESC) WHERE ip_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_web_form_submissions_phone
  ON public.web_form_submissions(form_id, phone, created_at DESC) WHERE phone IS NOT NULL;

ALTER TABLE public.web_forms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.web_form_submissions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS web_forms_select ON public.web_forms;
CREATE POLICY web_forms_select ON public.web_forms
  FOR SELECT USING (is_account_member(account_id));

DROP POLICY IF EXISTS web_form_submissions_select ON public.web_form_submissions;
CREATE POLICY web_form_submissions_select ON public.web_form_submissions
  FOR SELECT USING (is_account_member(account_id));
