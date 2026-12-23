import { beforeEach, describe, expect, it, vi } from 'vitest'

const KEY = 'a'.repeat(32)
let row: Record<string, unknown> | null
const updates: unknown[] = []
const pending: Promise<unknown>[] = []
const orders = vi.fn(async (..._a: unknown[]) => ({}))
const carts = vi.fn(async (..._a: unknown[]) => 'saved')

vi.mock('next/server', async (orig) => ({
  ...(await orig<typeof import('next/server')>()),
  after: (fn: () => Promise<unknown>) => void pending.push(fn()),
}))
vi.mock('@/lib/automations/admin-client', () => ({
  supabaseAdmin: () => ({
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) }),
      update: (u: unknown) => ({ eq: async () => void updates.push(u) }),
    }),
  }),
}))
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (s: string) => s.replace('enc:', '') }))
vi.mock('@/lib/store/process', () => ({
  CONNECTION_COLUMNS: 'id',
  processStoreOrder: (...a: unknown[]) => orders(...a),
  saveStoreCart: (...a: unknown[]) => carts(...a),
}))

import { signBody } from '@/lib/store/parse'
import woo from '@/lib/store/woo-fixtures.json'
import { POST } from './route'

const call = (raw: string, headers: Record<string, string> = {}, key = KEY) =>
  POST(new Request(`https://w.app/api/store/${key}`, { method: 'POST', body: raw, headers }), { params: Promise.resolve({ key }) })
const wooHeaders = (raw: string, topic: string, secret = 's3cret') => ({
  'x-wc-webhook-topic': topic,
  'x-wc-webhook-signature': signBody(raw, secret),
})

beforeEach(() => {
  row = { id: 'c1', platform: 'woocommerce', enabled: true, secret_enc: 'enc:s3cret' }
  updates.length = 0
  pending.length = 0
  orders.mockClear()
  carts.mockClear()
})

describe('store webhook', () => {
  it('accepts a signed order and cart', async () => {
    const o = JSON.stringify(woo.processing)
    expect((await call(o, wooHeaders(o, 'order.updated'))).status).toBe(200)
    const c = JSON.stringify(woo.cart)
    expect((await call(c, wooHeaders(c, 'wcrm.cart'))).status).toBe(200)
    await Promise.all(pending)
    expect(orders).toHaveBeenCalledOnce()
    expect(carts).toHaveBeenCalledOnce()
    expect(updates[0]).toMatchObject({ last_error: null })
  })
  it('refuses unsigned, wrongly signed, unknown and secret-less stores', async () => {
    const o = JSON.stringify(woo.processing)
    expect((await call(o)).status).toBe(401)
    expect((await call(o, wooHeaders(o, 'order.updated', 'wrong'))).status).toBe(401)
    expect((await call(o, wooHeaders(o, 'order.updated'), 'nope')).status).toBe(404)
    row = { id: 'c1', platform: 'shopify', enabled: true, secret_enc: null }
    expect((await call(o, { 'x-shopify-topic': 'orders/create', 'x-shopify-hmac-sha256': signBody(o, '') })).status).toBe(401)
    row = null
    expect((await call(o, wooHeaders(o, 'order.updated'))).status).toBe(404)
    expect(orders).not.toHaveBeenCalled()
  })
  it('answers WooCommerce’s address check without storing anything', async () => {
    expect((await call('webhook_id=12')).status).toBe(200)
    expect(pending).toHaveLength(0)
  })
  it('a switched-off store is acknowledged but ignored', async () => {
    row!.enabled = false
    const o = JSON.stringify(woo.processing)
    expect((await call(o, wooHeaders(o, 'order.updated'))).status).toBe(200)
    expect(pending).toHaveLength(0)
  })
  it('reads Shopify headers, and shows a processing error to the client', async () => {
    row = { id: 'c1', platform: 'shopify', enabled: true, secret_enc: 'enc:shpss' }
    orders.mockRejectedValueOnce(new Error('Order not saved: boom'))
    const o = JSON.stringify({ id: 5, name: '#5', line_items: [] })
    expect((await call(o, { 'x-shopify-topic': 'orders/create', 'x-shopify-hmac-sha256': signBody(o, 'shpss') })).status).toBe(200)
    await Promise.all(pending)
    expect(updates[0]).toMatchObject({ last_error: 'Order not saved: boom' })
  })
})
