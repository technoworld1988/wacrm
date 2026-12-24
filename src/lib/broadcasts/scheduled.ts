// ============================================================
// Scheduled (and repeating) broadcasts — run from the per-minute cron.
//
// A scheduled broadcast is a normal `broadcasts` row with status
// 'scheduled', a `scheduled_at`, and `audience_filter.schedule`
// ({ repeat, anchorDay }). No extra table is needed.
//
//   1. At its time the row is claimed ('scheduled' → 'sending'), the
//      audience is resolved for that moment (so contacts added since are
//      included), and one recipient row per contact is written with its
//      template values frozen — exactly what the wizard writes.
//   2. Recipients are then delivered in small slices per minute through
//      the same server path as "Resume sending" (planBroadcastResume +
//      deliverBroadcast), under the same delivery lock.
//   3. A repeating schedule inserts its next occurrence as a new row, so
//      every send keeps its own delivery / read stats.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { resolveVariables, type VariableMapping } from '@/lib/broadcast-variables'
import { BroadcastError, deliverBroadcast, finalizeBroadcastStatus } from '@/lib/whatsapp/broadcast-core'
import { claimBroadcastDelivery, planBroadcastResume, releaseBroadcastDelivery } from '@/lib/whatsapp/broadcast-resume'
import { nextBroadcastRun, type BroadcastRepeat } from '@/lib/scheduling/schedule'
import { fetchCustomValuesFor, resolveAudienceForAccount, type StoredAudience } from './server-audience'
import { MAX_QUEUE_LATE_MS, stoppedAccountIds, withoutAccounts } from '@/lib/platform/account-gate'

/** Messages sent per cron tick (the tick shares a function timeout with other jobs). */
export const SEND_PER_TICK = 150
/** A scheduled send this late (server was down) is marked failed instead of going out late. */
export const MAX_LATE_MS = 6 * 60 * 60 * 1000
const INSERT_BATCH = 200

export interface ScheduleMeta {
  repeat: BroadcastRepeat
  /** Day of month first chosen (monthly repeats). */
  anchorDay?: number
}

export interface ScheduledBroadcastRow {
  id: string
  account_id: string
  user_id: string
  name: string
  template_name: string
  template_language: string
  template_variables: Record<string, VariableMapping> | null
  audience_filter: (StoredAudience & { schedule?: ScheduleMeta }) | null
  scheduled_at: string
  whatsapp_config_id?: string | null
}

/** Next occurrence after `now` for a repeating row (skips any missed ones). */
export function followingRun(row: Pick<ScheduledBroadcastRow, 'scheduled_at' | 'audience_filter'>, now: Date): Date | null {
  const meta = row.audience_filter?.schedule
  if (!meta || meta.repeat === 'none') return null
  let next = nextBroadcastRun(new Date(row.scheduled_at), meta.repeat, meta.anchorDay)
  let guard = 0
  while (next && next.getTime() <= now.getTime() && guard++ < 60) {
    next = nextBroadcastRun(next, meta.repeat, meta.anchorDay)
  }
  return next
}

async function scheduleNext(db: SupabaseClient, row: ScheduledBroadcastRow, now: Date): Promise<void> {
  const next = followingRun(row, now)
  if (!next) return
  const { error } = await db.from('broadcasts').insert({
    user_id: row.user_id,
    account_id: row.account_id,
    name: row.name,
    template_name: row.template_name,
    template_language: row.template_language,
    template_variables: row.template_variables,
    audience_filter: row.audience_filter,
    whatsapp_config_id: row.whatsapp_config_id ?? null,
    scheduled_at: next.toISOString(),
    status: 'scheduled',
    total_recipients: 0,
    sent_count: 0,
    delivered_count: 0,
    read_count: 0,
    replied_count: 0,
    failed_count: 0,
  })
  if (error) console.error('[scheduled-broadcasts] could not schedule next run:', row.id, error.message)
}

