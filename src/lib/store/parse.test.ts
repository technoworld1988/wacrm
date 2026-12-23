import { describe, expect, it } from 'vitest'
import { checkoutPhone, httpUrl, parseShopifyEvent, parseWooEvent, shopifyStage, signBody, verifySignature, wooStage } from './parse'
import { itemsText, money, renderStoreVariable } from './render'
import { cleanStoreUrl, connectionCode, parseStoreSettings } from './settings'
import woo from './woo-fixtures.json'

describe('signature', () => {
  it('accepts only the exact body and secret', () => {
    const s = signBody('{"a":1}', 'k')
    expect(verifySignature('{"a":1}', s, 'k')).toBe(true)
    expect(verifySignature('{"a":2}', s, 'k')).toBe(false)
    expect(verifySignature('{"a":1}', s, 'other')).toBe(false)
    expect(verifySignature('{"a":1}', null, 'k')).toBe(false)
    expect(verifySignature('', signBody('', ''), '')).toBe(false)
  })
})

describe('checkoutPhone', () => {
  it.each([
    ['98765 43210', 'IN', '919876543210'],
    ['09876543210', 'IN', '919876543210'],
    ['+91 98765-43210', 'IN', '919876543210'],
    ['919876543210', 'IN', '919876543210'],
    // A 10-digit Indian mobile that happens to start with 91.
    ['9123456789', 'IN', '919123456789'],
    ['0091 9123456789', '', '919123456789'],
    ['9876543210', undefined, '919876543210'],
    ['050 123 4567', 'AE', '971501234567'],
    ['+44 7911 123456', 'IN', '447911123456'],
    ['4155552671', 'US', '14155552671'],
  ])('%s (%s) → %s', (raw, country, want) => expect(checkoutPhone(raw, country)).toBe(want))
  it.each([['033 2456 7890', 'IN'], ['12345', 'IN'], ['98765432101', 'IN'], ['612345678', 'FR'], ['', 'IN'], [null, 'IN']])(
    'will not guess: %s (%s)',
    (raw, country) => expect(checkoutPhone(raw, country)).toBeNull(),
  )
})

describe('WooCommerce', () => {
  it('reads real orders', () => {
    const e = parseWooEvent('order.updated', woo.completed)
    expect(e).toMatchObject({
      kind: 'order',
      order: { stage: 'completed', trackingNumber: 'DTDC123', total: 4998, currency: 'INR', customer: { phone: '919000011111' } },
    })
    expect(parseWooEvent('order.created', woo.pending)).toMatchObject({ order: { stage: 'unpaid' } })
    expect(parseWooEvent('order.updated', woo.refunded)).toMatchObject({ order: { stage: 'refunded' } })
    expect(parseWooEvent('wcrm.cart', woo.cart)).toMatchObject({ kind: 'cart', cart: { completed: false } })
  })
  it('understands statuses added by shipping plugins', () => {
    expect(['wc-shipped', 'dispatched', 'out-for-delivery', 'delivered', 'undelivered', 'checkout-draft', 'packing'].map(wooStage)).toEqual([
      'shipped', 'shipped', 'shipped', 'completed', 'placed', null, 'placed',
    ])
  })
  it('ignores other topics, drafts and junk', () => {
    expect(parseWooEvent('product.updated', { id: 1 }).kind).toBe('ignored')
    expect(parseWooEvent('order.created', { id: 1, status: 'checkout-draft' }).kind).toBe('ignored')
    expect(parseWooEvent('order.created', { code: 'rest_no_route' }).kind).toBe('ignored')
    expect(parseWooEvent('order.created', null).kind).toBe('ignored')
  })
})

