import { timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import {
  claimPendingExecution,
  expireAwaitingReplies,
  expireOverdueExecutions,
  requeueStalledExecutions,
  resumePendingExecution,
} from '@/lib/automations/engine'
import type { AutomationContext } from '@/lib/automations/engine'
import { processDueFollowUps } from '@/lib/followups/engine'
import { processDueAppointmentReminders } from '@/lib/appointments/engine'
import { processDuePaymentReminders } from '@/lib/invoices/engine'
import { processDueWishes } from '@/lib/wishes/engine'
import { processDueCartReminders } from '@/lib/store/process'
import { processScheduledBroadcasts } from '@/lib/broadcasts/scheduled'
import { processTimeBasedAutomations } from '@/lib/automations/time-based'
import { stoppedAccountIds, withoutAccounts } from '@/lib/platform/account-gate'

/**
 * Drain due `automation_pending_executions` rows. Meant to be hit
 * on a schedule (Vercel Cron / external pinger) — requires a shared
 * secret via the `x-cron-secret` header to match
 * `AUTOMATION_CRON_SECRET`.
 *
 * The claim step (status = 'running') serves as a simple lock so
 * overlapping invocations don't double-process rows. Best-effort
 * only; expensive SELECT ... FOR UPDATE is avoided in favor of a
 * two-step UPDATE-by-id.
 */
export async function GET(request: Request) {
  const expected = process.env.AUTOMATION_CRON_SECRET
  if (!expected) {
    return NextResponse.json({ error: 'cron not configured' }, { status: 503 })
  }
  const supplied = request.headers.get('x-cron-secret') ?? ''
  const suppliedBuf = Buffer.from(supplied)
  const expectedBuf = Buffer.from(expected)
  if (
    suppliedBuf.length !== expectedBuf.length ||
    !timingSafeEqual(suppliedBuf, expectedBuf)
  ) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  // Close out wait_for_reply runs whose 24h reply window lapsed. The
  // webhook already refuses to resume them; this just settles their
  // status and explains the outcome on the log.
  const expired = await expireAwaitingReplies()
  const requeued = await requeueStalledExecutions()
  await expireOverdueExecutions()
  // Follow-up sequences ride the same per-minute tick.
  const followUps = await processDueFollowUps().catch((err) => {
    console.error('[followups] cron failed:', err)
    return 0
  })
  const reminders = await processDueAppointmentReminders().catch((err) => {
    console.error('[appointments] cron failed:', err)
    return 0
  })
  const payments = await processDuePaymentReminders().catch((err) => {
    console.error('[invoices] cron failed:', err)
    return 0
  })
  const wishes = await processDueWishes().catch((err) => {
    console.error('[wishes] cron failed:', err)
    return 0
  })

  const carts = await processDueCartReminders().catch((err) => {
    console.error('[store-carts] cron failed:', err)
    return 0
  })

  // Time-Based automations only QUEUE runs here; they are sent by the
  // pending-executions drain below, so this goes first.
  const timeBased = await processTimeBasedAutomations().catch((err) => {
    console.error('[time-based] cron failed:', err)
    return 0
  })
  const scheduled = await processScheduledBroadcasts().catch((err) => {
    console.error('[scheduled-broadcasts] cron failed:', err)
    return 0
  })

  const admin = supabaseAdmin()
  const stopped = await stoppedAccountIds(admin)
  const { data: due, error } = await withoutAccounts(
    admin.from('automation_pending_executions').select('*'),
    stopped,
  )
    .eq('status', 'pending')
    .lte('run_at', new Date().toISOString())
    .order('run_at', { ascending: true })
    .limit(50)

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  if (!due || due.length === 0) return NextResponse.json({ processed: 0, expired, requeued, followUps, reminders, payments, wishes, carts, timeBased, scheduled })

  let processed = 0
  for (const row of due) {
    if (!(await claimPendingExecution(row.id as string))) continue

    await resumePendingExecution({
      id: row.id as string,
      automation_id: row.automation_id as string,
      // account_id is NOT NULL on automation_pending_executions
      // post-017; the engine uses it for tenant-scoped lookups.
      account_id: row.account_id as string,
      user_id: row.user_id as string,
      contact_id: (row.contact_id as string | null) ?? null,
      log_id: (row.log_id as string | null) ?? null,
      parent_step_id: (row.parent_step_id as string | null) ?? null,
      branch: (row.branch as 'yes' | 'no' | null) ?? null,
      next_step_position: row.next_step_position as number,
      parked_step_id: (row.parked_step_id as string | null) ?? null,
      context: (row.context as AutomationContext) ?? {},
    })
    processed++
  }

  return NextResponse.json({ processed, expired, requeued, followUps, reminders, payments, wishes, carts, timeBased, scheduled })
}
