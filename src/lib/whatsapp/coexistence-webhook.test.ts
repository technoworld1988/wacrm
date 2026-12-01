import { describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  describeMessage,
  handleCoexistenceChange,
  isCoexistenceField,
  mapHistoryStatus,
} from './coexistence-webhook'
import {
  buildEmbeddedSignupExtras,
  isCoexistenceEnabled,
  startCoexistenceSync,
} from './embedded-signup'

// ------------------------------------------------------------------
// Minimal in-memory stand-in for the Supabase query builder.
// Supports the calls the coexistence handlers make.
// ------------------------------------------------------------------
type Row = Record<string, unknown>
type Tables = Record<string, Row[]>

function digits(s: unknown) {
  return typeof s === 'string' ? s.replace(/\D/g, '') : ''
}

function fakeDb(tables: Tables, uniques: Record<string, string[]> = {}) {
  let seq = 0
  const db = {
    from(table: string) {
      tables[table] ??= []
      const rows = tables[table]
      const filters: Array<(r: Row) => boolean> = []
      let op: 'select' | 'insert' | 'upsert' | 'update' = 'select'
      let payload: Row[] = []
      let patch: Row = {}
      let ignoreDup = false
      let limitN: number | null = null
      const withNorm = (r: Row) =>
        table === 'contacts' ? { ...r, phone_normalized: digits(r.phone) } : r

      const run = () => {
        if (op === 'select') {
          let out = rows.map(withNorm).filter((r) => filters.every((f) => f(r)))
          if (limitN != null) out = out.slice(0, limitN)
          return { data: out, error: null }
        }
        if (op === 'update') {
          const hit = rows.filter((r) => filters.every((f) => f(withNorm(r))))
          hit.forEach((r) => Object.assign(r, patch))
          return { data: hit, error: null }
        }
        const keys = uniques[table] ?? []
        const inserted: Row[] = []
        for (const p of payload) {
          const dup = keys.length && rows.some((r) => keys.every((k) => r[k] === p[k]))
          if (dup) {
            if (op === 'upsert' && ignoreDup) continue
            return { data: null, error: { code: '23505', message: 'duplicate' } }
          }
          const row = { id: `${table}-${++seq}`, created_at: new Date().toISOString(), ...p }
          rows.push(row)
          inserted.push(row)
        }
        return { data: inserted, error: null }
      }

      const q = {
        select: () => q,
        eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), q),
        neq: (k: string, v: unknown) => (filters.push((r) => r[k] !== v), q),
        in: (k: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[k])), q),
        or: () => q,
        order: () => q,
        limit: (n: number) => ((limitN = n), q),
        insert: (p: Row | Row[]) => ((op = 'insert'), (payload = Array.isArray(p) ? p : [p]), q),
        upsert: (p: Row | Row[], o?: { ignoreDuplicates?: boolean }) => (
          (op = 'upsert'), (payload = Array.isArray(p) ? p : [p]), (ignoreDup = !!o?.ignoreDuplicates), q
        ),
        update: (p: Row) => ((op = 'update'), (patch = p), q),
        maybeSingle: async () => {
          const r = run()
          return { data: r.data?.[0] ?? null, error: r.error }
        },
        single: async () => {
          const r = run()
          return { data: r.data?.[0] ?? null, error: r.error ?? (r.data?.length ? null : { message: 'none' }) }
        },
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
          Promise.resolve(run()).then(res, rej),
      }
      return q
    },
  }
  return db as unknown as SupabaseClient
}

function setup() {
  const tables: Tables = {
    whatsapp_config: [
      { id: 'cfg1', account_id: 'acc1', user_id: 'u1', phone_number_id: 'PN1', waba_id: 'W1', status: 'connected' },
    ],
    contacts: [],
    conversations: [],
    messages: [],
  }
  const db = fakeDb(tables, {
    messages: ['conversation_id', 'message_id'],
    conversations: ['account_id', 'contact_id'],
  })
  return { tables, db }
}

const meta = { phone_number_id: 'PN1', display_phone_number: '15550783881' }

