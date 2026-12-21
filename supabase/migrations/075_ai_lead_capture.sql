-- ============================================================
-- AI collects lead details (name, budget, requirement…).
--
-- While auto-replying, the AI asks for the details listed in
-- lead_fields (naturally, one at a time) and reports what the customer
-- stated in a hidden marker that WCRM strips before sending. WCRM then:
--   - fills the contact's name / email (never overwriting a real name),
--   - saves the other details to the contact's custom fields,
--   - opens (or updates) a deal on lead_pipeline_id / lead_stage_id,
--     with the budget as the deal value when it can be read as a number.
-- Off by default. Additive only.
-- ============================================================

ALTER TABLE public.ai_configs ADD COLUMN IF NOT EXISTS lead_capture_enabled BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.ai_configs ADD COLUMN IF NOT EXISTS lead_fields JSONB NOT NULL
  DEFAULT '["Name", "Budget", "Requirement"]'::jsonb;
ALTER TABLE public.ai_configs ADD COLUMN IF NOT EXISTS lead_pipeline_id UUID
  REFERENCES public.pipelines(id) ON DELETE SET NULL;
ALTER TABLE public.ai_configs ADD COLUMN IF NOT EXISTS lead_stage_id UUID
  REFERENCES public.pipeline_stages(id) ON DELETE SET NULL;
