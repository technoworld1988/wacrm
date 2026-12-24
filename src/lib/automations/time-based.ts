// ============================================================
// Time-Based automations — run from the per-minute cron.
//
// trigger_config = {
//   frequency: 'daily' | 'weekly' | 'monthly', time: 'HH:mm' (India time),
//   weekdays?: number[], month_day?: number,
//   audience: { type: 'all' | 'tags', tagIds?, excludeTagIds? },
//   last_run_at?: ISO string   // written here, never by the builder
// }
//
// When a run is due, the automation is claimed by moving last_run_at
// forward (compare-and-set on the old value, so two overlapping cron
// ticks can't both fire it). Then every contact in the audience gets a
// log row and a queued run in automation_pending_executions starting at
// the first step. The existing queue drains those at its normal pace,
// so a big audience is spread over several minutes instead of one
// request trying to send thousands of messages.
// ============================================================

import { supabaseAdmin } from './admin-client'
import { automationDue, isValidSchedule, type AutomationSchedule } from '@/lib/scheduling/schedule'
import { resolveAudienceForAccount } from '@/lib/broadcasts/server-audience'
import { stoppedAccountIds, withoutAccounts } from '@/lib/platform/account-gate'

/** Hard ceiling on contacts per run, matching the broadcast cap. */
export const TIME_BASED_MAX_CONTACTS = 5000
const INSERT_BATCH = 200

interface TimeBasedConfig extends AutomationSchedule {
  audience?: { type?: 'all' | 'tags'; tagIds?: string[]; excludeTagIds?: string[] }
  last_run_at?: string | null
}

interface AutomationRow {
  id: string
  account_id: string
  user_id: string
  trigger_config: TimeBasedConfig | null
  updated_at: string
  created_at: string
}

/** Never fire for a slot that passed before the automation was saved. */
export function runSince(row: Pick<AutomationRow, 'trigger_config' | 'updated_at' | 'created_at'>): Date {
  const times = [row.trigger_config?.last_run_at, row.updated_at, row.created_at]
    .filter((v): v is string => typeof v === 'string')
    .map((v) => new Date(v).getTime())
    .filter((n) => Number.isFinite(n))
  return new Date(Math.max(0, ...times))
}

async function fire(row: AutomationRow, cfg: TimeBasedConfig): Promise<number> {
  const db = supabaseAdmin()
  const audience = cfg.audience ?? { type: 'all' as const }
  const contacts = await resolveAudienceForAccount(
    db,
    row.account_id,
    { type: audience.type === 'tags' ? 'tags' : 'all', tagIds: audience.tagIds, excludeTagIds: audience.excludeTagIds },
    TIME_BASED_MAX_CONTACTS,
  )
  if (contacts.length === 0) return 0

  let queued = 0
  const nowIso = new Date().toISOString()
  for (let i = 0; i < contacts.length; i += INSERT_BATCH) {
    const slice = contacts.slice(i, i + INSERT_BATCH)
    const { data: logs, error: logErr } = await db
      .from('automation_logs')
      .insert(
        slice.map((c) => ({
          automation_id: row.id,
          account_id: row.account_id,
          user_id: row.user_id,
          contact_id: c.id,
          trigger_event: 'time_based',
          steps_executed: [],
          // Seeded pessimistically, like every other run (issue #409).
          status: 'failed',
        })),
      )
      .select('id, contact_id')
    if (logErr || !logs) {
      console.error('[time-based] log insert failed:', row.id, logErr?.message)
      break
    }
    const { error: queueErr } = await db.from('automation_pending_executions').insert(
      logs.map((l) => ({
        automation_id: row.id,
        account_id: row.account_id,
        user_id: row.user_id,
        contact_id: l.contact_id,
        log_id: l.id,
        parent_step_id: null,
        branch: null,
        next_step_position: 0,
        context: {},
        status: 'pending',
        run_at: nowIso,
      })),
    )
    if (queueErr) {
      console.error('[time-based] queue insert failed:', row.id, queueErr.message)
      break
    }
    queued += logs.length
  }

  if (queued > 0) {
    const { error } = await db.rpc('increment_automation_execution_count', { p_automation_id: row.id })
    if (error) console.error('[time-based] counter failed:', error.message)
  }
  return queued
}

/** Cron entry point. Returns how many contact runs were queued. */
export async function processTimeBasedAutomations(now: Date = new Date()): Promise<number> {
  const db = supabaseAdmin()
  const stopped = await stoppedAccountIds(db, now)
  const { data, error } = await withoutAccounts(
    db.from('automations').select('id, account_id, user_id, trigger_config, updated_at, created_at'),
    stopped,
  )
    .eq('trigger_type', 'time_based')
    .eq('is_active', true)
  if (error) {
    console.error('[time-based] fetch failed:', error.message)
    return 0
  }

  let queued = 0
  for (const row of (data ?? []) as AutomationRow[]) {
    const cfg = row.trigger_config
    if (!isValidSchedule(cfg)) continue // old cron-string configs are ignored
    const decision = automationDue(cfg, now, runSince(row))
    if (!decision.due) continue

    // Claim: move last_run_at to this slot, only if nobody else did.
    const previous = cfg.last_run_at ?? null
    const nextConfig = { ...cfg, last_run_at: decision.at.toISOString() }
    let claim = db.from('automations').update({ trigger_config: nextConfig }).eq('id', row.id)
    claim = previous === null
      ? claim.is('trigger_config->>last_run_at', null)
      : claim.eq('trigger_config->>last_run_at', previous)
    const { data: claimed } = await claim.select('id')
    if (!claimed || claimed.length === 0) continue

    // Server was down for a long time: don't send hours late.
    if (decision.skip) continue
    try {
      queued += await fire(row, cfg)
    } catch (err) {
      console.error('[time-based] run failed:', row.id, err instanceof Error ? err.message : err)
    }
  }
  return queued
}
