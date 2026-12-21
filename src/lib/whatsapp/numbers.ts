// ============================================================
// Several WhatsApp numbers per account (migration 073).
//
// Which number does a message go out from?
//   1. an explicit number (broadcast "Send from", API caller), else
//   2. the number this conversation's customer last wrote to
//      (conversations.whatsapp_config_id) — Meta's 24-hour window is
//      per number, so replying from another number would break it, else
//   3. the account's default number, else
//   4. the oldest number (accounts set up before 073 is applied).
//
// Every lookup is scoped by account_id: a config id from a request
// body or a conversation row can never pick another account's number.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'

/** Columns callers need. `select('*')` keeps old callers working. */
export interface WhatsAppConfigRow {
  id: string
  account_id: string
  user_id: string
  phone_number_id: string
  waba_id: string | null
  access_token: string
  status: string
  label?: string | null
  is_default?: boolean | null
  display_phone_number?: string | null
  created_at?: string | null
  [key: string]: unknown
}

export interface PickNumberOptions {
  /** A specific number (whatsapp_config.id), e.g. a broadcast's "Send from". */
  configId?: string | null
  /** Reply in this conversation: use the number the customer wrote to. */
  conversationId?: string | null
  /** Columns to read. Default '*'. */
  columns?: string
}

/** Default first, then oldest — the order every "pick one" falls back to. */
export function sortNumbers<T extends { is_default?: boolean | null; created_at?: string | null }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    if (Boolean(a.is_default) !== Boolean(b.is_default)) return a.is_default ? -1 : 1
    return String(a.created_at ?? '').localeCompare(String(b.created_at ?? ''))
  })
}

/** All of an account's numbers, default first. */
export async function listAccountNumbers(
  db: SupabaseClient,
  accountId: string,
  columns = '*',
): Promise<WhatsAppConfigRow[]> {
  const { data, error } = await db.from('whatsapp_config').select(columns).eq('account_id', accountId)
  if (error) throw error
  return sortNumbers((data ?? []) as unknown as WhatsAppConfigRow[])
}

/**
 * The number to send from, or null when the account has none connected.
 * Never throws on "not found"; throws only on a database error.
 */
export async function pickAccountNumber(
  db: SupabaseClient,
  accountId: string,
  opts: PickNumberOptions = {},
): Promise<WhatsAppConfigRow | null> {
  const rows = await listAccountNumbers(db, accountId, opts.columns ?? '*')
  if (rows.length === 0) return null

  let wanted = opts.configId ?? null
  if (!wanted && opts.conversationId) {
    const { data: conv } = await db
      .from('conversations')
      .select('whatsapp_config_id')
      .eq('id', opts.conversationId)
      .eq('account_id', accountId)
      .maybeSingle()
    wanted = (conv?.whatsapp_config_id as string | null | undefined) ?? null
  }
  if (wanted) {
    const hit = rows.find((r) => r.id === wanted)
    if (hit) return hit
  }
  return rows[0]
}

/** What a number is called in the UI: its label, else the phone number. */
export function numberName(row: { label?: string | null; display_phone_number?: string | null; phone_number_id?: string }): string {
  return row.label?.trim() || row.display_phone_number || row.phone_number_id || ''
}

/**
 * How many numbers this account may connect (accounts.limit_numbers,
 * copied from the plan and editable per client). null = unlimited,
 * like limit_users.
 */
export async function numberLimit(db: SupabaseClient, accountId: string): Promise<number | null> {
  const { data: account } = await db.from('accounts').select('limit_numbers').eq('id', accountId).maybeSingle()
  const n = account?.limit_numbers as number | null | undefined
  if (n === undefined) return 1
  return n
}

/** True when the account can add one more number. */
export function canAddNumber(current: number, limit: number | null): boolean {
  return limit === null || current < limit
}
