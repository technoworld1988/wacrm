import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { decrypt } from '@/lib/whatsapp/encryption'
import {
  CATALOG_ID_RE,
  fetchCatalogProducts,
  fetchCommerceSettings,
  fetchLinkedCatalog,
  RETAILER_ID_RE,
  updateCommerceSettings,
} from '@/lib/whatsapp/catalog'
import { listAccountNumbers, pickAccountNumber } from '@/lib/whatsapp/numbers'

// The WhatsApp catalogue linked to a number (migration 077).
// GET ?conversation= | ?number=: any member — catalogue id + products.
// POST { number, action: 'connect', catalog_id? }: admin — find (or set)
//   the catalogue, then read its products if Meta allows it.
// POST { number, action: 'settings', cart, visible }: admin.
// POST { number, action: 'add', retailer_id, name, price? }: admin.
// DELETE ?number=            : admin — disconnect.
// DELETE ?number=&product=   : admin — remove one typed-in product.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_PRODUCTS = 1000
const uuid = (v: unknown): string | null => (typeof v === 'string' && UUID.test(v) ? v : null)
const bad = (error: string, status = 400) => NextResponse.json({ error }, { status })

export async function GET(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('viewer')
    const q = new URL(request.url).searchParams
    const number = await pickAccountNumber(supabase, accountId, {
      configId: uuid(q.get('number')),
      conversationId: uuid(q.get('conversation')),
      columns: 'id, catalog_id, is_default, created_at',
    })
    const catalogId = (number?.catalog_id as string | null | undefined) ?? null
    if (!number || !catalogId) return NextResponse.json({ catalog_id: null, products: [] })
    const { data, error } = await supabase
      .from('whatsapp_catalog_products')
      .select('id, retailer_id, name, price, image_url, available, source')
      .eq('account_id', accountId)
      .eq('catalog_id', catalogId)
      .order('name')
      .limit(MAX_PRODUCTS)
    if (error) return bad(error.message, 500)
    return NextResponse.json({ catalog_id: catalogId, products: data ?? [] })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** The admin's own number, with its token. A wrong id is an error, never "use the default". */
async function ownNumber(accountId: string, id: string | null) {
  if (!id) return null
  return (await listAccountNumbers(supabaseAdmin(), accountId)).find((n) => n.id === id) ?? null
}

export async function POST(request: Request) {
  try {
    const { accountId } = await requireRole('admin')
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    const number = await ownNumber(accountId, uuid(body?.number))
    if (!body || !number) return bad('invalid_number')
    const db = supabaseAdmin()

    if (body.action === 'connect') {
      const token = decrypt(number.access_token)
      let catalogId = typeof body.catalog_id === 'string' ? body.catalog_id.trim() : ''
      if (catalogId && !CATALOG_ID_RE.test(catalogId)) return bad('invalid_catalog')
      if (!catalogId) {
        if (!number.waba_id) return bad('not_found')
        // Not allowed to look, or none linked: the client can type the ID.
        const found = await fetchLinkedCatalog(number.waba_id, token).catch(() => null)
        if (!found || !CATALOG_ID_RE.test(found.id)) return bad('not_found', 404)
        catalogId = found.id
      }
      const { error } = await db
        .from('whatsapp_config')
        .update({ catalog_id: catalogId, updated_at: new Date().toISOString() })
        .eq('id', number.id)
        .eq('account_id', accountId)
      if (error) return bad(error.message, 500)

      let synced: number | null = null
      try {
        const products = await fetchCatalogProducts(catalogId, token)
        const now = new Date().toISOString()
        if (products.length > 0) {
          const { error: upErr } = await db.from('whatsapp_catalog_products').upsert(
            products.map((p) => ({ ...p, account_id: accountId, catalog_id: catalogId, source: 'meta', updated_at: now })),
            { onConflict: 'account_id,catalog_id,retailer_id' },
          )
          if (upErr) return bad(upErr.message, 500)
          // Products deleted at Meta; typed-in ones stay.
          await db
            .from('whatsapp_catalog_products')
            .delete()
            .eq('account_id', accountId)
            .eq('catalog_id', catalogId)
            .eq('source', 'meta')
            .lt('updated_at', now)
        }
        synced = products.length
      } catch (err) {
        console.warn('[catalog] products not readable:', err instanceof Error ? err.message : err)
      }
      const settings = await fetchCommerceSettings(number.phone_number_id, token).catch(() => null)
      return NextResponse.json({ catalog_id: catalogId, synced, settings })
    }

    if (body.action === 'settings') {
      if (typeof body.cart !== 'boolean' || typeof body.visible !== 'boolean') return bad('invalid_body')
      try {
        await updateCommerceSettings(number.phone_number_id, decrypt(number.access_token), { cart: body.cart, visible: body.visible })
      } catch (err) {
        return bad(err instanceof Error ? err.message : 'failed', 502)
      }
      return NextResponse.json({ ok: true })
    }

    if (body.action === 'add') {
      const catalogId = number.catalog_id as string | null | undefined
      if (!catalogId) return bad('not_connected')
      const retailerId = typeof body.retailer_id === 'string' ? body.retailer_id.trim() : ''
      const name = typeof body.name === 'string' ? body.name.trim().slice(0, 200) : ''
      const price = typeof body.price === 'string' && body.price.trim() ? body.price.trim().slice(0, 40) : null
      if (!RETAILER_ID_RE.test(retailerId) || !name) return bad('invalid_product')
      const { count } = await db
        .from('whatsapp_catalog_products')
        .select('id', { count: 'exact', head: true })
        .eq('account_id', accountId)
      if ((count ?? 0) >= MAX_PRODUCTS) return bad('too_many_products')
      const { error } = await db.from('whatsapp_catalog_products').upsert(
        { account_id: accountId, catalog_id: catalogId, retailer_id: retailerId, name, price, source: 'manual', updated_at: new Date().toISOString() },
        { onConflict: 'account_id,catalog_id,retailer_id' },
      )
      if (error) return bad(error.message, 500)
      return NextResponse.json({ ok: true })
    }
    return bad('invalid_action')
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function DELETE(request: Request) {
  try {
    const { accountId } = await requireRole('admin')
    const q = new URL(request.url).searchParams
    const number = await ownNumber(accountId, uuid(q.get('number')))
    if (!number) return bad('invalid_number')
    const db = supabaseAdmin()
    if (q.has('product')) {
      const product = uuid(q.get('product'))
      if (!product) return bad('invalid_product')
      const { error } = await db.from('whatsapp_catalog_products').delete().eq('id', product).eq('account_id', accountId)
      return error ? bad(error.message, 500) : NextResponse.json({ ok: true })
    }
    const { error } = await db.from('whatsapp_config').update({ catalog_id: null }).eq('id', number.id).eq('account_id', accountId)
    return error ? bad(error.message, 500) : NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
