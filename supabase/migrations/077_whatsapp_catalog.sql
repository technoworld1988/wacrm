-- ============================================================
-- WhatsApp catalogue: send products in a chat, receive orders.
--
--   whatsapp_config.catalog_id    the Meta catalogue linked to a number's
--                                 WhatsApp Business Account.
--   whatsapp_catalog_products     a local list of products to pick from
--                                 and to name items in incoming orders.
--                                 Read from Meta when the token may
--                                 (catalog_management), else typed in.
--
-- Incoming orders are stored in store_orders (076) with
-- source = 'whatsapp'. Additive only.
-- ============================================================

ALTER TABLE public.whatsapp_config ADD COLUMN IF NOT EXISTS catalog_id TEXT;

CREATE TABLE IF NOT EXISTS public.whatsapp_catalog_products (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  catalog_id  TEXT NOT NULL,
  retailer_id TEXT NOT NULL,
  name        TEXT NOT NULL,
  price       TEXT,
  image_url   TEXT,
  available   BOOLEAN NOT NULL DEFAULT true,
  source      TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('meta', 'manual')),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, catalog_id, retailer_id)
);

ALTER TABLE public.whatsapp_catalog_products ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS whatsapp_catalog_products_select ON public.whatsapp_catalog_products;
CREATE POLICY whatsapp_catalog_products_select ON public.whatsapp_catalog_products
  FOR SELECT USING (is_account_member(account_id));
