import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

const sent: { templateName: string; params: string[]; contactId: string }[] = []
const automations: { triggerType: string }[] = []
let failSend = false

vi.mock('@/lib/automations/admin-client', () => ({ supabaseAdmin: () => ({}) }))
vi.mock('@/lib/automations/meta-send', () => ({
  engineSendTemplate: vi.fn(async (a: (typeof sent)[number]) => {
    if (failSend) throw new Error('template not approved')
    sent.push(a)
    return { whatsapp_message_id: 'w' }
  }),
}))
vi.mock('@/lib/automations/engine', () => ({
  runAutomationsForTrigger: vi.fn(async (a: { triggerType: string }) => void automations.push(a)),
}))
vi.mock('@/lib/api/v1/contacts', () => ({ resolveAuditUserId: async () => 'owner' }))
vi.mock('@/lib/contacts/tag-events', () => ({ addContactTagAndDispatch: vi.fn(async () => undefined) }))
vi.mock('@/lib/whatsapp/resolve-conversation', () => ({ findOrCreateConversationRow: async () => ({ id: 'conv' }) }))
vi.mock('@/lib/meta/leads', () => ({ ensureTag: async () => 'tag', saveCustomAnswers: vi.fn(async () => undefined) }))
vi.mock('@/lib/contacts/dedupe', () => ({
  findExistingContact: async (db: { tables: Record<string, Row[]> }, _a: string, phone: string) =>
    db.tables.contacts.find((c) => c.phone === phone) ?? null,
  isUniqueViolation: (e: { code?: string } | null) => e?.code === '23505',
}))

import { processDueCartReminders, processStoreOrder, saveStoreCart, type StoreConnectionRow } from './process'
import { parseWooCart, parseWooOrder } from './parse'
import type { StoreCart, StoreOrder } from './types'
import woo from './woo-fixtures.json'

type Row = Record<string, unknown>
const UNIQUE: Record<string, string[][]> = {
  store_orders: [['connection_id', 'external_id']],
  store_carts: [['connection_id', 'external_id']],
  store_messages: [['order_id', 'stage'], ['cart_id', 'stage']],
  contacts: [['account_id', 'phone']],
}
let clock = 0

function fakeDb(seed: Record<string, Row[]> = {}) {
  const tables: Record<string, Row[]> = {
    store_connections: [], store_orders: [], store_carts: [], store_messages: [], contacts: [], contact_tags: [], ...seed,
  }
  let n = 0
  const from = (table: string) => {
    const tests: ((r: Row) => boolean)[] = []
    let op: { kind: 'select' | 'insert' | 'update' | 'upsert'; row?: Row } = { kind: 'select' }
    let counting = false
    const run = () => {
      if (op.kind === 'insert') {
        const row: Row = { id: `${table}-${++n}`, created_at: new Date(clock).toISOString(), status: table === 'store_carts' ? 'open' : table === 'store_messages' ? 'sending' : undefined, ...op.row }
        const clash = (UNIQUE[table] ?? []).some((cols) =>
          tables[table].some((r) => cols.every((c) => row[c] != null && r[c] === row[c])))
        if (clash) return { data: null, error: { code: '23505', message: 'duplicate' } }
        tables[table].push(row)
        return { data: [row], error: null }
      }
      const rows = tables[table].filter((r) => tests.every((t) => t(r)))
      if (op.kind === 'update') rows.forEach((r) => Object.assign(r, op.row))
      return { data: rows.map((r) => ({ ...r })), error: null, count: counting ? rows.length : undefined }
    }
    const api: Record<string, unknown> = {
      select: (_c?: string, o?: { count?: string }) => ((counting = Boolean(o?.count)), api),
      eq: (k: string, v: unknown) => (tests.push((r) => r[k] === v), api),
      in: (k: string, v: unknown[]) => (tests.push((r) => v.includes(r[k])), api),
      gte: (k: string, v: string) => (tests.push((r) => String(r[k]) >= v), api),
      lte: (k: string, v: string) => (tests.push((r) => r[k] != null && String(r[k]) <= v), api),
      order: () => api,
      limit: () => api,
      insert: (row: Row) => ((op = { kind: 'insert', row }), api),
      update: (row: Row) => ((op = { kind: 'update', row }), api),
      upsert: (row: Row) => ((op = { kind: 'upsert', row }), api),
      maybeSingle: async () => {
        const r = run()
        return { data: r.data?.[0] ?? null, error: r.error }
      },
      then: (ok: (v: unknown) => unknown) => ok(run()),
    }
    return api
  }
  return { from, tables } as unknown as SupabaseClient & { tables: Record<string, Row[]> }
}

