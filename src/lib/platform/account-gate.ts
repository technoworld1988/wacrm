// ============================================================
// Background gate — "may WCRM still act on its own for this client?"
//
// The dashboard already locks when a plan or free trial ends
// (`accountAccess` in ./plans). Webhooks and crons run on the service
// role with no signed-in user, so they ask here before they send or
// reply. Incoming messages and leads are still saved either way.
//
// If the lookup itself fails we allow the send: a database hiccup must
// not silence a client who has paid.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import { accountAccess } from './plans'

/** Queued sends older than this are dropped, so a renewal never releases old messages. */
export const MAX_QUEUE_LATE_MS = 3 * 24 * 60 * 60 * 1000

export const PLAN_ENDED_MESSAGE = 'Not sent: the plan or free trial has ended'

export class PlanEndedError extends Error {
  constructor() {
    super(PLAN_ENDED_MESSAGE)
    this.name = 'PlanEndedError'
  }
}

/** False once the client is paused, not activated yet, or past the end date. */
export async function accountIsRunning(db: SupabaseClient, accountId: string, now: Date = new Date()): Promise<boolean> {
  try {
    const { data, error } = await db.from('accounts').select('status, plan_ends_at').eq('id', accountId).maybeSingle()
    if (error || !data) {
      if (error) console.error('[account-gate] lookup failed:', error.message)
      return true
    }
    return accountAccess(data as { status: string | null; plan_ends_at: string | null }, now) === 'ok'
  } catch (err) {
    console.error('[account-gate] lookup failed:', err)
    return true
  }
}

/** Last check before an automatic message leaves. */
export async function assertAccountRunning(db: SupabaseClient, accountId: string): Promise<void> {
  if (!(await accountIsRunning(db, accountId))) throw new PlanEndedError()
}

/** Every client whose plan has ended or is paused — crons leave these out. */
export async function stoppedAccountIds(db: SupabaseClient, now: Date = new Date()): Promise<string[]> {
  try {
    const { data, error } = await db
      .from('accounts')
      .select('id')
      .or(`status.in.(paused,pending),plan_ends_at.lte.${now.toISOString()}`)
    if (error) console.error('[account-gate] list failed:', error.message)
    return (data ?? []).map((a) => a.id as string)
  } catch (err) {
    console.error('[account-gate] list failed:', err)
    return []
  }
}

/**
 * Leave stopped clients out of a cron query. Filtering in the query (not
 * after it) matters: these jobs take the oldest N rows, and a stopped
 * client's backlog would otherwise fill every batch and block the rest.
 */
export function withoutAccounts<Q>(query: Q, ids: string[]): Q {
  if (ids.length === 0) return query
  return (query as { not(column: string, operator: string, value: string): Q }).not('account_id', 'in', `(${ids.join(',')})`)
}
