// ============================================================
// Website form → WCRM.
//
// One submission from a client's website form becomes:
//   1. a web_form_submissions row (always, once accepted),
//   2. a contact (found by phone, else created; email-only visitors are
//      saved with no phone and tagged "No WhatsApp"),
//   3. the form's tag (default "Website enquiry"), custom fields for any
//      extra questions, new_contact_created / tag_added automations,
//   4. the form's welcome WhatsApp template and follow-up sequence.
//
// Abuse guards, because the endpoint is public and a welcome template
// costs the client money and number quality:
//   - honeypot + minimum fill time (silently accepted, nothing saved),
//   - max IP_LIMIT submissions per visitor per IP_WINDOW_MS,
//   - max form.daily_limit submissions per form per 24 h,
//   - at most one welcome per phone per form per 24 h.
// The DB counts are the real limits (serverless has no shared memory).
// ============================================================

import { createHash } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { engineSendTemplate } from '@/lib/automations/meta-send'
import { runAutomationsForTrigger } from '@/lib/automations/engine'
import { resolveAuditUserId } from '@/lib/api/v1/contacts'
import { findExistingContact, isUniqueViolation } from '@/lib/contacts/dedupe'
import { addContactTagAndDispatch } from '@/lib/contacts/tag-events'
import { autoEnrollNewContact, enrollContact } from '@/lib/followups/engine'
import { findOrCreateConversationRow } from '@/lib/whatsapp/resolve-conversation'
import { parseLeadFields, renderLeadVariable } from '@/lib/meta/lead-fields'
import { ensureTag, NO_WHATSAPP_TAG, saveCustomAnswers } from '@/lib/meta/leads'
import { checkSubmission, PUBLIC_KEY_RE, toLeadFieldData, type CleanSubmission } from './input'

export const DEFAULT_WEB_TAG = 'Website enquiry'
export const IP_LIMIT = 5
export const IP_WINDOW_MS = 10 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000

export interface WebFormRow {
  id: string
  account_id: string
  name: string
  enabled: boolean
  success_message: string | null
  tag_id: string | null
  welcome_template_name: string | null
  welcome_template_language: string | null
  welcome_variables: unknown
  followup_sequence_id: string | null
  daily_limit: number
}

export type WebFormResult =
  | { status: 'ok'; successMessage: string | null; redirect: string | null; submissionId: string | null }
  | { status: 'not_found' }
  | { status: 'rejected'; reason: 'empty' | 'bad_email' | 'missing_contact' }
  | { status: 'limited' }
  | { status: 'failed' }

export const FORM_COLUMNS =
  'id, account_id, name, enabled, success_message, tag_id, welcome_template_name, welcome_template_language, welcome_variables, followup_sequence_id, daily_limit'

export function hashIp(ip: string, formId: string): string {
  return createHash('sha256').update(`${formId}:${ip}`).digest('hex').slice(0, 32)
}

async function countSince(
  db: SupabaseClient,
  filters: [string, string][],
  sinceMs: number,
  now: number,
): Promise<number> {
  let q = db
    .from('web_form_submissions')
    .select('id', { count: 'exact', head: true })
    .gte('created_at', new Date(now - sinceMs).toISOString())
  for (const [k, v] of filters) q = q.eq(k, v)
  const { count } = await q
  return count ?? 0
}

export async function processWebFormSubmission(
  input: { publicKey: string; raw: Record<string, unknown>; ip: string; now?: number },
  db: SupabaseClient = supabaseAdmin(),
): Promise<WebFormResult> {
  const now = input.now ?? Date.now()
  if (!PUBLIC_KEY_RE.test(input.publicKey)) return { status: 'not_found' }

  const { data: formData } = await db
    .from('web_forms')
    .select(FORM_COLUMNS)
    .eq('public_key', input.publicKey)
    .maybeSingle()
  const form = formData as WebFormRow | null
  if (!form || !form.enabled) return { status: 'not_found' }

  const check = checkSubmission(input.raw, now)
  if (!check.ok) {
    // Bots get a normal "thank you" so they learn nothing; nothing is saved.
    if (check.reason === 'spam' || check.reason === 'too_fast') {
      return { status: 'ok', successMessage: form.success_message, redirect: null, submissionId: null }
    }
    return { status: 'rejected', reason: check.reason }
  }
  const sub = check.value

  const ipHash = hashIp(input.ip || 'unknown', form.id)
  const [byIp, today] = await Promise.all([
    countSince(db, [['ip_hash', ipHash]], IP_WINDOW_MS, now),
    countSince(db, [['form_id', form.id]], DAY_MS, now),
  ])
  if (byIp >= IP_LIMIT || today >= form.daily_limit) return { status: 'limited' }

  const parsed = parseLeadFields(toLeadFieldData(sub))
  const { data: row, error: rowErr } = await db
    .from('web_form_submissions')
    .insert({
      account_id: form.account_id,
      form_id: form.id,
      name: sub.name,
      phone: parsed.phone ?? sub.phone,
      email: sub.email,
      message: sub.message,
      extra: sub.extra,
      page_url: sub.pageUrl,
      ip_hash: ipHash,
    })
    .select('id')
    .maybeSingle()
  if (rowErr || !row) return { status: 'failed' }
  const submissionId = row.id as string
  const ok: WebFormResult = { status: 'ok', successMessage: form.success_message, redirect: sub.redirect, submissionId }

  const mark = (patch: Record<string, unknown>) =>
    db.from('web_form_submissions').update(patch).eq('id', submissionId)

  try {
    await saveContactAndFollowUp(db, form, sub, parsed, submissionId, now, mark)
  } catch (err) {
    await mark({ status: 'failed', error: (err instanceof Error ? err.message : String(err)).slice(0, 500) })
  }
  // The visitor always sees "thank you" once the submission is stored:
  // a WhatsApp failure is the client's problem to see, not the visitor's.
  return ok
}