const HOUR = 3_600_000
// 12:00 IST, inside sending hours.
const NOON = Date.parse('2026-12-24T06:30:00Z')
const tpl = (template: string, variables: string[] = []) => ({ template, language: 'en', variables })
const conn = (over: Partial<StoreConnectionRow> = {}): StoreConnectionRow => ({
  id: 'shop1', account_id: 'acc1', platform: 'woocommerce', name: 'Test Shop', store_url: 'https://shop.example',
  enabled: true, tag_id: null, cart_enabled: true, cart_delay_minutes: 60, daily_limit: 500,
  created_at: '2026-12-01T00:00:00Z',
  stage_messages: {
    placed: tpl('order_placed', ['{{first_name}}', '{{order}}', '{{total}}']),
    shipped: tpl('order_shipped', ['{{tracking}}']),
    completed: tpl('order_done'),
    cancelled: tpl('order_cancelled'),
    cart: tpl('cart_reminder', ['{{first_name}}', '{{items}}', '{{link}}']),
  },
  ...over,
})
const order = (over: Partial<StoreOrder> = {}): StoreOrder => ({
  externalId: '16', number: '16', stage: 'placed', storeStatus: 'processing',
  customer: { name: 'Ravi Das', phone: '919000011111', email: null },
  total: 4998, currency: 'INR', items: [{ name: 'Red Saree', quantity: 2 }],
  trackingNumber: null, trackingUrl: null, orderUrl: null, cartId: null,
  createdAt: new Date(NOON - 60_000).toISOString(), updatedAt: new Date(NOON).toISOString(), ...over,
})
const cart = (over: Partial<StoreCart> = {}): StoreCart => ({
  externalId: 'c1', customer: { name: 'Priya Sen', phone: '919876543210', email: null }, total: 2499, currency: 'INR',
  items: [{ name: 'Red Saree', quantity: 1 }], recoverUrl: 'https://shop.example/checkout', updatedAt: null, completed: false, ...over,
})
const at = (ms: number) => ((clock = ms), ms)

beforeEach(() => {
  sent.length = 0
  automations.length = 0
  failSend = false
  at(NOON)
})

