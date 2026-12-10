// ============================================================
// Lead Ads → WCRM.
//
// Meta's `leadgen` webhook only says "a lead exists" (leadgen_id). We
// claim it (meta_leads.leadgen_id is unique, so Meta's retries can't
// double-process), fetch the answers with the Page token, then:
//   1. find or create the contact by phone,
//   2. tag it (the account's chosen tag, or "Facebook lead"),
//   3. send the welcome WhatsApp template, if one is set,
//   4. start the chosen follow-up sequence (or the account's
//      auto-enroll sequence) and fire new_contact_created / tag_added
//      automations like any other new contact.
// Never throws: the webhook acks Meta regardless.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { engineSendTemplate } from '@/lib/automations/meta-send'
import { runAutomationsForTrigger } from '@/lib/automations/engine'
import { resolveAuditUserId } from '@/lib/api/v1/contacts'
import { findExistingContact, isUniqueViolation } from '@/lib/contacts/dedupe'
import { addContactTagAndDispatch } from '@/lib/contacts/tag-events'
import { autoEnrollNewContact, enrollContact } from '@/lib/followups/engine'
import { decrypt } from '@/lib/whatsapp/encryption'
import { findOrCreateConversationRow } from '@/lib/whatsapp/resolve-conversation'
import { graphGet } from './graph'
import { parseLeadFields, renderLeadVariable, type LeadFieldDatum } from './lead-fields'

export const DEFAULT_LEAD_TAG = 'Facebook lead'

export interface LeadgenChange {
  page_id?: string
  leadgen_id?: string
  form_id?: string
  ad_id?: string
  adgroup_id?: string
  created_time?: number
}

export interface LeadSettingsRow {
  tag_id: string | null
  welcome_template_name: string | null
  welcome_template_language: string
  welcome_variables: unknown
  followup_sequence_id: string | null
}

export interface FetchedLead {
  field_data?: LeadFieldDatum[]
  created_time?: string
  ad_id?: string
  ad_name?: string
  form_id?: string
}

export interface LeadDeps {
  db: SupabaseClient
  fetchLead: (leadgenId: string, pageToken: string) => Promise<FetchedLead>
  fetchFormName: (formId: string, pageToken: string) => Promise<string | null>
}

export function defaultLeadDeps(): LeadDeps {
  return {
    db: supabaseAdmin(),
    fetchLead: async (id, token) =>
      (await graphGet(id, token, { fields: 'field_data,created_time,ad_id,ad_name,form_id' })) as FetchedLead,
    fetchFormName: async (id, token) => {
      try {
        const j = await graphGet(id, token, { fields: 'name' })
        return typeof j.name === 'string' ? j.name : null
      } catch {
        return null
      }
    },
  }
}

async function ensureTag(db: SupabaseClient, accountId: string, userId: string, tagId: string | null): Promise<string | null> {
  if (tagId) return tagId
  const { data: found } = await db
    .from('tags')
    .select('id')
    .eq('account_id', accountId)
    .ilike('name', DEFAULT_LEAD_TAG)
    .limit(1)
    .maybeSingle()
  if (found) return found.id as string
  const { data: created } = await db
    .from('tags')
    .insert({ account_id: accountId, user_id: userId, name: DEFAULT_LEAD_TAG, color: '#1877f2' })
    .select('id')
    .maybeSingle()
  return (created?.id as string | undefined) ?? null
}

export type LeadOutcome = 'duplicate' | 'unknown_page' | 'disabled' | 'no_phone' | 'saved' | 'messaged' | 'failed'

