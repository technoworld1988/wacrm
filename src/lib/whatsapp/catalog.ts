// ============================================================
// WhatsApp catalogue (migration 077): product messages out, orders in.
//
// Sending needs only the normal WhatsApp permissions. Reading product
// names from Meta needs catalog_management, which our app may not have,
// so every read is best-effort and the client can type the list instead.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import { itemsText, money } from '@/lib/store/render'
import type { StoreItem } from '@/lib/store/types'

// Same Graph version as meta-api.ts. Not imported from there: this file is
// also used by the inbox composer in the browser.
const GRAPH = 'https://graph.facebook.com/v21.0'

export const CATALOG_LIMITS = { maxProducts: 30, body: 1024, header: 60, footer: 60, sectionTitle: 24 } as const
export const CATALOG_ID_RE = /^\d{5,30}$/
export const RETAILER_ID_RE = /^[^\s\u0000-\u001f][^\u0000-\u001f]{0,99}$/

/** "Browse our catalogue" button. */
export interface CatalogPayload {
  kind: 'catalog'
  body: string
  footer?: string
}
/** One product card, or a list of up to 30. Names are kept for our inbox only. */
export interface ProductsPayload {
  kind: 'products'
  body: string
  header?: string
  footer?: string
  items: { retailer_id: string; name: string }[]
}
export type ProductPayload = CatalogPayload | ProductsPayload

export function isProductPayload(p: unknown): p is ProductPayload {
  const kind = (p as { kind?: unknown } | null)?.kind
  return kind === 'catalog' || kind === 'products'
}

export function validateProductPayload(p: ProductPayload): { ok: true } | { ok: false; error: string } {
  const fail = (error: string) => ({ ok: false as const, error })
  if (typeof p.body !== 'string' || !p.body.trim()) return fail('Message text is required.')
  if (p.body.length > CATALOG_LIMITS.body) return fail(`Message text exceeds ${CATALOG_LIMITS.body} characters.`)
  if (p.footer !== undefined && (typeof p.footer !== 'string' || p.footer.length > CATALOG_LIMITS.footer)) return fail('Footer is too long.')
  if (p.kind === 'catalog') return { ok: true }
  if (p.header !== undefined && (typeof p.header !== 'string' || p.header.length > CATALOG_LIMITS.header)) return fail('Title is too long.')
  if (!Array.isArray(p.items) || p.items.length < 1) return fail('Choose at least one product.')
  if (p.items.length > CATALOG_LIMITS.maxProducts) return fail(`Choose at most ${CATALOG_LIMITS.maxProducts} products.`)
  const seen = new Set<string>()
  for (const i of p.items) {
    if (typeof i?.retailer_id !== 'string' || !RETAILER_ID_RE.test(i.retailer_id)) return fail('A product has no valid ID.')
    if (seen.has(i.retailer_id)) return fail('The same product is chosen twice.')
    seen.add(i.retailer_id)
  }
  if (p.items.length > 1 && !p.header?.trim()) return fail('A list of products needs a title.')
  return { ok: true }
}

/** Our payload → Meta's `interactive` object. */
export function buildProductInteractive(p: ProductPayload, catalogId: string): Record<string, unknown> {
  const footer = p.footer?.trim() ? { footer: { text: p.footer } } : {}
  if (p.kind === 'catalog') {
    return { type: 'catalog_message', body: { text: p.body }, action: { name: 'catalog_message' }, ...footer }
  }
  if (p.items.length === 1) {
    // Meta draws the product itself as the header here.
    return {
      type: 'product',
      body: { text: p.body },
      action: { catalog_id: catalogId, product_retailer_id: p.items[0].retailer_id },
      ...footer,
    }
  }
  return {
    type: 'product_list',
    header: { type: 'text', text: p.header },
    body: { text: p.body },
    action: {
      catalog_id: catalogId,
      sections: [
        {
          title: (p.header ?? '').slice(0, CATALOG_LIMITS.sectionTitle).trim(),
          product_items: p.items.map((i) => ({ product_retailer_id: i.retailer_id })),
        },
      ],
    },
    ...footer,
  }
}

// ------------------------------------------------------------
// Reading from Meta
// ------------------------------------------------------------

export interface CatalogProduct {
  retailer_id: string
  name: string
  price: string | null
  image_url: string | null
  available: boolean
}