describe('order updates', () => {
  it('saves the order and customer, and sends the filled-in template', async () => {
    const db = fakeDb()
    expect(await processStoreOrder(conn(), order(), NOON, db)).toEqual({ status: 'saved', sent: 'sent' })
    expect(sent[0]).toMatchObject({ templateName: 'order_placed', params: ['Ravi', '16', '₹4,998'] })
    expect(db.tables.contacts).toHaveLength(1)
    expect(db.tables.store_orders[0]).toMatchObject({ stage: 'placed', contact_id: db.tables.contacts[0].id })
    expect(automations.map((a) => a.triggerType)).toEqual(['new_contact_created'])
  })

  it('never sends the same stage twice, however often the shop retries', async () => {
    const db = fakeDb()
    for (let i = 0; i < 4; i++) await processStoreOrder(conn(), order({ updatedAt: new Date(NOON + i * 1000).toISOString() }), NOON, db)
    await Promise.all([1, 2, 3].map(() => processStoreOrder(conn(), order(), NOON, db)))
    expect(sent).toHaveLength(1)
    expect(db.tables.store_orders).toHaveLength(1)
  })

  it('two webhooks arriving together still send once', async () => {
    const db = fakeDb()
    await Promise.all([processStoreOrder(conn(), order(), NOON, db), processStoreOrder(conn(), order(), NOON, db)])
    expect(sent).toHaveLength(1)
    expect(db.tables.store_orders).toHaveLength(1)
    expect(db.tables.contacts).toHaveLength(1)
  })

  it('walks forward through the stages, and ignores late older events', async () => {
    const db = fakeDb()
    const t = (m: number) => new Date(NOON + m * 60_000).toISOString()
    await processStoreOrder(conn(), order({ updatedAt: t(0) }), NOON, db)
    await processStoreOrder(conn(), order({ stage: 'shipped', trackingNumber: 'DTDC1', updatedAt: t(5) }), NOON, db)
    expect(await processStoreOrder(conn(), order({ updatedAt: t(1) }), NOON, db)).toMatchObject({ status: 'stale' })
    // Moved back by hand in the shop: recorded, not announced.
    await processStoreOrder(conn(), order({ updatedAt: t(6) }), NOON, db)
    await processStoreOrder(conn(), order({ stage: 'completed', updatedAt: t(7) }), NOON, db)
    expect(sent.map((s) => s.templateName)).toEqual(['order_placed', 'order_shipped', 'order_done'])
    expect(sent[1].params).toEqual(['DTDC1'])
  })

  it('does not message customers of orders made before the shop was connected', async () => {
    const db = fakeDb()
    await processStoreOrder(conn(), order({ stage: 'completed', createdAt: '2026-10-01T00:00:00Z' }), NOON, db)
    expect(sent).toHaveLength(0)
    expect(automations).toHaveLength(0)
    expect(db.tables.contacts).toHaveLength(1)
  })

  it('stays quiet when an unpaid order times out, but tells a real customer about a cancellation', async () => {
    const db = fakeDb()
    await processStoreOrder(conn(), order({ stage: 'unpaid', storeStatus: 'pending' }), NOON, db)
    await processStoreOrder(conn(), order({ stage: 'cancelled' }), NOON, db)
    expect(sent).toHaveLength(0)
    const db2 = fakeDb()
    await processStoreOrder(conn(), order(), NOON, db2)
    await processStoreOrder(conn(), order({ stage: 'cancelled' }), NOON, db2)
    expect(sent.map((s) => s.templateName)).toEqual(['order_placed', 'order_cancelled'])
  })

  it('sends nothing for a stage with no template, and saves orders with no phone', async () => {
    const db = fakeDb()
    expect(await processStoreOrder(conn({ stage_messages: {} }), order(), NOON, db)).toMatchObject({ sent: 'none' })
    expect(await processStoreOrder(conn(), order({ externalId: '17', customer: { name: 'X', phone: null, email: 'x@y.z' } }), NOON, db)).toMatchObject({ sent: 'none' })
    expect(db.tables.store_orders).toHaveLength(2)
  })

  it('respects the shop limit and the per-phone limit', async () => {
    const db = fakeDb()
    for (let i = 0; i < 4; i++) {
      await processStoreOrder(conn({ daily_limit: 2 }), order({ externalId: `a${i}`, customer: { name: 'A', phone: `91900000000${i}`, email: null } }), NOON, db)
    }
    expect(sent).toHaveLength(2)
    sent.length = 0
    const db2 = fakeDb()
    for (let i = 0; i < 9; i++) await processStoreOrder(conn(), order({ externalId: `b${i}` }), NOON, db2)
    expect(sent).toHaveLength(6)
    expect(db2.tables.store_messages.filter((m) => m.status === 'limited')).toHaveLength(3)
  })

  it('records why WhatsApp refused, and keeps the order', async () => {
    failSend = true
    const db = fakeDb()
    expect(await processStoreOrder(conn(), order(), NOON, db)).toMatchObject({ sent: 'failed' })
    expect(db.tables.store_messages[0]).toMatchObject({ status: 'failed', error: 'WhatsApp: template not approved' })
    expect(db.tables.store_orders).toHaveLength(1)
  })
})

