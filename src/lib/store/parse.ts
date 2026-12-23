// ============================================================
// WooCommerce / Shopify webhook payloads → one common shape.
// Pure helpers (tested). Everything in a payload is untrusted text,
// even after the signature check: shoppers type names and addresses.
// ============================================================

import { createHmac, timingSafeEqual } from 'node:crypto'
import type { OrderStage, StoreCart, StoreCustomer, StoreEvent, StoreItem, StoreOrder } from './types'

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {})
const arr = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : [])

function str(v: unknown, max = 200): string | null {
  if (typeof v !== 'string' && typeof v !== 'number') return null
  const s = String(v).replace(/\s+/g, ' ').trim().slice(0, max)
  return s || null
}
function num(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) && Math.abs(n) < 1e12 ? Math.round(n * 100) / 100 : null
}
/** ISO time. Naive strings (WooCommerce *_gmt) are UTC. */
function time(v: unknown): string | null {
  if (typeof v !== 'string' || !v) return null
  const d = new Date(/(z|[+-]\d\d:?\d\d)$/i.test(v) ? v : `${v}Z`)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}
/** Only http(s) links are ever shown or sent. */
export function httpUrl(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 2000) return null
  try {
    const u = new URL(v)
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null
  } catch {
    return null
  }
}

/** base64 HMAC-SHA256 of the raw body — the scheme both platforms use. */
export function signBody(raw: string, secret: string): string {
  return createHmac('sha256', secret).update(raw, 'utf8').digest('base64')
}
export function verifySignature(raw: string, header: string | null, secret: string): boolean {
  if (!header || !secret) return false
  const a = Buffer.from(signBody(raw, secret))
  const b = Buffer.from(header.trim())
  return a.length === b.length && timingSafeEqual(a, b)
}

/** Country calling codes for the places TECHNO WORLD's clients sell to. */
const CALLING_CODE: Record<string, string> = {
  IN: '91', BD: '880', NP: '977', LK: '94', PK: '92', BT: '975',
  AE: '971', SA: '966', QA: '974', KW: '965', OM: '968', BH: '973',
  US: '1', CA: '1', GB: '44', AU: '61', NZ: '64', SG: '65', MY: '60',
}

/**
 * A number typed at checkout → digits with country code, or null when we
 * can't be sure. Guessing wrong would message a stranger.
 */
export function checkoutPhone(raw: unknown, country: unknown): string | null {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null
  const text = String(raw).trim()
  const digits = text.replace(/\D/g, '')
  if (!digits) return null
  const ok = (d: string) => (d.length >= 10 && d.length <= 15 ? d : null)
  if (text.startsWith('+')) return ok(digits)
  if (digits.startsWith('00')) return ok(digits.slice(2))

  const iso = typeof country === 'string' && country.trim() ? country.trim().toUpperCase() : 'IN'
  const cc = CALLING_CODE[iso]
  if (!cc) return null
  const local = digits.replace(/^0+/, '')
  if (iso === 'IN') {
    if (local.length === 10 && /^[6-9]/.test(local)) return cc + local
    if (local.length === 12 && local.startsWith(cc) && /^[6-9]/.test(local[2])) return local
    return null
  }
  if (local.startsWith(cc) && local.length >= cc.length + 7 && local.length > 10) return ok(local)
  return local.length >= 7 && local.length <= 11 ? ok(cc + local) : null
}

const fullName = (o: Obj): string | null =>
  str([str(o.first_name, 80), str(o.last_name, 80)].filter(Boolean).join(' '), 120)

// ------------------------------------------------------------
// WooCommerce (REST API v3 order JSON)
// ------------------------------------------------------------

/**
 * WooCommerce has no "shipped" status of its own; shipping plugins add
 * one (shipped, dispatched, out-for-delivery…), so match on the words.
 */
