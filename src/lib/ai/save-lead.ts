// ============================================================
// AI lead capture (migration 075): what's already known about a
// contact, and saving what the AI just captured.
//
//   Name   → contacts.name, only when the contact has no real name yet
//            (empty, or just the phone number / WhatsApp placeholder).
//   Email  → contacts.email, only when empty.
//   others → the contact's custom fields (created if missing).
//   deal   → one open deal per contact on the chosen pipeline: created
//            the first time, then kept up to date (notes; value from the
//            budget while it is still 0).
// Best-effort: a failure here never blocks the AI reply.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import { answerLabel } from '@/lib/meta/lead-form-settings'
import { budgetField, parseAmount, type CapturedLead } from './lead-capture'
import type { LeadCaptureSettings } from './types'

const isName = (f: string) => /^(full\s*)?name$|^नाम$|^নাম$/i.test(f.trim())
const isEmail = (f: string) => /^e-?mail$|^ईमेल$|^ইমেল$/i.test(f.trim())

/** A contact "name" that is really just a phone number or empty. */
function placeholderName(name: string | null | undefined, phone: string | null | undefined): boolean {
  const n = (name ?? '').trim()
  if (!n) return true
  const digits = n.replace(/\D/g, '')
  return digits.length >= 7 && (digits === (phone ?? '').replace(/\D/g, '') || /^[+\d\s()-]+$/.test(n))
}

/** Details already on file for this contact, by field label. */
export async function loadKnownLead(
  db: SupabaseClient,
  accountId: string,
  contactId: string,
  fields: string[],
): Promise<CapturedLead> {
  const known: CapturedLead = {}
  const { data: contact } = await db
    .from('contacts')
    .select('name, phone, email')
    .eq('id', contactId)
    .eq('account_id', accountId)
    .maybeSingle()
  for (const f of fields) {
    if (isName(f) && contact?.name && !placeholderName(contact.name as string, contact.phone as string)) {
      known[f] = contact.name as string
    }
    if (isEmail(f) && contact?.email) known[f] = contact.email as string
  }
  const others = fields.filter((f) => !isName(f) && !isEmail(f))
  if (others.length > 0) {
    const { data: values } = await db
      .from('contact_custom_values')
      .select('value, custom_fields(field_name)')
      .eq('contact_id', contactId)
    for (const row of (values ?? []) as { value: string | null; custom_fields: { field_name: string } | { field_name: string }[] | null }[]) {
      const cf = Array.isArray(row.custom_fields) ? row.custom_fields[0] : row.custom_fields
      const match = others.find((f) => answerLabel(f).toLowerCase() === (cf?.field_name ?? '').toLowerCase())
      if (match && row.value) known[match] = row.value
    }
  }
  return known
}

export interface SaveLeadArgs {
  accountId: string
  contactId: string
  conversationId: string
  /** Owner of new rows (custom fields, deals). */
  userId: string
  lead: CapturedLead
  settings: LeadCaptureSettings
}