describe('checkout reminders', () => {
  const setup = async (c = conn(), cartOver: Partial<StoreCart> = {}) => {
    const db = fakeDb({ store_connections: [c as unknown as Row] })
    await saveStoreCart(c, cart(cartOver), NOON, db)
    return db
  }

  it('waits, then reminds once', async () => {
    const db = await setup()
    expect(await processDueCartReminders(30, at(NOON + HOUR / 2), db)).toBe(0)
    expect(await processDueCartReminders(30, at(NOON + HOUR), db)).toBe(1)
    expect(sent[0]).toMatchObject({ templateName: 'cart_reminder', params: ['Priya', '1 x Red Saree', 'https://shop.example/checkout'] })
    expect(db.tables.store_carts[0].status).toBe('reminded')
    // More typing in the same checkout must not start it again.
    await saveStoreCart(conn(), cart({ total: 1 }), at(NOON + HOUR * 1.1), db)
    expect(await processDueCartReminders(30, at(NOON + HOUR * 5), db)).toBe(0)
    expect(sent).toHaveLength(1)
  })

  it('two cron runs at once send once', async () => {
    const db = await setup()
    at(NOON + HOUR)
    await Promise.all([processDueCartReminders(30, clock, db), processDueCartReminders(30, clock, db)])
    expect(sent).toHaveLength(1)
  })

  it('is cancelled when the same person buys, by cart or by phone', async () => {
    const db = await setup()
    await processStoreOrder(conn(), order({ customer: { name: 'Priya', phone: '919876543210', email: null } }), NOON, db)
    expect(db.tables.store_carts[0].status).toBe('recovered')
    expect(await processDueCartReminders(30, at(NOON + 2 * HOUR), db)).toBe(0)
  })

  it('does not remind a buyer whose checkout event arrived after the order', async () => {
    const db = fakeDb({ store_connections: [conn() as unknown as Row] })
    await processStoreOrder(conn(), order({ customer: { name: 'Priya', phone: '919876543210', email: null } }), NOON, db)
    await saveStoreCart(conn(), cart(), at(NOON + 5000), db)
    await processDueCartReminders(30, at(NOON + 2 * HOUR), db)
    expect(sent.map((s) => s.templateName)).toEqual(['order_placed'])
    expect(db.tables.store_carts[0].status).toBe('recovered')
  })

  it('an unpaid WooCommerce order gets the reminder with its pay link', async () => {
    const db = fakeDb({ store_connections: [conn() as unknown as Row] })
    await processStoreOrder(conn(), order({ stage: 'unpaid', orderUrl: 'https://shop.example/pay/16' }), NOON, db)
    expect(db.tables.contacts).toHaveLength(0)
    await processDueCartReminders(30, at(NOON + HOUR), db)
    expect(sent[0].params[2]).toBe('https://shop.example/pay/16')
    expect(db.tables.contacts).toHaveLength(1)
  })

  it('never at night, never without a phone, never when switched off', async () => {
    const night = Date.parse('2026-12-24T17:00:00Z') // 22:30 IST
    const db = fakeDb({ store_connections: [conn() as unknown as Row] })
    await saveStoreCart(conn(), cart(), at(night), db)
    expect(db.tables.store_carts[0].remind_at).toBe('2026-12-25T04:30:00.000Z') // 10:00 IST
    expect(await saveStoreCart(conn(), cart({ externalId: 'c2', customer: { name: 'A', phone: null, email: 'a@b.c' } }), NOON, db)).toBe('ignored')
    const off = await setup(conn({ cart_enabled: false }))
    expect(await processDueCartReminders(30, at(NOON + 9 * HOUR), off)).toBe(0)
    expect(sent).toHaveLength(0)
  })

  it('one reminder a day per person, even with several carts', async () => {
    const db = await setup()
    await saveStoreCart(conn(), cart({ externalId: 'c2' }), NOON, db)
    await processDueCartReminders(30, at(NOON + HOUR), db)
    expect(sent).toHaveLength(1)
  })

  it('an emptied or completed checkout is closed', async () => {
    const db = await setup()
    await saveStoreCart(conn(), cart({ items: [] }), NOON, db)
    expect(db.tables.store_carts[0].status).toBe('skipped')
  })
})

describe('real WooCommerce 11.4.1 payloads', () => {
  it('cart, then the order made from it, closes the cart', async () => {
    const db = fakeDb({ store_connections: [conn() as unknown as Row] })
    const c = parseWooCart(woo.cart)!
    const o = parseWooOrder(woo.processing_cart)!
    const now = Date.parse(o.updatedAt!) + 1000
    await saveStoreCart(conn(), { ...c, externalId: o.cartId!, customer: { ...c.customer, phone: '910000000000' } }, at(now), db)
    await processStoreOrder(conn(), o, now, db)
    expect(db.tables.store_carts[0].status).toBe('recovered')
    expect(sent.map((s) => s.templateName)).toEqual(['order_placed'])
  })
})
