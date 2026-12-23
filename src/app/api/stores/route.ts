import { randomBytes } from 'node:crypto'
import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { decrypt, encrypt } from '@/lib/whatsapp/encryption'
import { newPublicKey } from '@/lib/web-forms/input'
import { cleanStoreUrl, connectionCode, isPlatform, parseStoreSettings } from '@/lib/store/settings'

// Manage connected online stores (migration 076).
// GET: any member — stores (never the secret), latest 50 orders + 30 carts.
// GET ?code=<id>: admin — address + secret for WooCommerce set-up.
// POST { platform, name, store_url? }: admin. PATCH { id, ... }: admin.
// DELETE ?id=: admin — removes the store with its orders and carts.

const PUBLIC_COLUMNS =
  'id, platform, name, store_url, public_key, enabled, tag_id, stage_messages, cart_enabled, cart_delay_minutes, daily_limit, last_event_at, last_error, created_at, secret_enc'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_STORES = 5

const publicView = ({ secret_enc, ...row }: Record<string, unknown>) => ({ ...row, has_secret: Boolean(secret_enc) })

export async function GET(request: Request) {
  try {
    const url = new URL(request.url)
    const codeFor = url.searchParams.get('code')
    const db = supabaseAdmin()

    if (codeFor) {
      const { accountId } = await requireRole('admin')
      if (!UUID.test(codeFor)) return NextResponse.json({ error: 'invalid_store' }, { status: 400 })
      const { data } = await db
        .from('store_connections')
        .select('platform, public_key, secret_enc')
        .eq('id', codeFor)
        .eq('account_id', accountId)
        .maybeSingle()
      // Shopify's secret belongs to the client's Shopify; never show it back.
      if (!data || data.platform !== 'woocommerce' || !data.secret_enc) {
        return NextResponse.json({ error: 'not_found' }, { status: 404 })
      }
      const endpoint = `${url.origin}/api/store/${data.public_key}`
      const secret = decrypt(data.secret_enc as string)
      return NextResponse.json(
        { endpoint, secret, code: connectionCode(endpoint, secret) },
        { headers: { 'Cache-Control': 'no-store' } },
      )
    }

    const { supabase, accountId } = await requireRole('viewer')
    const [stores, orders, carts, messages] = await Promise.all([
      db.from('store_connections').select(PUBLIC_COLUMNS).eq('account_id', accountId).order('created_at'),
      supabase
        .from('store_orders')
        .select('id, connection_id, source, order_number, customer_name, phone, stage, store_status, total, currency, items, created_at')
        .eq('account_id', accountId)
        .order('created_at', { ascending: false })
        .limit(50),
      supabase
        .from('store_carts')
        .select('id, connection_id, customer_name, phone, total, currency, items, status, error, remind_at, created_at')
        .eq('account_id', accountId)
        .order('created_at', { ascending: false })
        .limit(30),
      supabase
        .from('store_messages')
        .select('order_id, stage, status, error')
        .eq('account_id', accountId)
        .not('order_id', 'is', null)
        .order('created_at', { ascending: false })
        .limit(200),
    ])
    if (stores.error) return NextResponse.json({ error: stores.error.message }, { status: 500 })
    return NextResponse.json({
      stores: (stores.data ?? []).map((s) => publicView(s as Record<string, unknown>)),
      orders: orders.data ?? [],
      carts: carts.data ?? [],
      messages: messages.data ?? [],
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function POST(request: Request) {
  try {
    const { accountId } = await requireRole('admin')
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    if (!isPlatform(body?.platform)) return NextResponse.json({ error: 'invalid_platform' }, { status: 400 })
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 80) : ''
    if (!name) return NextResponse.json({ error: 'invalid_name' }, { status: 400 })
    const db = supabaseAdmin()
    const { count } = await db
      .from('store_connections')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', accountId)
    if ((count ?? 0) >= MAX_STORES) return NextResponse.json({ error: 'too_many_stores' }, { status: 400 })
    const { data, error } = await db
      .from('store_connections')
      .insert({
        account_id: accountId,
        platform: body.platform,
        name,
        store_url: cleanStoreUrl(body.store_url),
        public_key: newPublicKey(),
        // WooCommerce lets us choose the secret; Shopify shows its own.
        secret_enc: body.platform === 'woocommerce' ? encrypt(randomBytes(32).toString('hex')) : null,
      })
      .select(PUBLIC_COLUMNS)
      .single()
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ store: publicView(data as Record<string, unknown>) })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function PATCH(request: Request) {
  try {
    const { accountId } = await requireRole('admin')
    const parsed = parseStoreSettings(await request.json().catch(() => null))
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    const { id, secret, ...patch } = parsed.value
    const db = supabaseAdmin()
    if (patch.tag_id) {
      const { data: tag } = await db.from('tags').select('id').eq('id', patch.tag_id).eq('account_id', accountId).maybeSingle()
      if (!tag) return NextResponse.json({ error: 'invalid_tag' }, { status: 400 })
    }
    const { error, count } = await db
      .from('store_connections')
      .update(
        { ...patch, ...(secret ? { secret_enc: encrypt(secret) } : {}), updated_at: new Date().toISOString() },
        { count: 'exact' },
      )
      .eq('id', id)
      .eq('account_id', accountId)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    if (!count) return NextResponse.json({ error: 'not_found' }, { status: 404 })
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function DELETE(request: Request) {
  try {
    const { accountId } = await requireRole('admin')
    const id = new URL(request.url).searchParams.get('id')
    if (!id || !UUID.test(id)) return NextResponse.json({ error: 'invalid_store' }, { status: 400 })
    const { error } = await supabaseAdmin().from('store_connections').delete().eq('id', id).eq('account_id', accountId)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
