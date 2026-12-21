import { describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { loadKnownLead, mergeNotes, saveCapturedLead } from './save-lead'

type Row = Record<string, unknown>
let seq = 0

function fakeDb(seed: Record<string, Row[]>) {
  const tables: Record<string, Row[]> = {
    contacts: [], custom_fields: [], contact_custom_values: [], deals: [], pipelines: [], pipeline_stages: [], accounts: [],
    ...seed,
  }
  const db = {
    from(table: string) {
      const eqs: [string, unknown][] = []
      const ilikes: [string, string][] = []
      let pending: { kind: 'select' | 'insert' | 'update' | 'upsert'; row?: Row } = { kind: 'select' }
      const rows = () =>
        tables[table].filter(
          (r) =>
            eqs.every(([k, v]) => r[k] === v) &&
            ilikes.every(([k, v]) => String(r[k] ?? '').toLowerCase() === v.toLowerCase()),
        )
      const withJoin = (r: Row) =>
        table === 'contact_custom_values'
          ? { ...r, custom_fields: tables.custom_fields.find((f) => f.id === r.custom_field_id) ?? null }
          : r
      const api: Record<string, unknown> = {
        select: () => api,
        eq: (k: string, v: unknown) => (eqs.push([k, v]), api),
        ilike: (k: string, v: string) => (ilikes.push([k, v]), api),
        limit: () => api,
        insert: (row: Row) => ((pending = { kind: 'insert', row }), api),
        update: (row: Row) => ((pending = { kind: 'update', row }), api),
        upsert: (row: Row) => ((pending = { kind: 'upsert', row }), api),
        maybeSingle: async () => {
          if (pending.kind === 'insert') {
            const row = { id: `${table}-${++seq}`, ...pending.row }
            tables[table].push(row)
            return { data: row, error: null }
          }
          const r = rows()[0]
          return { data: r ? withJoin(r) : null, error: null }
        },
        then: (resolve: (v: unknown) => unknown) => {
          if (pending.kind === 'update') for (const r of rows()) Object.assign(r, pending.row)
          if (pending.kind === 'upsert') {
            const row = pending.row!
            const hit = tables[table].find(
              (r) => r.contact_id === row.contact_id && r.custom_field_id === row.custom_field_id,
            )
            if (hit) Object.assign(hit, row)
            else tables[table].push({ ...row })
          }
          return resolve({ data: rows().map(withJoin), error: null })
        },
      }
      return api
    },
  }
  return { db: db as unknown as SupabaseClient, tables }
}

const settings = { enabled: true, fields: ['Name', 'Budget', 'Requirement'], pipelineId: 'p1', stageId: 's-new' }
const base = () => ({
  contacts: [{ id: 'c1', account_id: 'a1', name: '+91 98300 12345', phone: '919830012345', email: null }],
  pipelines: [{ id: 'p1', account_id: 'a1' }],
  pipeline_stages: [{ id: 's-new', pipeline_id: 'p1' }],
  accounts: [{ id: 'a1', default_currency: 'INR' }],
})
const args = (lead: Record<string, string>) => ({
  accountId: 'a1',
  contactId: 'c1',
  conversationId: 'conv1',
  userId: 'owner',
  lead,
  settings,
})

describe('saveCapturedLead', () => {
  it('fills a placeholder name, saves custom fields and opens a deal with the budget as value', async () => {
    const { db, tables } = fakeDb(base())
    const out = await saveCapturedLead(db, args({ Name: 'Priya Sen', Budget: '48 lakh', Requirement: '2BHK' }))
    expect(tables.contacts[0].name).toBe('Priya Sen')
    expect(tables.custom_fields.map((f) => f.field_name).sort()).toEqual(['Budget', 'Requirement'])
    expect(tables.contact_custom_values.map((v) => v.value).sort()).toEqual(['2BHK', '48 lakh'])
    expect(out.dealId).toBeTruthy()
    expect(tables.deals[0]).toMatchObject({
      pipeline_id: 'p1',
      stage_id: 's-new',
      contact_id: 'c1',
      conversation_id: 'conv1',
      title: 'Priya Sen – 2BHK',
      value: 4_800_000,
      currency: 'INR',
      status: 'open',
    })
    expect(tables.deals[0].notes).toContain('• Budget: 48 lakh')
  })

  it('never overwrites a real name', async () => {
    const seed = base()
    seed.contacts[0].name = 'Priya (Salt Lake)'
    const { db, tables } = fakeDb(seed)
    await saveCapturedLead(db, args({ Name: 'P' }))
    expect(tables.contacts[0].name).toBe('Priya (Salt Lake)')
  })

  it('keeps one open deal per contact and updates it', async () => {
    const { db, tables } = fakeDb(base())
    await saveCapturedLead(db, args({ Requirement: '2BHK' }))
    expect(tables.deals[0]).toMatchObject({ value: 0 })
    await saveCapturedLead(db, args({ Budget: '₹50 lakh' }))
    await saveCapturedLead(db, args({ Budget: '55 lakh' }))
    expect(tables.deals).toHaveLength(1)
    // Value set once from the first budget; notes always show the latest.
    expect(tables.deals[0].value).toBe(5_000_000)
    expect(tables.deals[0].notes).toContain('• Budget: 55 lakh')
    expect(tables.deals[0].notes).toContain('• Requirement: 2BHK')
    expect(tables.contact_custom_values.find((v) => v.value === '55 lakh')).toBeTruthy()
  })

  it('makes no deal without a board, or with a stage from another board', async () => {
    const a = fakeDb(base())
    await saveCapturedLead(a.db, { ...args({ Name: 'A' }), settings: { ...settings, pipelineId: null, stageId: null } })
    expect(a.tables.deals).toHaveLength(0)
    const seed = base()
    seed.pipeline_stages = [{ id: 's-new', pipeline_id: 'other' }]
    const b = fakeDb(seed)
    await saveCapturedLead(b.db, args({ Name: 'A' }))
    expect(b.tables.deals).toHaveLength(0)
  })

  it("ignores another account's contact", async () => {
    const { db, tables } = fakeDb(base())
    await saveCapturedLead(db, { ...args({ Name: 'X' }), accountId: 'a2' })
    expect(tables.contacts[0].name).toBe('+91 98300 12345')
    expect(tables.deals).toHaveLength(0)
  })
})

describe('loadKnownLead', () => {
  it('reads a real name and saved custom values; a phone-number name counts as unknown', async () => {
    const seed = { ...base(), custom_fields: [{ id: 'cf1', account_id: 'a1', field_name: 'Budget' }], contact_custom_values: [{ contact_id: 'c1', custom_field_id: 'cf1', value: '40 lakh' }] }
    const { db } = fakeDb(seed)
    expect(await loadKnownLead(db, 'a1', 'c1', settings.fields)).toEqual({ Budget: '40 lakh' })
  })
})

describe('mergeNotes', () => {
  it('keeps notes typed by people and one AI block with the latest values', () => {
    const first = mergeNotes('Called on Monday', ['Budget: 40 lakh'])
    const second = mergeNotes(first, ['Budget: 45 lakh', 'Area: Salt Lake'])
    expect(second).toBe('Called on Monday\n\nCollected by AI:\n• Budget: 45 lakh\n• Area: Salt Lake')
  })
})
