import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildProductInteractive,
  catalogOrderText,
  fetchCatalogProducts,
  isProductPayload,
  parseCatalogOrder,
  validateProductPayload,
  type ProductPayload,
} from './catalog'
import { validateSendMessageParams } from './send-message'

const items = (n: number) => Array.from({ length: n }, (_, i) => ({ retailer_id: `sku-${i}`, name: `P${i}` }))

describe('product messages', () => {
  it('one product → a product card, without a header (Meta forbids it)', () => {
    expect(buildProductInteractive({ kind: 'products', body: 'Look', header: 'x', items: items(1) }, '123')).toEqual({
      type: 'product',
      body: { text: 'Look' },
      action: { catalog_id: '123', product_retailer_id: 'sku-0' },
    })
  })
  it('several → a list with a header and one section', () => {
    expect(buildProductInteractive({ kind: 'products', body: 'Look', header: 'Our very long list title here', items: items(2) }, '123')).toEqual({
      type: 'product_list',
      header: { type: 'text', text: 'Our very long list title here' },
      body: { text: 'Look' },
      action: {
        catalog_id: '123',
        sections: [{ title: 'Our very long list title', product_items: [{ product_retailer_id: 'sku-0' }, { product_retailer_id: 'sku-1' }] }],
      },
    })
  })
  it('whole catalogue', () => {
    expect(buildProductInteractive({ kind: 'catalog', body: 'Shop', footer: 'f' }, '1')).toEqual({
      type: 'catalog_message', body: { text: 'Shop' }, action: { name: 'catalog_message' }, footer: { text: 'f' },
    })
  })
  it('checks limits before calling Meta', () => {
    const ok = (p: unknown) => validateProductPayload(p as ProductPayload).ok
    expect(ok({ kind: 'catalog', body: 'a' })).toBe(true)
    expect(ok({ kind: 'products', body: 'a', header: 'h', items: items(30) })).toBe(true)
    for (const p of [
      { kind: 'catalog', body: ' ' }, { kind: 'products', body: 'a', items: [] }, { kind: 'products', body: 'a', header: 'h', items: items(31) },
      { kind: 'products', body: 'a', items: items(2) }, { kind: 'products', body: 'a', header: 'h', items: [items(1)[0], items(1)[0]] },
      { kind: 'products', body: 'a', items: [{ retailer_id: '' }] }, { kind: 'products', body: 'a', items: 'x' },
    ]) expect(ok(p)).toBe(false)
    expect(() => validateSendMessageParams({ messageType: 'interactive', interactivePayload: { kind: 'catalog', body: 'x' } })).not.toThrow()
    expect(() => validateSendMessageParams({ messageType: 'interactive', interactivePayload: { kind: 'catalog', body: '' } })).toThrow()
    expect(isProductPayload({ kind: 'buttons' })).toBe(false)
    expect(isProductPayload(null)).toBe(false)
  })
})

describe('orders from the WhatsApp cart', () => {
  const order = {
    catalog_id: '1', text: 'Please gift wrap',
    product_items: [{ product_retailer_id: 'sku-1', quantity: 2, item_price: 7.99, currency: 'INR' }, { product_retailer_id: 'sku-9', quantity: '1', item_price: '100', currency: 'INR' }],
  }
  it('names the items, adds up, keeps the note', () => {
    const o = parseCatalogOrder(order, new Map([['sku-1', 'Red Saree']]))
    expect(o).toMatchObject({ total: 115.98, currency: 'INR', note: 'Please gift wrap' })
    expect(catalogOrderText(o)).toBe('🛒 Order: 2 x Red Saree, 1 x sku-9\nTotal: ₹115.98\nNote: Please gift wrap')
  })
  it('never invents a total, and survives junk', () => {
    expect(parseCatalogOrder({ product_items: [{ product_retailer_id: 'a', quantity: 1 }] }, new Map()).total).toBeNull()
    expect(parseCatalogOrder(undefined, new Map())).toEqual({ items: [], total: null, currency: null, note: null })
    expect(parseCatalogOrder({ product_items: [{ quantity: -3 }] }, new Map()).items[0]).toMatchObject({ name: '?', quantity: 1 })
  })
})

describe('reading products from Meta', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('pages through, and drops rows without an ID', async () => {
    const pages = [
      { data: [{ retailer_id: 'a', name: 'A', price: '₹10', availability: 'in stock', image_url: 'https://i/a.jpg' }, { name: 'no id' }], paging: { next: 'x', cursors: { after: 'c1' } } },
      { data: [{ retailer_id: 'b', name: '', availability: 'out of stock', image_url: 'javascript:1' }] },
    ]
    const f = vi.fn(async (_url: string) => new Response(JSON.stringify(pages[f.mock.calls.length - 1])))
    vi.stubGlobal('fetch', f)
    expect(await fetchCatalogProducts('123', 't')).toEqual([
      { retailer_id: 'a', name: 'A', price: '₹10', image_url: 'https://i/a.jpg', available: true },
      { retailer_id: 'b', name: 'b', price: null, image_url: null, available: false },
    ])
    expect(f.mock.calls[1][0]).toContain('after=c1')
  })
  it('reports Meta’s refusal', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: { message: 'Missing permission' } }), { status: 403 }))
    await expect(fetchCatalogProducts('123', 't')).rejects.toThrow('Missing permission')
  })
})