async function saveContactAndFollowUp(
  db: SupabaseClient,
  form: WebFormRow,
  sub: CleanSubmission,
  parsed: ReturnType<typeof parseLeadFields>,
  submissionId: string,
  now: number,
  mark: (patch: Record<string, unknown>) => PromiseLike<unknown>,
): Promise<void> {
  const accountId = form.account_id
  const userId = await resolveAuditUserId(db, accountId)
  const context = { vars: { lead_form: form.name, lead_source: 'website_form' } }
  const tagId = await ensureTag(db, accountId, userId, form.tag_id, DEFAULT_WEB_TAG, '#0ea5e9')

  // ---- Email only: keep the enquiry, no WhatsApp ----
  if (!parsed.phone) {
    const email = sub.email!
    const { data: existing } = await db
      .from('contacts')
      .select('id')
      .eq('account_id', accountId)
      .ilike('email', email)
      .limit(1)
      .maybeSingle()
    let contactId = (existing?.id as string | undefined) ?? null
    if (!contactId) {
      const { data: inserted, error } = await db
        .from('contacts')
        .insert({ account_id: accountId, user_id: userId, phone: '', name: sub.name, email })
        .select('id')
        .maybeSingle()
      if (error || !inserted) throw new Error(`Contact not saved: ${error?.message ?? 'insert failed'}`)
      contactId = inserted.id as string
    }
    const noWa = await ensureTag(db, accountId, userId, null, NO_WHATSAPP_TAG, '#9ca3af')
    for (const t of [tagId, noWa].filter((x): x is string => Boolean(x))) {
      await db
        .from('contact_tags')
        .upsert({ contact_id: contactId, tag_id: t }, { onConflict: 'contact_id,tag_id', ignoreDuplicates: true })
    }
    await saveCustomAnswers(db, accountId, userId, contactId, parsed.answers)
    await mark({ status: 'no_phone', contact_id: contactId })
    return
  }

  // ---- Phone: contact, tag, automations, welcome, sequence ----
  let contact: { id: string } | null = await findExistingContact(db, accountId, parsed.phone)
  let created = false
  if (!contact) {
    const { data: inserted, error } = await db
      .from('contacts')
      .insert({ account_id: accountId, user_id: userId, phone: parsed.phone, name: sub.name, email: sub.email })
      .select('id')
      .maybeSingle()
    if (error && isUniqueViolation(error)) contact = await findExistingContact(db, accountId, parsed.phone)
    else if (error || !inserted) throw new Error(error?.message ?? 'contact insert failed')
    else {
      contact = { id: inserted.id as string }
      created = true
    }
  }
  if (!contact) throw new Error('contact not found')
  const contactId = contact.id
  await mark({ status: 'saved', contact_id: contactId })
  await saveCustomAnswers(db, accountId, userId, contactId, parsed.answers)

  if (created) await runAutomationsForTrigger({ accountId, triggerType: 'new_contact_created', contactId, context })
  if (tagId) await addContactTagAndDispatch({ db, accountId, contactId, tagId, context })

  if (form.welcome_template_name) {
    // One welcome per phone per form per day, however often they submit.
    const { count: welcomed } = await db
      .from('web_form_submissions')
      .select('id', { count: 'exact', head: true })
      .eq('form_id', form.id)
      .eq('phone', parsed.phone)
      .eq('status', 'messaged')
      .gte('created_at', new Date(now - DAY_MS).toISOString())
    if (!welcomed) {
      try {
        const conversation = await findOrCreateConversationRow(db, accountId, contactId, userId)
        const vars = Array.isArray(form.welcome_variables) ? (form.welcome_variables as unknown[]).map(String) : []
        await engineSendTemplate({
          accountId,
          userId,
          conversationId: conversation.id,
          contactId,
          templateName: form.welcome_template_name,
          language: form.welcome_template_language || 'en_US',
          params: vars.map((v) =>
            renderLeadVariable(v, {
              name: parsed.fullName,
              firstName: parsed.firstName,
              formName: form.name,
              phone: parsed.phone,
            }),
          ),
        })
        await mark({ status: 'messaged' })
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        await mark({ status: 'failed', error: `WhatsApp: ${message}`.slice(0, 500) })
      }
    }
  }

  if (form.followup_sequence_id) {
    await enrollContact({ accountId, sequenceId: form.followup_sequence_id, contactId }).catch(() => undefined)
  } else if (created) {
    await autoEnrollNewContact(accountId, contactId)
  }
}