export function wooStage(status: string): OrderStage | null {
  const s = status.toLowerCase().replace(/^wc-/, '')
  switch (s) {
    case 'pending':
    case 'failed':
      return 'unpaid'
    case 'processing':
    case 'on-hold':
      return 'placed'
    case 'completed':
      return 'completed'
    case 'cancelled':
      return 'cancelled'
    case 'refunded':
      return 'refunded'
    case 'checkout-draft':
    case 'auto-draft':
    case 'draft':
    case 'trash':
      return null
  }
  if (/undeliver|not-deliver|return/.test(s)) return 'placed'
  if (/ship|dispatch|out-for-delivery|transit/.test(s)) return 'shipped'
  if (/deliver/.test(s)) return 'completed'
  return 'placed'
}

function wooTracking(meta: Obj[]): { number: string | null; url: string | null } {
  for (const m of meta) {
    // "Shipment Tracking" and its free look-alikes store it here.
    if (m.key === '_wc_shipment_tracking_items' && Array.isArray(m.value)) {
      const t = arr(m.value).at(-1)
      if (t) return { number: str(t.tracking_number, 80), url: httpUrl(t.custom_tracking_link) }
    }
  }
  return { number: null, url: null }
}

export function parseWooOrder(p: Obj): StoreOrder | null {
  const id = str(p.id, 40)
  const stage = wooStage(str(p.status, 60) ?? '')
  if (!id || !stage) return null
  const billing = obj(p.billing)
  const shipping = obj(p.shipping)
  const meta = arr(p.meta_data)
  const tracking = wooTracking(meta)
  const phone =
    checkoutPhone(billing.phone, billing.country) ?? checkoutPhone(shipping.phone, shipping.country ?? billing.country)
  return {
    externalId: id,
    number: str(p.number, 40) ?? id,
    stage,
    storeStatus: str(p.status, 60) ?? '',
    customer: { name: fullName(billing) ?? fullName(shipping), phone, email: str(billing.email)?.toLowerCase() ?? null },
    total: num(p.total),
    currency: str(p.currency, 3)?.toUpperCase() ?? null,
    items: arr(p.line_items)
      .slice(0, 50)
      .map((l) => ({
        id: str(l.product_id, 40) ?? undefined,
        name: str(l.name, 150) ?? '?',
        quantity: num(l.quantity) ?? 1,
        price: num(l.total),
      })),
    trackingNumber: tracking.number,
    trackingUrl: tracking.url,
    orderUrl: stage === 'unpaid' ? httpUrl(p.payment_url) : null,
    createdAt: time(p.date_created_gmt),
    updatedAt: time(p.date_modified_gmt),
    cartId: str(meta.find((m) => m.key === '_wcrm_cart')?.value, 64),
  }
}

/** Cart sent by our own small WordPress plugin (topic "wcrm.cart"). */
export function parseWooCart(p: Obj): StoreCart | null {
  const id = str(p.cart_id, 64)
  if (!id) return null
  return {
    externalId: id,
    customer: {
      name: str(p.name, 120),
      phone: checkoutPhone(p.phone, p.country),
      email: str(p.email)?.toLowerCase() ?? null,
    },
    total: num(p.total),
    currency: str(p.currency, 3)?.toUpperCase() ?? null,
    items: cartItems(p.items),
    recoverUrl: httpUrl(p.recover_url),
    updatedAt: time(p.updated_at),
    completed: p.completed === true,
  }
}

const cartItems = (v: unknown): StoreItem[] =>
  arr(v)
    .slice(0, 50)
    .map((l) => ({ name: str(l.name ?? l.title, 150) ?? '?', quantity: num(l.quantity) ?? 1, price: num(l.price) }))

export function parseWooEvent(topic: string, body: unknown): StoreEvent {
  const p = obj(body)
  if (topic === 'wcrm.cart') {
    const cart = parseWooCart(p)
    return cart ? { kind: 'cart', cart } : { kind: 'ignored' }
  }
  if (topic === 'order.created' || topic === 'order.updated' || topic === 'order.restored') {
    const order = parseWooOrder(p)
    return order ? { kind: 'order', order } : { kind: 'ignored' }
  }
  return { kind: 'ignored' }
}

// ------------------------------------------------------------
// Shopify (webhooks made in Settings → Notifications → Webhooks)
// ------------------------------------------------------------

