// Test stand-in for '@/lib/whatsapp/numbers' (multi-number, migration 073).
//
// Most route/engine tests predate several numbers per account: their fake
// Supabase only answers the old one-row query
//   from('whatsapp_config').select(...).eq('account_id', id).single()
// This keeps those tests about what they test (sending, templates, media)
// by answering "which number?" with exactly that query. The real picking
// logic is covered by src/lib/whatsapp/numbers.test.ts.
//
//   vi.mock('@/lib/whatsapp/numbers', () => import('@/test-support/legacy-numbers-mock'))

import type { SupabaseClient } from '@supabase/supabase-js'
import type { PickNumberOptions, WhatsAppConfigRow } from '@/lib/whatsapp/numbers'

export type { PickNumberOptions, WhatsAppConfigRow } from '@/lib/whatsapp/numbers'

// Copies of the pure helpers: importing them from the real module here
// would import the very module this file replaces and hang the test.
export function sortNumbers<T extends { is_default?: boolean | null; created_at?: string | null }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    if (Boolean(a.is_default) !== Boolean(b.is_default)) return a.is_default ? -1 : 1
    return String(a.created_at ?? '').localeCompare(String(b.created_at ?? ''))
  })
}
export function numberName(row: { label?: string | null; display_phone_number?: string | null; phone_number_id?: string }): string {
  return row.label?.trim() || row.display_phone_number || row.phone_number_id || ''
}
export function canAddNumber(current: number, limit: number | null): boolean {
  return limit === null || current < limit
}

type Q = {
  single?: () => Promise<{ data: unknown; error: unknown }>
  maybeSingle?: () => Promise<{ data: unknown; error: unknown }>
}

export async function pickAccountNumber(
  db: SupabaseClient,
  accountId: string,
  opts: PickNumberOptions = {},
): Promise<WhatsAppConfigRow | null> {
  const q = db
    .from('whatsapp_config')
    .select(opts.columns ?? '*')
    .eq('account_id', accountId) as unknown as Q
  // Stubs answer the config on whichever terminal the old code used.
  for (const terminal of [q.single, q.maybeSingle]) {
    if (!terminal) continue
    const r = await terminal()
    if (!r.error && r.data) return r.data as WhatsAppConfigRow
  }
  return null
}

export async function listAccountNumbers(
  db: SupabaseClient,
  accountId: string,
  columns = '*',
): Promise<WhatsAppConfigRow[]> {
  const one = await pickAccountNumber(db, accountId, { columns })
  return one ? [one] : []
}

export async function numberLimit(): Promise<number | null> {
  return 1
}
