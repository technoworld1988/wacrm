-- ============================================================
-- Online stores: WooCommerce and Shopify.
--
-- A client connects their shop. The shop sends signed webhooks to
-- /api/store/<public_key>; each order becomes a contact here and can
-- trigger WhatsApp order updates, and an unfinished checkout can get
-- one reminder.
--
--   store_connections  one row per shop. secret_enc signs the webhooks
--                      (AES-GCM, like whatsapp_config.access_token).
--   store_orders       every order seen, newest state. Also used for
--                      WhatsApp catalogue orders (source 'whatsapp').
--   store_carts        unfinished checkouts waiting for a reminder.
--   store_messages     one row per WhatsApp attempted. The unique
--                      indexes are what stop a customer getting the
--                      same update twice when the shop retries.
--
-- Written by the service role. Members can read orders, carts and the
-- message log; store_connections is read through the API only, because
-- it holds the encrypted secret. Additive only.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.store_connections (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id         UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  platform           TEXT NOT NULL CHECK (platform IN ('woocommerce', 'shopify')),
  name               TEXT NOT NULL,
  store_url          TEXT,
  public_key         TEXT NOT NULL UNIQUE,
  secret_enc         TEXT,
  enabled            BOOLEAN NOT NULL DEFAULT true,
  tag_id             UUID REFERENCES public.tags(id) ON DELETE SET NULL,
  -- { "placed": { "template": "...", "language": "en", "variables": [] }, ... }
  stage_messages     JSONB NOT NULL DEFAULT '{}'::jsonb,
  cart_enabled       BOOLEAN NOT NULL DEFAULT false,
  cart_delay_minutes INTEGER NOT NULL DEFAULT 60 CHECK (cart_delay_minutes BETWEEN 30 AND 2880),
  daily_limit        INTEGER NOT NULL DEFAULT 500 CHECK (daily_limit BETWEEN 1 AND 10000),
  last_event_at      TIMESTAMPTZ,
  last_error         TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_store_connections_account ON public.store_connections(account_id);

CREATE TABLE IF NOT EXISTS public.store_orders (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id          UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  connection_id       UUID REFERENCES public.store_connections(id) ON DELETE CASCADE,
  source              TEXT NOT NULL CHECK (source IN ('woocommerce', 'shopify', 'whatsapp')),
  external_id         TEXT NOT NULL,
  order_number        TEXT NOT NULL,
  contact_id          UUID REFERENCES public.contacts(id) ON DELETE SET NULL,
  customer_name       TEXT,
  phone               TEXT,
  email               TEXT,
  stage               TEXT NOT NULL CHECK (stage IN ('unpaid', 'placed', 'shipped', 'completed', 'cancelled', 'refunded')),
  store_status        TEXT,
  total               NUMERIC(14, 2),
  currency            TEXT,
  items               JSONB NOT NULL DEFAULT '[]'::jsonb,
  tracking_number     TEXT,
  tracking_url        TEXT,
  order_url           TEXT,
  external_created_at TIMESTAMPTZ,
  external_updated_at TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_store_orders_shop
  ON public.store_orders(connection_id, external_id) WHERE connection_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_store_orders_whatsapp
  ON public.store_orders(account_id, external_id) WHERE connection_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_store_orders_account ON public.store_orders(account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_store_orders_contact ON public.store_orders(contact_id, created_at DESC) WHERE contact_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.store_carts (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  connection_id    UUID NOT NULL REFERENCES public.store_connections(id) ON DELETE CASCADE,
  external_id      TEXT NOT NULL,
  contact_id       UUID REFERENCES public.contacts(id) ON DELETE SET NULL,
  customer_name    TEXT,
  phone            TEXT,
  email            TEXT,
  total            NUMERIC(14, 2),
  currency         TEXT,
  items            JSONB NOT NULL DEFAULT '[]'::jsonb,
  recover_url      TEXT,
  status           TEXT NOT NULL DEFAULT 'open'
                     CHECK (status IN ('open', 'sending', 'reminded', 'recovered', 'skipped', 'failed')),
  error            TEXT,
  last_activity_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  remind_at        TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (connection_id, external_id)
);
CREATE INDEX IF NOT EXISTS idx_store_carts_due ON public.store_carts(remind_at) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS idx_store_carts_phone ON public.store_carts(connection_id, phone) WHERE phone IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_store_carts_account ON public.store_carts(account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.store_messages (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id    UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  connection_id UUID NOT NULL REFERENCES public.store_connections(id) ON DELETE CASCADE,
  order_id      UUID REFERENCES public.store_orders(id) ON DELETE CASCADE,
  cart_id       UUID REFERENCES public.store_carts(id) ON DELETE CASCADE,
  stage         TEXT NOT NULL,
  phone         TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'sending' CHECK (status IN ('sending', 'sent', 'failed', 'limited')),
  error         TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_store_messages_order ON public.store_messages(order_id, stage) WHERE order_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_store_messages_cart ON public.store_messages(cart_id, stage) WHERE cart_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_store_messages_connection ON public.store_messages(connection_id, created_at DESC);

ALTER TABLE public.store_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.store_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.store_carts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.store_messages ENABLE ROW LEVEL SECURITY;
-- store_connections: no policy on purpose — only the service role reads it.

DROP POLICY IF EXISTS store_orders_select ON public.store_orders;
CREATE POLICY store_orders_select ON public.store_orders
  FOR SELECT USING (is_account_member(account_id));
DROP POLICY IF EXISTS store_carts_select ON public.store_carts;
CREATE POLICY store_carts_select ON public.store_carts
  FOR SELECT USING (is_account_member(account_id));
DROP POLICY IF EXISTS store_messages_select ON public.store_messages;
CREATE POLICY store_messages_select ON public.store_messages
  FOR SELECT USING (is_account_member(account_id));