function shopifyCustomer(p: Obj): StoreCustomer {
  const ship = obj(p.shipping_address)
  const bill = obj(p.billing_address)
  const cust = obj(p.customer)
  const def = obj(cust.default_address)
  const country = ship.country_code ?? bill.country_code ?? def.country_code
  const phone = [p.phone, ship.phone, bill.phone, cust.phone, def.phone]
    .map((x) => checkoutPhone(x, country))
    .find((x): x is string => Boolean(x))
  return {
    name: fullName(cust) ?? fullName(ship) ?? fullName(bill) ?? str(ship.name, 120),
    phone: phone ?? null,
    email: (str(p.email) ?? str(p.contact_email) ?? str(cust.email))?.toLowerCase() ?? null,
  }
}

const shopifyItems = (v: unknown): StoreItem[] =>
  arr(v)
    .slice(0, 50)
    .map((l) => ({
      id: str(l.product_id, 40) ?? undefined,
      name: str(l.name ?? l.title, 150) ?? '?',
      quantity: num(l.quantity) ?? 1,
      price: num(l.price),
    }))

export function shopifyStage(p: Obj): OrderStage {
  if (p.cancelled_at) return 'cancelled'
  if (p.financial_status === 'refunded') return 'refunded'
  const active = arr(p.fulfillments).filter((f) => f.status !== 'cancelled' && f.status !== 'error')
  if (p.fulfillment_status === 'fulfilled') {
    const delivered = active.length > 0 && active.every((f) => f.shipment_status === 'delivered')
    return delivered ? 'completed' : 'shipped'
  }
  return 'placed'
}

export function parseShopifyOrder(p: Obj): StoreOrder | null {
  const id = str(p.id, 40)
  if (!id) return null
  const fulfil = arr(p.fulfillments)
    .filter((f) => f.status !== 'cancelled')
    .at(-1)
  const urls = fulfil && Array.isArray(fulfil.tracking_urls) ? fulfil.tracking_urls : []
  const stage = shopifyStage(p)
  return {
    externalId: id,
    number: (str(p.name, 40) ?? str(p.order_number, 40) ?? id).replace(/^#/, ''),
    stage,
    storeStatus: [str(p.financial_status, 40), str(p.fulfillment_status, 40)].filter(Boolean).join(' / ') || stage,
    customer: shopifyCustomer(p),
    total: num(p.current_total_price ?? p.total_price),
    currency: str(p.currency, 3)?.toUpperCase() ?? null,
    items: shopifyItems(p.line_items),
    trackingNumber: fulfil ? str(fulfil.tracking_number, 80) : null,
    trackingUrl: fulfil ? httpUrl(fulfil.tracking_url ?? urls[0]) : null,
    orderUrl: httpUrl(p.order_status_url),
    createdAt: time(p.created_at),
    updatedAt: time(p.updated_at),
    cartId: str(p.checkout_token, 64),
  }
}

export function parseShopifyCheckout(p: Obj): StoreCart | null {
  const id = str(p.token, 64)
  if (!id) return null
  return {
    externalId: id,
    customer: shopifyCustomer(p),
    total: num(p.total_price),
    currency: str(p.presentment_currency ?? p.currency, 3)?.toUpperCase() ?? null,
    items: shopifyItems(p.line_items),
    recoverUrl: httpUrl(p.abandoned_checkout_url),
    updatedAt: time(p.updated_at),
    completed: Boolean(p.completed_at),
  }
}

export function parseShopifyEvent(topic: string, body: unknown): StoreEvent {
  const p = obj(body)
  if (/^orders\/(create|updated|paid|fulfilled|partially_fulfilled|cancelled|edited)$/.test(topic)) {
    // "orders/edited" carries only a diff, not an order.
    if (topic === 'orders/edited') return { kind: 'ignored' }
    const order = parseShopifyOrder(p)
    return order ? { kind: 'order', order } : { kind: 'ignored' }
  }
  if (topic === 'checkouts/create' || topic === 'checkouts/update') {
    const cart = parseShopifyCheckout(p)
    return cart ? { kind: 'cart', cart } : { kind: 'ignored' }
  }
  return { kind: 'ignored' }
}