/** Turn one due schedule into recipient rows. */
async function materialize(db: SupabaseClient, row: ScheduledBroadcastRow, now: Date): Promise<void> {
  const fail = () => db.from('broadcasts').update({ status: 'failed', updated_at: new Date().toISOString() }).eq('id', row.id)

  if (now.getTime() - new Date(row.scheduled_at).getTime() > MAX_LATE_MS) {
    await fail()
    return
  }
  const audience = row.audience_filter ?? { type: 'all' as const }
  const contacts = await resolveAudienceForAccount(db, row.account_id, audience)
  if (contacts.length === 0) {
    await fail()
    return
  }

  const variables = row.template_variables ?? {}
  const needsCustom = Object.values(variables).some((v) => v?.type === 'custom_field')
  const custom = needsCustom ? await fetchCustomValuesFor(db, contacts.map((c) => c.id)) : new Map()
  const rows = contacts.map((c) => ({
    broadcast_id: row.id,
    contact_id: c.id,
    status: 'pending' as const,
    template_params: resolveVariables(variables, c, custom.get(c.id)),
  }))
  for (let i = 0; i < rows.length; i += INSERT_BATCH) {
    const { error } = await db.from('broadcast_recipients').insert(rows.slice(i, i + INSERT_BATCH))
    if (error) {
      console.error('[scheduled-broadcasts] recipient insert failed:', row.id, error.message)
      await fail()
      return
    }
  }
  await db.from('broadcasts').update({ total_recipients: rows.length, updated_at: new Date().toISOString() }).eq('id', row.id)
}

/** Send the next slice of a scheduled broadcast that is in progress. */
async function deliverSlice(db: SupabaseClient, accountId: string, broadcastId: string, budget: number): Promise<number> {
  if (!(await claimBroadcastDelivery(db, accountId, broadcastId))) return 0
  try {
    const { plan } = await planBroadcastResume(db, accountId, broadcastId, 'pending')
    const slice = plan.planned.slice(0, budget)
    await deliverBroadcast(db, { ...plan, planned: slice })
    return slice.length
  } catch (err) {
    if (err instanceof BroadcastError && err.code === 'nothing_to_resume') {
      await finalizeBroadcastStatus(db, broadcastId)
      return 0
    }
    console.error('[scheduled-broadcasts] delivery failed:', broadcastId, err instanceof Error ? err.message : err)
    if (err instanceof BroadcastError && (err.code === 'whatsapp_not_configured' || err.code === 'template_malformed')) {
      await db.from('broadcasts').update({ status: 'failed', updated_at: new Date().toISOString() }).eq('id', broadcastId)
    }
    return 0
  } finally {
    await releaseBroadcastDelivery(db, broadcastId)
  }
}

/** Cron entry point. Returns how many messages were attempted this tick. */
export async function processScheduledBroadcasts(now: Date = new Date()): Promise<number> {
  const db = supabaseAdmin()

  // 1) Start any schedule whose time has come.
  const stopped = await stoppedAccountIds(db, now)
  const { data: due } = await withoutAccounts(
    db
      .from('broadcasts')
      .select('id, account_id, user_id, name, template_name, template_language, template_variables, audience_filter, scheduled_at, whatsapp_config_id'),
    stopped,
  )
    .eq('status', 'scheduled')
    .lte('scheduled_at', now.toISOString())
    .order('scheduled_at', { ascending: true })
    .limit(3)
  for (const row of (due ?? []) as ScheduledBroadcastRow[]) {
    const { data: claimed } = await db
      .from('broadcasts')
      .update({ status: 'sending', updated_at: now.toISOString() })
      .eq('id', row.id)
      .eq('status', 'scheduled')
      .select('id')
    if (!claimed || claimed.length === 0) continue
    try {
      await materialize(db, row, now)
    } catch (err) {
      console.error('[scheduled-broadcasts] start failed:', row.id, err instanceof Error ? err.message : err)
      await db.from('broadcasts').update({ status: 'failed' }).eq('id', row.id)
    }
    await scheduleNext(db, row, now)
  }

  // 2) Keep sending the ones in progress, a slice per tick.
  const { data: sending } = await withoutAccounts(
    db.from('broadcasts').select('id, account_id, scheduled_at'),
    stopped,
  )
    .eq('status', 'sending')
    .not('audience_filter->schedule', 'is', null)
    .gt('total_recipients', 0) // only once every recipient row is written
    .order('scheduled_at', { ascending: true })
    .limit(3)
  let budget = SEND_PER_TICK
  let attempted = 0
  for (const b of sending ?? []) {
    if (budget <= 0) break
    // Cut off half-way when the plan ended and renewed days later: don't
    // send the rest by itself. "Resume sending" is still there.
    if (now.getTime() - Date.parse(b.scheduled_at as string) > MAX_QUEUE_LATE_MS) {
      await db.from('broadcasts').update({ status: 'failed', updated_at: now.toISOString() }).eq('id', b.id).eq('status', 'sending')
      continue
    }
    const n = await deliverSlice(db, b.account_id as string, b.id as string, budget)
    budget -= n
    attempted += n
  }
  return attempted
}