async function graph(path: string, token: string, init?: RequestInit): Promise<Record<string, unknown>> {
  const res = await fetch(`${GRAPH}/${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15_000),
  })
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok) {
    const message = (json.error as { message?: string } | undefined)?.message
    throw new Error(message ?? `Meta answered ${res.status}`)
  }
  return json
}

const rows = (j: Record<string, unknown>): Record<string, unknown>[] =>
  Array.isArray(j.data) ? (j.data as Record<string, unknown>[]) : []

/** The catalogue linked to this WhatsApp Business Account, if Meta tells us. */
export async function fetchLinkedCatalog(wabaId: string, token: string): Promise<{ id: string; name: string | null } | null> {
  const first = rows(await graph(`${encodeURIComponent(wabaId)}/product_catalogs`, token))[0]
  return first?.id ? { id: String(first.id), name: typeof first.name === 'string' ? first.name : null } : null
}

/** Up to 500 products. Throws when the token may not read the catalogue. */
export async function fetchCatalogProducts(catalogId: string, token: string): Promise<CatalogProduct[]> {
  const out: CatalogProduct[] = []
  let after = ''
  for (let page = 0; page < 5; page++) {
    const q = new URLSearchParams({ fields: 'retailer_id,name,price,image_url,availability', limit: '100' })
    if (after) q.set('after', after)
    const json = await graph(`${encodeURIComponent(catalogId)}/products?${q}`, token)
    for (const p of rows(json)) {
      const id = typeof p.retailer_id === 'string' ? p.retailer_id : ''
      if (!RETAILER_ID_RE.test(id)) continue
      const image = typeof p.image_url === 'string' && p.image_url.startsWith('https://') ? p.image_url : null
      out.push({
        retailer_id: id,
        name: (typeof p.name === 'string' && p.name.trim() ? p.name.trim() : id).slice(0, 200),
        price: typeof p.price === 'string' ? p.price.slice(0, 40) : null,
        image_url: image,
        available: p.availability !== 'out of stock' && p.availability !== 'discontinued',
      })
    }
    const paging = json.paging as { next?: string; cursors?: { after?: string } } | undefined
    after = paging?.next ? (paging.cursors?.after ?? '') : ''
    if (!after) break
  }
  return out
}

export interface CommerceSettings {
  cart: boolean
  visible: boolean
}
export async function fetchCommerceSettings(phoneNumberId: string, token: string): Promise<CommerceSettings | null> {
  const first = rows(await graph(`${encodeURIComponent(phoneNumberId)}/whatsapp_commerce_settings`, token))[0]
  return first ? { cart: first.is_cart_enabled === true, visible: first.is_catalog_visible === true } : null
}
export async function updateCommerceSettings(phoneNumberId: string, token: string, s: CommerceSettings): Promise<void> {
  const q = new URLSearchParams({ is_cart_enabled: String(s.cart), is_catalog_visible: String(s.visible) })
  await graph(`${encodeURIComponent(phoneNumberId)}/whatsapp_commerce_settings?${q}`, token, { method: 'POST' })
}

// ------------------------------------------------------------
// Orders sent from the WhatsApp cart
// ------------------------------------------------------------

export interface IncomingOrder {
  catalog_id?: string
  text?: string
  product_items?: { product_retailer_id?: string; quantity?: number | string; item_price?: number | string; currency?: string }[]
}
export interface CatalogOrder {
  items: StoreItem[]
  total: number | null
  currency: string | null
  note: string | null
}

export function parseCatalogOrder(order: IncomingOrder | undefined, names: Map<string, string>): CatalogOrder {
  const lines = Array.isArray(order?.product_items) ? order.product_items.slice(0, 50) : []
  let total = 0
  let priced = lines.length > 0
  const items = lines.map((l) => {
    const id = String(l.product_retailer_id ?? '').slice(0, 100)
    const qty = Math.max(1, Math.floor(Number(l.quantity)) || 1)
    const price = l.item_price === undefined || l.item_price === null || l.item_price === '' ? NaN : Number(l.item_price)
    if (Number.isFinite(price)) total += price * qty
    else priced = false
    return { id, name: names.get(id) ?? (id || '?'), quantity: qty, price: Number.isFinite(price) ? price : null }
  })
  return {
    items,
    total: priced ? Math.round(total * 100) / 100 : null,
    currency: lines.find((l) => l.currency)?.currency?.toUpperCase().slice(0, 3) ?? null,
    note: typeof order?.text === 'string' && order.text.trim() ? order.text.trim().slice(0, 1000) : null,
  }
}

/** What staff see in the chat, and what the AI assistant reads. */
export function catalogOrderText(o: CatalogOrder): string {
  const head = `🛒 Order: ${itemsText(o.items, 20) || '?'}`
  const total = o.total === null ? '' : `\nTotal: ${money(o.total, o.currency)}`
  return `${head}${total}${o.note ? `\nNote: ${o.note}` : ''}`
}

export async function loadCatalogOrder(db: SupabaseClient, accountId: string, order: IncomingOrder | undefined): Promise<CatalogOrder> {
  const ids = (order?.product_items ?? []).map((l) => String(l.product_retailer_id ?? '')).filter(Boolean)
  const names = new Map<string, string>()
  if (ids.length > 0) {
    const { data } = await db
      .from('whatsapp_catalog_products')
      .select('retailer_id, name')
      .eq('account_id', accountId)
      .in('retailer_id', ids)
    for (const r of data ?? []) names.set(r.retailer_id as string, r.name as string)
  }
  return parseCatalogOrder(order, names)
}

/** Keep the order with the customer's other orders. Never throws. */
export async function saveCatalogOrder(
  db: SupabaseClient,
  args: { accountId: string; contactId: string; name: string | null; phone: string | null; messageId: string; at: string; order: CatalogOrder },
): Promise<void> {
  const { error } = await db.from('store_orders').insert({
    account_id: args.accountId,
    connection_id: null,
    source: 'whatsapp',
    external_id: args.messageId,
    // Short, readable, and unique enough to say out loud.
    order_number: `WA-${args.messageId.replace(/[^a-z0-9]/gi, '').slice(-6).toUpperCase()}`,
    contact_id: args.contactId,
    customer_name: args.name,
    phone: args.phone,
    stage: 'placed',
    store_status: 'whatsapp',
    total: args.order.total,
    currency: args.order.currency,
    items: args.order.items,
    external_created_at: args.at,
    external_updated_at: args.at,
  })
  if (error && error.code !== '23505') console.error('[catalog] order not saved:', error.message)
}