// Shape from Shopify's published order / checkout webhook reference.
const shopOrder = {
  id: 820982911946154500, name: '#1042', order_number: 1042, currency: 'INR', total_price: '1899.00', current_total_price: '1899.00',
  created_at: '2026-12-24T11:00:00+05:30', updated_at: '2026-12-24T11:05:00+05:30', cancelled_at: null,
  financial_status: 'paid', fulfillment_status: null, checkout_token: 'chk_1', order_status_url: 'https://x.myshopify.com/1/orders/a',
  email: 'A@B.com', phone: null, customer: { first_name: 'Neha', last_name: 'Shah', phone: null },
  shipping_address: { phone: '98200 12345', country_code: 'IN' }, line_items: [{ product_id: 1, name: 'Kurti - M', quantity: 1, price: '1899.00' }],
  fulfillments: [] as Record<string, unknown>[],
}
describe('Shopify', () => {
  it('reads an order, finding the phone on the address', () => {
    expect(parseShopifyEvent('orders/create', shopOrder)).toMatchObject({
      kind: 'order',
      order: {
        number: '1042', stage: 'placed', total: 1899, cartId: 'chk_1', createdAt: '2026-12-24T05:30:00.000Z',
        customer: { name: 'Neha Shah', phone: '919820012345', email: 'a@b.com' },
      },
    })
  })
  it('follows fulfilment to delivery, cancel and refund', () => {
    const f = (s: string | null) => ({ ...shopOrder, fulfillment_status: 'fulfilled', fulfillments: [{ status: 'success', shipment_status: s, tracking_number: 'BD9', tracking_urls: ['https://t.example/BD9'] }] })
    expect(parseShopifyEvent('orders/updated', f(null))).toMatchObject({ order: { stage: 'shipped', trackingNumber: 'BD9', trackingUrl: 'https://t.example/BD9' } })
    expect(shopifyStage(f('delivered'))).toBe('completed')
    expect(shopifyStage({ ...shopOrder, cancelled_at: 'x' })).toBe('cancelled')
    expect(shopifyStage({ ...shopOrder, financial_status: 'refunded' })).toBe('refunded')
    // Cash on delivery is "pending" money but a real order.
    expect(shopifyStage({ ...shopOrder, financial_status: 'pending' })).toBe('placed')
  })
  it('reads checkouts and ignores the rest', () => {
    const c = { token: 'chk_1', abandoned_checkout_url: 'https://x.myshopify.com/r', completed_at: null, currency: 'INR', total_price: '500.00', phone: '+919820012345', line_items: [{ title: 'Cup', quantity: 2, price: '250' }] }
    expect(parseShopifyEvent('checkouts/update', c)).toMatchObject({ kind: 'cart', cart: { externalId: 'chk_1', completed: false, customer: { phone: '919820012345' } } })
    expect(parseShopifyEvent('checkouts/update', { ...c, completed_at: 'x' })).toMatchObject({ cart: { completed: true } })
    expect(parseShopifyEvent('orders/edited', { order_edit: {} }).kind).toBe('ignored')
    expect(parseShopifyEvent('shop/update', {}).kind).toBe('ignored')
  })
})

describe('message words', () => {
  const v = { name: 'Priya Sen', order: '5', total: 2499.5, currency: 'INR', items: [{ name: 'A', quantity: 1 }, { name: 'B', quantity: 2 }, { name: 'C', quantity: 1 }, { name: 'D', quantity: 1 }], store: 'Shop' }
  it('fills and cleans', () => {
    expect(renderStoreVariable('Hi {{first_name}},\n\n #{{order}}     {{ total }}', v)).toBe('Hi Priya, #5 ₹2,499.50')
    expect(itemsText(v.items)).toBe('1 x A, 2 x B, 1 x C and 1 more')
    expect(renderStoreVariable('{{tracking}}', v)).toBe('-')
    expect(renderStoreVariable('{{first_name}}', { ...v, name: null })).toBe('there')
    expect(money(10, 'NOTACODE')).toBe('NOTACODE 10')
  })
  it('a shopper cannot inject another word through their name', () => {
    expect(renderStoreVariable('{{name}}', { ...v, name: '{{order}}' })).toBe('{{order}}')
  })
  it('only web links pass', () => {
    expect(httpUrl('javascript:alert(1)')).toBeNull()
    expect(httpUrl('https://a.b/c')).toBe('https://a.b/c')
  })
})

describe('settings', () => {
  const id = '11111111-1111-4111-8111-111111111111'
  it('accepts good input and rejects bad', () => {
    expect(parseStoreSettings({ id, stage_messages: { placed: { template: 'order_ok', language: 'en', variables: ['{{name}}'] }, cart: null }, cart_delay_minutes: 60 })).toMatchObject({ ok: true })
    for (const bad of [
      { stage_messages: { hacked: { template: 'a' } } }, { stage_messages: { placed: { template: 'A B' } } },
      { stage_messages: { placed: { template: 'a', variables: [''] } } }, { cart_delay_minutes: 5 }, { daily_limit: 0 }, { secret: 'short' }, { store_url: 'x' }, { tag_id: '1' },
    ]) expect(parseStoreSettings({ id, ...bad }).ok).toBe(false)
  })
  it('cleans the shop address and builds the plugin code', () => {
    expect(cleanStoreUrl('myshop.com/')).toBe('https://myshop.com')
    expect(cleanStoreUrl('ftp://x.com')).toBeNull()
    const code = connectionCode('https://w.app/api/store/x', 's')
    expect(JSON.parse(Buffer.from(code.slice(6), 'base64url').toString())).toEqual({ u: 'https://w.app/api/store/x', s: 's' })
  })
})
