-- ============================================================
-- Per-form lead settings.
--
-- lead_settings (070) holds the account-wide default for what happens
-- when a Facebook lead arrives. A client running several lead forms
-- (e.g. "Kitchen offer" and "Wardrobe offer") often wants a different
-- tag, welcome template or follow-up sequence per form. Each row here
-- overrides the default for one form; a missing row means "use the
-- default" for everything.
--
--   tag_id         NULL = use the default tag
--   welcome_mode   default | none | custom (custom uses the template columns)
--   followup_mode  default | none | custom (custom uses followup_sequence_id)
--
-- Additive only.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.lead_form_settings (
  account_id                UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  form_id                   TEXT NOT NULL,
  form_name                 TEXT,
  tag_id                    UUID REFERENCES public.tags(id) ON DELETE SET NULL,
  welcome_mode              TEXT NOT NULL DEFAULT 'default'
                              CHECK (welcome_mode IN ('default', 'none', 'custom')),
  welcome_template_name     TEXT,
  welcome_template_language TEXT NOT NULL DEFAULT 'en_US',
  welcome_variables         JSONB NOT NULL DEFAULT '[]'::jsonb,
  followup_mode             TEXT NOT NULL DEFAULT 'default'
                              CHECK (followup_mode IN ('default', 'none', 'custom')),
  followup_sequence_id      UUID REFERENCES public.followup_sequences(id) ON DELETE SET NULL,
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, form_id)
);

ALTER TABLE public.lead_form_settings ENABLE ROW LEVEL SECURITY;

-- Members can read; writes go through the service role (API).
DROP POLICY IF EXISTS lead_form_settings_select ON public.lead_form_settings;
CREATE POLICY lead_form_settings_select ON public.lead_form_settings
  FOR SELECT USING (is_account_member(account_id));