export async function processLeadgen(change: LeadgenChange, deps: LeadDeps = defaultLeadDeps()): Promise<LeadOutcome> {
  const { db } = deps
  const pageId = change.page_id
  const leadgenId = change.leadgen_id
  if (!pageId || !leadgenId) return 'failed'

  const { data: page } = await db
    .from('meta_pages')
    .select('account_id, page_access_token, leads_enabled')
    .eq('page_id', pageId)
    .maybeSingle()
  if (!page) return 'unknown_page'
  if (!page.leads_enabled) return 'disabled'
  const accountId = page.account_id as string

  // Claim (dedupe Meta retries).
  const { data: claim, error: claimErr } = await db
    .from('meta_leads')
    .insert({
      account_id: accountId,
      page_id: pageId,
      leadgen_id: leadgenId,
      form_id: change.form_id ?? null,
      ad_id: change.ad_id ?? null,
      submitted_at: change.created_time ? new Date(change.created_time * 1000).toISOString() : null,
    })
    .select('id')
    .maybeSingle()
  if (claimErr || !claim) return isUniqueViolation(claimErr) ? 'duplicate' : 'failed'
  const leadRowId = claim.id as string
  const fail = async (message: string): Promise<LeadOutcome> => {
    await db.from('meta_leads').update({ status: 'failed', error: message.slice(0, 500) }).eq('id', leadRowId)
    return 'failed'
  }

  try {
    const token = decrypt(page.page_access_token as string)
    const lead = await deps.fetchLead(leadgenId, token)
    const formId = lead.form_id ?? change.form_id ?? null
    const formName = formId ? await deps.fetchFormName(formId, token) : null
    const parsed = parseLeadFields(lead.field_data)

    await db
      .from('meta_leads')
      .update({
        form_id: formId,
        form_name: formName,
        ad_id: lead.ad_id ?? change.ad_id ?? null,
        ad_name: lead.ad_name ?? null,
        full_name: parsed.fullName,
        phone: parsed.phone ?? parsed.rawPhone,
        email: parsed.email,
        answers: parsed.answers,
        submitted_at: lead.created_time ? new Date(lead.created_time).toISOString() : undefined,
      })
      .eq('id', leadRowId)

    if (!parsed.phone) {
      await db.from('meta_leads').update({ status: 'no_phone' }).eq('id', leadRowId)
      return 'no_phone'
    }

    const userId = await resolveAuditUserId(db, accountId)
    let contact: { id: string } | null = await findExistingContact(db, accountId, parsed.phone)
    let created = false
    if (!contact) {
      const { data: inserted, error } = await db
        .from('contacts')
        .insert({
          account_id: accountId,
          user_id: userId,
          phone: parsed.phone,
          name: parsed.fullName,
          email: parsed.email,
        })
        .select('id, phone')
        .maybeSingle()
      if (error && isUniqueViolation(error)) {
        contact = await findExistingContact(db, accountId, parsed.phone)
      } else if (error || !inserted) {
        return fail(error?.message ?? 'contact insert failed')
      } else {
        contact = { id: inserted.id as string }
        created = true
      }
    }
    if (!contact) return fail('contact not found')
    const contactId = contact.id as string
    await db.from('meta_leads').update({ contact_id: contactId, status: 'saved' }).eq('id', leadRowId)

    const { data: settings } = await db
      .from('lead_settings')
      .select('tag_id, welcome_template_name, welcome_template_language, welcome_variables, followup_sequence_id')
      .eq('account_id', accountId)
      .maybeSingle()
    const s = settings as LeadSettingsRow | null

    const context = { vars: { lead_form: formName ?? '', lead_source: 'facebook_lead_ad' } }
    if (created) {
      await runAutomationsForTrigger({ accountId, triggerType: 'new_contact_created', contactId, context })
    }
    const tagId = await ensureTag(db, accountId, userId, s?.tag_id ?? null)
    if (tagId) await addContactTagAndDispatch({ db, accountId, contactId, tagId, context })

    let outcome: LeadOutcome = 'saved'
    if (s?.welcome_template_name) {
      try {
        const conversation = await findOrCreateConversationRow(db, accountId, contactId, userId)
        const vars = Array.isArray(s.welcome_variables) ? (s.welcome_variables as unknown[]).map(String) : []
        await engineSendTemplate({
          accountId,
          userId,
          conversationId: conversation.id,
          contactId,
          templateName: s.welcome_template_name,
          language: s.welcome_template_language || 'en_US',
          params: vars.map((v) =>
            renderLeadVariable(v, {
              name: parsed.fullName,
              firstName: parsed.firstName,
              formName,
              phone: parsed.phone,
            }),
          ),
        })
        outcome = 'messaged'
        await db.from('meta_leads').update({ status: 'messaged' }).eq('id', leadRowId)
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        await db.from('meta_leads').update({ status: 'failed', error: `WhatsApp: ${message}`.slice(0, 500) }).eq('id', leadRowId)
        outcome = 'failed'
      }
    }

    if (s?.followup_sequence_id) {
      await enrollContact({ accountId, sequenceId: s.followup_sequence_id, contactId }).catch(() => undefined)
    } else if (created) {
      await autoEnrollNewContact(accountId, contactId)
    }
    return outcome
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err))
  }
}