describe('field routing', () => {
  it('recognises the four coexistence fields only', () => {
    for (const f of ['smb_message_echoes', 'history', 'smb_app_state_sync', 'account_update']) {
      expect(isCoexistenceField(f)).toBe(true)
    }
    expect(isCoexistenceField('messages')).toBe(false)
    expect(isCoexistenceField('message_template_status_update')).toBe(false)
  })
})

describe('describeMessage / mapHistoryStatus', () => {
  it('keeps text, captions and labels media', () => {
    expect(describeMessage({ type: 'text', text: { body: ' Hi ' } })).toEqual({ contentType: 'text', contentText: 'Hi' })
    expect(describeMessage({ type: 'image', image: { caption: 'Pic' } })).toEqual({ contentType: 'image', contentText: 'Pic' })
    expect(describeMessage({ type: 'media_placeholder' })).toEqual({ contentType: 'text', contentText: '[media]' })
    expect(describeMessage({ type: 'sticker', sticker: {} })).toEqual({ contentType: 'image', contentText: '[sticker]' })
  })
  it('maps statuses to allowed values', () => {
    expect(mapHistoryStatus('played', true)).toBe('read')
    expect(mapHistoryStatus('error', true)).toBe('failed')
    expect(mapHistoryStatus('pending', true)).toBe('sent')
    expect(mapHistoryStatus('read', false)).toBe('delivered')
  })
})

describe('smb_message_echoes', () => {
  it('saves a phone-app message as an outgoing message once', async () => {
    const { db, tables } = setup()
    const change = {
      field: 'smb_message_echoes',
      value: {
        metadata: meta,
        message_echoes: [
          { from: '15550783881', to: '919876543210', id: 'wamid.E1', timestamp: '1700255121', type: 'text', text: { body: 'Sent from phone' } },
        ],
      },
    }
    const r1 = await handleCoexistenceChange(db, change, 'W1')
    expect(r1).toMatchObject({ saved: 1, skipped: 0 })
    const r2 = await handleCoexistenceChange(db, change, 'W1')
    expect(r2).toMatchObject({ saved: 0 })
    expect(tables.messages).toHaveLength(1)
    expect(tables.messages[0]).toMatchObject({ sender_type: 'agent', content_text: 'Sent from phone', status: 'sent' })
    expect(tables.contacts[0]).toMatchObject({ account_id: 'acc1', phone: '919876543210' })
    expect(tables.conversations[0]).toMatchObject({ last_message_text: 'Sent from phone' })
  })

  it('skips when the number belongs to no account', async () => {
    const { db, tables } = setup()
    const r = await handleCoexistenceChange(
      db,
      { field: 'smb_message_echoes', value: { metadata: { phone_number_id: 'OTHER' }, message_echoes: [{ id: 'x' }] } },
      undefined,
    )
    expect(r).toMatchObject({ saved: 0, skipped: 1 })
    expect(tables.messages).toHaveLength(0)
  })
})

describe('history', () => {
  const history = {
    field: 'history',
    value: {
      metadata: meta,
      history: [
        {
          metadata: { phase: 0, chunk_order: 1, progress: 55 },
          threads: [
            {
              id: '16505551234',
              messages: [
                { from: '15550783881', id: 'wamid.H1', timestamp: '1739230955', type: 'text', text: { body: 'Info' }, history_context: { status: 'read' } },
                { from: '15550783881', id: 'wamid.H2', timestamp: '1739230970', type: 'media_placeholder', history_context: { status: 'played' } },
                { from: '16505551234', id: 'wamid.H3', timestamp: '1739230980', type: 'text', text: { body: 'Thanks!' }, history_context: { status: 'read' } },
              ],
            },
          ],
        },
      ],
    },
  }

  it('imports a thread with the right sides, statuses and last message', async () => {
    const { db, tables } = setup()
    const r = await handleCoexistenceChange(db, history, 'W1')
    expect(r).toMatchObject({ saved: 3 })
    const byId = Object.fromEntries(tables.messages.map((m) => [m.message_id, m]))
    expect(byId['wamid.H1']).toMatchObject({ sender_type: 'agent', status: 'read' })
    expect(byId['wamid.H2']).toMatchObject({ sender_type: 'agent', content_text: '[media]' })
    expect(byId['wamid.H3']).toMatchObject({ sender_type: 'customer', status: 'delivered' })
    expect(tables.conversations[0]).toMatchObject({ last_message_text: 'Thanks!' })
    // Replayed chunk adds nothing.
    await handleCoexistenceChange(db, history, 'W1')
    expect(tables.messages).toHaveLength(3)
  })

  it('fills in a media placeholder from the follow-up webhook', async () => {
    const { db, tables } = setup()
    await handleCoexistenceChange(db, history, 'W1')
    await handleCoexistenceChange(
      db,
      {
        field: 'history',
        value: { metadata: meta, messages: [{ from: '16505551234', id: 'wamid.H2', type: 'image', image: { caption: 'Black Prince' } }] },
      },
      'W1',
    )
    const m = tables.messages.find((x) => x.message_id === 'wamid.H2')
    expect(m).toMatchObject({ content_type: 'image', content_text: 'Black Prince' })
  })

  it('notes when the business declined history sharing', async () => {
    const { db, tables } = setup()
    const r = await handleCoexistenceChange(
      db,
      { field: 'history', value: { metadata: meta, history: [{ errors: [{ code: 2593109 }] }] } },
      'W1',
    )
    expect(r?.note).toMatch(/declined/)
    expect(tables.messages).toHaveLength(0)
  })
})

