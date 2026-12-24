// ============================================================
// Birthday & anniversary wishes — sent from the per-minute cron.
// Server-only (service role); every query is keyed on account_id.
//
// Once per contact, kind and year: a wish_log row is inserted BEFORE
// sending (unique on contact_id+kind+year), so overlapping cron runs
// can't double-send. A failed send is recorded, not retried.
// ============================================================

import { supabaseAdmin } from '@/lib/automations/admin-client'
import { engineSendTemplate } from '@/lib/automations/meta-send'
import { resolveAuditUserId } from '@/lib/api/v1/contacts'
import { findOrCreateConversationRow } from '@/lib/whatsapp/resolve-conversation'
import { toVariableList } from '@/lib/followups/schedule'
import { WISH_KINDS, inSendWindow, istNow, monthDaysForToday, renderWishVariable, type WishKind } from './schedule'
import { stoppedAccountIds } from '@/lib/platform/account-gate'

export interface WishSettingsRow {
  account_id: string
  enabled: boolean
  send_hour: number
  birthday_template_name: string | null
  birthday_template_language: string
  birthday_variables: unknown
  anniversary_template_name: string | null
  anniversary_template_language: string
  anniversary_variables: unknown
}

export function templateFor(s: WishSettingsRow, kind: WishKind): { name: string; language: string; variables: string[] } | null {
  const name = kind === 'birthday' ? s.birthday_template_name : s.anniversary_template_name
  if (!name) return null
  return {
    name,
    language: kind === 'birthday' ? s.birthday_template_language : s.anniversary_template_language,
    variables: toVariableList(kind === 'birthday' ? s.birthday_variables : s.anniversary_variables),
  }
}

/** Send today's due wishes. Returns how many were attempted. */
export async function processDueWishes(now: Date = new Date(), limit = 40): Promise<number> {
  const db = supabaseAdmin()
  const { data: settingsRows, error } = await db.from('wish_settings').select('*').eq('enabled', true)
  // Missing table (migration not applied yet) or nothing configured: nothing to do.
  if (error || !settingsRows || settingsRows.length === 0) return 0

  const due = (settingsRows as WishSettingsRow[]).filter(
    (s) => inSendWindow(now, s.send_hour) && (s.birthday_template_name || s.anniversary_template_name),
  )
  if (due.length === 0) return 0

  const { data: demoRows } = await db.from('accounts').select('id').in('id', due.map((s) => s.account_id)).eq('is_demo', true)
  const skip = new Set([...(demoRows ?? []).map((a) => a.id as string), ...(await stoppedAccountIds(db, now))])
  const today = monthDaysForToday(now)
  const year = istNow(now).year

  let attempted = 0
  for (const s of due) {
    if (attempted >= limit) break
    if (skip.has(s.account_id)) continue
    for (const kind of WISH_KINDS) {
      if (attempted >= limit) break
      const tpl = templateFor(s, kind)
      if (!tpl) continue

      const { data: contacts } = await db
        .from('contacts')
        .select('id, name, phone')
        .eq('account_id', s.account_id)
        .in(kind, today)
        .limit(200)
      if (!contacts || contacts.length === 0) continue

      const { data: done } = await db
        .from('wish_log')
        .select('contact_id')
        .eq('account_id', s.account_id)
        .eq('kind', kind)
        .eq('year', year)
        .in('contact_id', contacts.map((c) => c.id as string))
      const already = new Set((done ?? []).map((r) => r.contact_id as string))

      for (const contact of contacts) {
        if (attempted >= limit) break
        if (already.has(contact.id as string)) continue

        // Claim first: the unique index makes a second run skip this contact.
        const { data: claimed, error: claimErr } = await db
          .from('wish_log')
          .insert({ account_id: s.account_id, contact_id: contact.id, kind, year, status: 'sending' })
          .select('id')
          .maybeSingle()
        if (claimErr || !claimed) continue
        attempted++

        try {
          const ownerUserId = await resolveAuditUserId(db, s.account_id)
          const conversation = await findOrCreateConversationRow(db, s.account_id, contact.id as string, ownerUserId)
          const vars = { name: contact.name as string | null, phone: contact.phone as string | null }
          await engineSendTemplate({
            accountId: s.account_id,
            userId: ownerUserId,
            conversationId: conversation.id,
            contactId: contact.id as string,
            templateName: tpl.name,
            language: tpl.language,
            params: tpl.variables.map((v) => renderWishVariable(v, vars)),
          })
          await db.from('wish_log').update({ status: 'sent', sent_at: new Date().toISOString() }).eq('id', claimed.id)
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          console.error('[wishes] send failed:', { contact: contact.id, kind, message })
          await db.from('wish_log').update({ status: 'failed', error: message.slice(0, 500) }).eq('id', claimed.id)
        }
      }
    }
  }
  return attempted
}
