import { describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { canAddNumber, numberLimit, numberName, pickAccountNumber, sortNumbers } from './numbers'

type Row = Record<string, unknown>

/** Minimal Supabase fake: select/eq filters, awaited lists, maybeSingle. */
function fakeDb(tables: Record<string, Row[]>) {
  return {
    from(table: string) {
      const filters: [string, unknown][] = []
      const rows = () => (tables[table] ?? []).filter((r) => filters.every(([k, v]) => r[k] === v))
      const b = {
        select: () => b,
        eq: (k: string, v: unknown) => (filters.push([k, v]), b),
        maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
        then: (resolve: (v: { data: Row[]; error: null }) => unknown) => resolve({ data: rows(), error: null }),
      }
      return b
    },
  } as unknown as SupabaseClient
}

const sales = { id: 'n-sales', account_id: 'a1', label: 'Sales', is_default: true, created_at: '2026-01-02' }
const branch = { id: 'n-branch', account_id: 'a1', label: 'Branch', is_default: false, created_at: '2026-01-01' }
const other = { id: 'n-other', account_id: 'a2', label: 'Other account', is_default: true, created_at: '2026-01-01' }

describe('pickAccountNumber', () => {
  const db = fakeDb({
    whatsapp_config: [branch, sales, other],
    conversations: [
      { id: 'c-branch', account_id: 'a1', whatsapp_config_id: 'n-branch' },
      { id: 'c-none', account_id: 'a1', whatsapp_config_id: null },
      { id: 'c-stolen', account_id: 'a1', whatsapp_config_id: 'n-other' },
    ],
  })

  it('uses the default number when nothing else decides', async () => {
    expect((await pickAccountNumber(db, 'a1'))?.id).toBe('n-sales')
  })

  it('replies from the number the customer wrote to', async () => {
    expect((await pickAccountNumber(db, 'a1', { conversationId: 'c-branch' }))?.id).toBe('n-branch')
    expect((await pickAccountNumber(db, 'a1', { conversationId: 'c-none' }))?.id).toBe('n-sales')
  })

  it('an explicit number wins over the conversation', async () => {
    expect((await pickAccountNumber(db, 'a1', { configId: 'n-sales', conversationId: 'c-branch' }))?.id).toBe('n-sales')
  })

  it("never picks another account's number, whatever id it is given", async () => {
    expect((await pickAccountNumber(db, 'a1', { configId: 'n-other' }))?.id).toBe('n-sales')
    expect((await pickAccountNumber(db, 'a1', { conversationId: 'c-stolen' }))?.id).toBe('n-sales')
  })

  it('returns null when the account has no number', async () => {
    expect(await pickAccountNumber(db, 'nobody')).toBeNull()
  })

  it('falls back to the oldest number when none is marked default', async () => {
    const legacy = fakeDb({
      whatsapp_config: [
        { id: 'new', account_id: 'a1', created_at: '2026-03-01' },
        { id: 'old', account_id: 'a1', created_at: '2025-01-01' },
      ],
    })
    expect((await pickAccountNumber(legacy, 'a1'))?.id).toBe('old')
  })
})

describe('helpers', () => {
  it('sorts default first, then oldest', () => {
    expect(sortNumbers([branch, sales]).map((r) => r.id)).toEqual(['n-sales', 'n-branch'])
  })
  it('names a number by label, else its phone number', () => {
    expect(numberName({ label: ' Sales ', display_phone_number: '+91 98300 00000' })).toBe('Sales')
    expect(numberName({ label: null, display_phone_number: '+91 98300 00000' })).toBe('+91 98300 00000')
    expect(numberName({ phone_number_id: '123' })).toBe('123')
  })
  it('checks the plan limit (null = unlimited)', () => {
    expect(canAddNumber(0, 1)).toBe(true)
    expect(canAddNumber(1, 1)).toBe(false)
    expect(canAddNumber(2, 3)).toBe(true)
    expect(canAddNumber(3, 3)).toBe(false)
    expect(canAddNumber(10, null)).toBe(true)
  })
  it('reads the limit from the account (null = unlimited, missing = 1)', async () => {
    const db = fakeDb({ accounts: [{ id: 'ultra', limit_numbers: 3 }, { id: 'custom', limit_numbers: null }] })
    expect(await numberLimit(db, 'ultra')).toBe(3)
    expect(await numberLimit(db, 'custom')).toBeNull()
    expect(await numberLimit(db, 'missing')).toBe(1)
  })
})