describe('smb_app_state_sync', () => {
  it('adds phone contacts and never deletes on remove', async () => {
    const { db, tables } = setup()
    tables.contacts.push({ id: 'c0', account_id: 'acc1', phone: '919000000001', name: '919000000001' })
    const r = await handleCoexistenceChange(
      db,
      {
        field: 'smb_app_state_sync',
        value: {
          metadata: meta,
          state_sync: [
            { type: 'contact', action: 'add', contact: { full_name: 'Rahul Das', phone_number: '919000000001' } },
            { type: 'contact', action: 'add', contact: { full_name: 'Priya Sen', phone_number: '919000000002' } },
            { type: 'contact', action: 'remove', contact: { phone_number: '919000000001' } },
          ],
        },
      },
      'W1',
    )
    expect(r).toMatchObject({ saved: 2, skipped: 1 })
    expect(tables.contacts).toHaveLength(2)
    expect(tables.contacts.find((c) => c.id === 'c0')).toMatchObject({ name: 'Rahul Das' })
  })
})

describe('account_update', () => {
  it('marks the connection disconnected on PARTNER_REMOVED', async () => {
    const { db, tables } = setup()
    await handleCoexistenceChange(
      db,
      {
        field: 'account_update',
        value: { event: 'PARTNER_REMOVED', waba_info: { waba_id: 'W1' }, disconnection_info: { reason: 'PRIMARY_INACTIVITY' } },
      },
      'PARTNER',
    )
    expect(tables.whatsapp_config[0]).toMatchObject({ status: 'disconnected' })
    expect(String(tables.whatsapp_config[0].last_registration_error)).toMatch(/PRIMARY_INACTIVITY/)
  })

  it('ignores other account events', async () => {
    const { db, tables } = setup()
    const r = await handleCoexistenceChange(db, { field: 'account_update', value: { event: 'VERIFIED_ACCOUNT' } }, 'W1')
    expect(r?.note).toMatch(/ignored/)
    expect(tables.whatsapp_config[0]).toMatchObject({ status: 'connected' })
  })
})

describe('coexistence switch + sync start', () => {
  it('is off unless META_COEXISTENCE_ENABLED=true', () => {
    expect(isCoexistenceEnabled({})).toBe(false)
    expect(isCoexistenceEnabled({ META_COEXISTENCE_ENABLED: 'TRUE' })).toBe(true)
    expect(buildEmbeddedSignupExtras(true)).toEqual({ version: 'v5' })
    expect(buildEmbeddedSignupExtras(false)).toHaveProperty('features')
  })

  it('requests contacts then history, and reports failures without throwing', async () => {
    const calls: string[] = []
    const r = await startCoexistenceSync('PN1', 'TOK', async (_p, _t, kind) => {
      calls.push(kind)
      if (kind === 'history') throw new Error('window closed')
      return 'req-1'
    })
    expect(calls).toEqual(['smb_app_state_sync', 'history'])
    expect(r.contacts).toEqual({ ok: true, requestId: 'req-1', error: null })
    expect(r.history).toMatchObject({ ok: false, error: 'window closed' })
  })
})
