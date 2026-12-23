import { after, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { decrypt } from '@/lib/whatsapp/encryption'
import { PUBLIC_KEY_RE } from '@/lib/web-forms/input'
import { parseShopifyEvent, parseWooEvent, verifySignature } from '@/lib/store/parse'
import { CONNECTION_COLUMNS, processStoreOrder, saveStoreCart, type StoreConnectionRow } from '@/lib/store/process'
import type { StoreEvent } from '@/lib/store/types'

// Webhooks from a client's WooCommerce or Shopify store (migration 076).
//
// Nothing is trusted until the HMAC over the raw body matches this
// store's secret. The shop gets its 200 at once (Shopify waits only 5
// seconds, and both platforms switch a webhook off after repeated
// failures); the WhatsApp work runs after the response.

export const maxDuration = 60
const MAX_BODY = 1_000_000

export async function POST(request: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params
  if (!PUBLIC_KEY_RE.test(key)) return NextResponse.json({ error: 'not_found' }, { status: 404 })
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY) {
    return NextResponse.json({ error: 'too_large' }, { status: 413 })
  }
  const raw = await request.text()
  if (raw.length > MAX_BODY) return NextResponse.json({ error: 'too_large' }, { status: 413 })

  const db = supabaseAdmin()
  const { data, error } = await db
    .from('store_connections')
    .select(`${CONNECTION_COLUMNS}, secret_enc`)
    .eq('public_key', key)
    .maybeSingle()
  if (error) return NextResponse.json({ error: 'unavailable' }, { status: 503 })
  const conn = data as (StoreConnectionRow & { secret_enc: string | null }) | null
  if (!conn) return NextResponse.json({ error: 'not_found' }, { status: 404 })

  // WooCommerce checks the address when a webhook is saved, with an
  // unsigned "webhook_id=12". Answer it; nothing is stored.
  if (conn.platform === 'woocommerce' && /^webhook_id=\d+$/.test(raw)) return NextResponse.json({ ok: true })

  const header = request.headers.get(conn.platform === 'shopify' ? 'x-shopify-hmac-sha256' : 'x-wc-webhook-signature')
  let secret = ''
  try {
    secret = conn.secret_enc ? decrypt(conn.secret_enc) : ''
  } catch {
    secret = ''
  }
  if (!verifySignature(raw, header, secret)) return NextResponse.json({ error: 'bad_signature' }, { status: 401 })
  // Switched off here: say OK so the shop doesn't disable the webhook.
  if (!conn.enabled) return NextResponse.json({ ok: true, ignored: true })

  let event: StoreEvent = { kind: 'ignored' }
  try {
    const body = JSON.parse(raw)
    event =
      conn.platform === 'shopify'
        ? parseShopifyEvent((request.headers.get('x-shopify-topic') ?? '').toLowerCase(), body)
        : parseWooEvent((request.headers.get('x-wc-webhook-topic') ?? '').toLowerCase(), body)
  } catch {
    return NextResponse.json({ error: 'bad_request' }, { status: 400 })
  }

  after(async () => {
    const seen = { last_event_at: new Date().toISOString(), last_error: null as string | null }
    try {
      if (event.kind === 'order') await processStoreOrder(conn, event.order)
      else if (event.kind === 'cart') await saveStoreCart(conn, event.cart)
    } catch (err) {
      seen.last_error = (err instanceof Error ? err.message : String(err)).slice(0, 500)
      console.error('[store] processing failed:', { store: conn.id, message: seen.last_error })
    }
    await db.from('store_connections').update(seen).eq('id', conn.id)
  })
  return NextResponse.json({ ok: true })
}