export async function saveCapturedLead(db: SupabaseClient, args: SaveLeadArgs): Promise<{ dealId: string | null }> {
  const { accountId, contactId, conversationId, userId, lead, settings } = args
  const entries = Object.entries(lead).filter(([, v]) => v && v.trim())
  if (entries.length === 0) return { dealId: null }

  const { data: contact } = await db
    .from('contacts')
    .select('name, phone, email')
    .eq('id', contactId)
    .eq('account_id', accountId)
    .maybeSingle()
  if (!contact) return { dealId: null }

  // ---- contact columns ----
  const patch: Record<string, string> = {}
  for (const [f, v] of entries) {
    if (isName(f) && placeholderName(contact.name as string, contact.phone as string)) patch.name = v.slice(0, 120)
    if (isEmail(f) && !contact.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) patch.email = v.toLowerCase()
  }
  if (Object.keys(patch).length > 0) {
    await db.from('contacts').update(patch).eq('id', contactId).eq('account_id', accountId)
  }

  // ---- custom fields ----
  for (const [f, v] of entries) {
    if (isName(f) || isEmail(f)) continue
    const label = answerLabel(f)
    if (!label) continue
    const { data: found } = await db
      .from('custom_fields')
      .select('id')
      .eq('account_id', accountId)
      .ilike('field_name', label)
      .limit(1)
      .maybeSingle()
    let fieldId = (found?.id as string | undefined) ?? null
    if (!fieldId) {
      const { data: created } = await db
        .from('custom_fields')
        .insert({ account_id: accountId, user_id: userId, field_name: label, field_type: 'text' })
        .select('id')
        .maybeSingle()
      fieldId = (created?.id as string | undefined) ?? null
    }
    if (fieldId) {
      await db
        .from('contact_custom_values')
        .upsert({ contact_id: contactId, custom_field_id: fieldId, value: v }, { onConflict: 'contact_id,custom_field_id' })
    }
  }

  // ---- deal on the chosen pipeline ----
  if (!settings.pipelineId || !settings.stageId) return { dealId: null }
  const { data: stage } = await db
    .from('pipeline_stages')
    .select('id, pipeline_id')
    .eq('id', settings.stageId)
    .maybeSingle()
  if (!stage || stage.pipeline_id !== settings.pipelineId) return { dealId: null }
  const { data: pipeline } = await db
    .from('pipelines')
    .select('id')
    .eq('id', settings.pipelineId)
    .eq('account_id', accountId)
    .maybeSingle()
  if (!pipeline) return { dealId: null }

  const budgetKey = budgetField(settings.fields)
  const amount = budgetKey && lead[budgetKey] ? parseAmount(lead[budgetKey]) : null
  const name = patch.name ?? (placeholderName(contact.name as string, contact.phone as string) ? null : (contact.name as string))
  const requirement = entries.find(([f]) => /requirement|need|looking|interest|product|service/i.test(f))?.[1]

  const { data: open } = await db
    .from('deals')
    .select('id, value, notes')
    .eq('account_id', accountId)
    .eq('pipeline_id', settings.pipelineId)
    .eq('contact_id', contactId)
    .eq('status', 'open')
    .limit(1)
    .maybeSingle()

  const detailLines = entries.map(([f, v]) => `${f}: ${v}`)
  if (open) {
    const notes = mergeNotes((open.notes as string | null) ?? '', detailLines)
    const update: Record<string, unknown> = { notes, updated_at: new Date().toISOString() }
    if (amount && !Number(open.value)) update.value = amount
    await db.from('deals').update(update).eq('id', open.id as string).eq('account_id', accountId)
    return { dealId: open.id as string }
  }

  const { data: account } = await db.from('accounts').select('default_currency').eq('id', accountId).maybeSingle()
  const title = [name ?? (contact.phone as string) ?? 'WhatsApp lead', requirement].filter(Boolean).join(' – ').slice(0, 120)
  const { data: deal } = await db
    .from('deals')
    .insert({
      account_id: accountId,
      user_id: userId,
      pipeline_id: settings.pipelineId,
      stage_id: settings.stageId,
      contact_id: contactId,
      conversation_id: conversationId,
      title,
      value: amount ?? 0,
      currency: (account?.default_currency as string | null) ?? 'INR',
      notes: mergeNotes('', detailLines),
      status: 'open',
    })
    .select('id')
    .maybeSingle()
  return { dealId: (deal?.id as string | undefined) ?? null }
}

const NOTES_HEADER = 'Collected by AI:'

/** Keep one "Collected by AI" block in the deal notes, newest value per detail. */
export function mergeNotes(existing: string, lines: string[]): string {
  const [before, block = ''] = existing.split(NOTES_HEADER)
  const current = new Map<string, string>()
  for (const l of block.split('\n')) {
    const i = l.indexOf(':')
    if (i > 0) current.set(l.slice(0, i).replace(/^[-•\s]+/, '').trim(), l.slice(i + 1).trim())
  }
  for (const l of lines) {
    const i = l.indexOf(':')
    if (i > 0) current.set(l.slice(0, i).trim(), l.slice(i + 1).trim())
  }
  const blockText = [...current].map(([k, v]) => `• ${k}: ${v}`).join('\n')
  return [before.trim(), `${NOTES_HEADER}\n${blockText}`].filter(Boolean).join('\n\n').slice(0, 4000)
}
