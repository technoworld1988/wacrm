/**
 * Coexistence webhooks — a business that keeps using the WhatsApp
 * Business phone app on the same number it connected to WCRM.
 *
 * Meta sends four extra webhook fields for these numbers:
 *
 *   smb_message_echoes  a message the business sent FROM THE PHONE APP
 *                       → saved as an outgoing message, so the WCRM inbox
 *                         shows the whole conversation.
 *   history             up to 180 days of past chats, sent once after
 *                       onboarding in chunks (can be thousands of messages)
 *                       → bulk-saved with their original times; no unread
 *                         counts, no automations, no notifications.
 *                       Also carries `messages[]` follow-ups that describe
 *                       media sent in the last 14 days.
 *   smb_app_state_sync  the phone's WhatsApp contacts (add / edit / remove)
 *                       → added to Contacts; removals never delete CRM data.
 *   account_update      lifecycle events; PARTNER_REMOVED /
 *                       ACCOUNT_OFFBOARDED mean the business disconnected
 *                       → mark the connection disconnected with a reason.
 *
 * None of these fields were handled before, so this module only ADDS
 * behaviour — existing message/status handling is untouched.
 *
 * Payload shapes: Meta docs "Onboard WhatsApp Business app users"
 * (updated Nov 14, 2026).
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import { normalizePhone } from './phone-utils'
import { isBusinessScopedUserId } from './wa-identity'
import { findExistingContact } from '@/lib/contacts/dedupe'

export const COEXISTENCE_FIELDS = new Set([
  'smb_message_echoes',
  'history',
  'smb_app_state_sync',
  'account_update',
])

export function isCoexistenceField(field: string | undefined): boolean {
  return !!field && COEXISTENCE_FIELDS.has(field)
}

// ------------------------------------------------------------------
// Message content (shared by echoes + history)
// ------------------------------------------------------------------

type RawMessage = {
  from?: string
  to?: string
  to_user_id?: string
  from_user_id?: string
  id?: string
  timestamp?: string
  type?: string
  history_context?: { status?: string }
  [key: string]: unknown
}

const CONTENT_TYPES = new Set([
  'text', 'image', 'document', 'audio', 'video', 'location', 'template', 'interactive',
])

export interface StoredContent {
  contentType: string
  contentText: string
}

/**
 * Turn a WhatsApp message object into what the inbox stores. Media is
 * not downloaded for echoes/history (no media mirror for these yet) —
 * the caption or a short label is shown instead.
 */
export function describeMessage(m: RawMessage): StoredContent {
  const type = typeof m.type === 'string' ? m.type : 'text'
  const body = (m[type] ?? {}) as Record<string, unknown>
  const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '')

  let text = ''
  switch (type) {
    case 'text':
      text = s(body.body)
      break
    case 'image':
    case 'video':
    case 'document':
      text = s(body.caption) || s(body.filename) || `[${type}]`
      break
    case 'audio':
      text = '[voice message]'
      break
    case 'sticker':
      text = '[sticker]'
      break
    case 'location':
      text = s(body.name) || s(body.address) || '[location]'
      break
    case 'contacts':
      text = '[contact card]'
      break
    case 'media_placeholder':
      text = '[media]'
      break
    case 'reaction':
      text = s(body.emoji) ? `Reacted ${s(body.emoji)}` : '[reaction]'
      break
    case 'interactive': {
      const reply = (body.button_reply ?? body.list_reply ?? {}) as Record<string, unknown>
      text = s(reply.title) || '[interactive]'
      break
    }
    default:
      text = `[${type}]`
  }

  const contentType = CONTENT_TYPES.has(type)
    ? type
    : type === 'sticker'
      ? 'image'
      : 'text'
  return { contentType, contentText: text }
}

/** Meta history status → messages.status CHECK values. */
export function mapHistoryStatus(status: string | undefined, fromBusiness: boolean): string {
  if (!fromBusiness) return 'delivered'
  switch (status) {
    case 'read':
    case 'played':
      return 'read'
    case 'delivered':
      return 'delivered'
    case 'error':
      return 'failed'
    default:
      return 'sent'
  }
}

function tsToIso(ts: unknown): string {
  const n = typeof ts === 'string' ? parseInt(ts, 10) : typeof ts === 'number' ? ts : NaN
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : new Date().toISOString()
}

// ------------------------------------------------------------------
// Account / contact / conversation resolution
// ------------------------------------------------------------------

export interface ConfigRow {
  id?: string
  account_id: string
  user_id: string
  phone_number_id: string
}

async function configForPhone(db: SupabaseClient, phoneNumberId: string | undefined) {
  if (!phoneNumberId) return null
  const { data, error } = await db
    .from('whatsapp_config')
    .select('id, account_id, user_id, phone_number_id')
    .eq('phone_number_id', phoneNumberId)
  if (error || !data || data.length !== 1) {
    if (error) console.error('[coexistence] config lookup failed:', error.message)
    return null
  }
  return data[0] as ConfigRow
}

type Person = { phone: string; waUserId: string | null; name: string }

function person(phoneRaw: unknown, bsuid: unknown, name: unknown): Person {
  const phone = typeof phoneRaw === 'string' ? normalizePhone(phoneRaw) : ''
  const id = typeof bsuid === 'string' && isBusinessScopedUserId(bsuid) ? bsuid.trim() : null
  return { phone, waUserId: id, name: typeof name === 'string' ? name.trim() : '' }
}

async function findOrCreateContact(
  db: SupabaseClient,
  cfg: ConfigRow,
  p: Person,
): Promise<{ id: string; name: string | null } | null> {
  if (!p.phone && !p.waUserId) return null

  if (p.waUserId) {
    const { data } = await db
      .from('contacts')
      .select('id, name')
      .eq('account_id', cfg.account_id)
      .eq('wa_user_id', p.waUserId)
      .maybeSingle()
    if (data) return data
  }
  if (p.phone) {
    const existing = await findExistingContact(db, cfg.account_id, p.phone)
    if (existing) return { id: String(existing.id), name: (existing.name as string | null) ?? null }
  }

  const { data: created, error } = await db
    .from('contacts')
    .insert({
      account_id: cfg.account_id,
      user_id: cfg.user_id,
      phone: p.phone,
      name: p.name || p.phone || p.waUserId || '',
      wa_user_id: p.waUserId,
    })
    .select('id, name')
    .single()
  if (!error && created) return created

  // Lost a race with a concurrent webhook — re-read.
  if (p.phone) {
    const existing = await findExistingContact(db, cfg.account_id, p.phone)
    if (existing) return { id: String(existing.id), name: (existing.name as string | null) ?? null }
  }
  console.error('[coexistence] contact create failed:', error?.message)
  return null
}

async function findOrCreateConversation(
  db: SupabaseClient,
  cfg: ConfigRow,
  contactId: string,
): Promise<{ id: string; last_message_at: string | null } | null> {
  const find = () =>
    db
      .from('conversations')
      .select('id, last_message_at')
      .eq('account_id', cfg.account_id)
      .eq('contact_id', contactId)
      .order('created_at', { ascending: true })
      .limit(1)
  const { data } = await find()
  if (data && data.length) return data[0]
  const { data: created, error } = await db
    .from('conversations')
    // New chat from the phone app / history: it belongs to this number (073).
    .insert({
      account_id: cfg.account_id,
      user_id: cfg.user_id,
      contact_id: contactId,
      ...(cfg.id ? { whatsapp_config_id: cfg.id } : {}),
    })
    .select('id, last_message_at')
    .single()
  if (!error && created) return created
  const { data: raced } = await find()
  if (raced && raced.length) return raced[0]
  console.error('[coexistence] conversation create failed:', error?.message)
  return null
}

/**
 * Move the conversation's "last message" forward only — history arrives
 * out of order and must never make a chat look older than it is.
 */
async function bumpLastMessage(
  db: SupabaseClient,
  conv: { id: string; last_message_at: string | null },
  atIso: string,
  text: string,
) {
  if (conv.last_message_at && conv.last_message_at >= atIso) return
  await db
    .from('conversations')
    .update({ last_message_at: atIso, last_message_text: text, updated_at: new Date().toISOString() })
    .eq('id', conv.id)
    .or(`last_message_at.is.null,last_message_at.lt.${atIso}`)
  conv.last_message_at = atIso
}

// ------------------------------------------------------------------
// Handlers
// ------------------------------------------------------------------

type Value = Record<string, unknown> & {
  metadata?: { phone_number_id?: string; display_phone_number?: string }
}

export interface CoexistenceResult {
  field: string
  saved: number
  skipped: number
  note?: string
}

/** smb_message_echoes — messages the business sent from the phone app. */
export async function handleMessageEchoes(db: SupabaseClient, value: Value): Promise<CoexistenceResult> {
  const out: CoexistenceResult = { field: 'smb_message_echoes', saved: 0, skipped: 0 }
  const cfg = await configForPhone(db, value.metadata?.phone_number_id)
  const echoes = Array.isArray(value.message_echoes) ? (value.message_echoes as RawMessage[]) : []
  if (!cfg) {
    out.skipped = echoes.length
    out.note = 'no config for phone number'
    return out
  }
  const contacts = Array.isArray(value.contacts) ? (value.contacts as Array<Record<string, unknown>>) : []

  for (const m of echoes) {
    if (!m.id) {
      out.skipped++
      continue
    }
    const c = contacts.find((x) => x.wa_id === m.to) ?? contacts[0] ?? {}
    const profile = (c.profile ?? {}) as Record<string, unknown>
    const p = person(m.to ?? c.wa_id, m.to_user_id ?? c.user_id, profile.name)
    const contact = await findOrCreateContact(db, cfg, p)
    if (!contact) {
      out.skipped++
      continue
    }
    const conv = await findOrCreateConversation(db, cfg, contact.id)
    if (!conv) {
      out.skipped++
      continue
    }
    const { contentType, contentText } = describeMessage(m)
    const at = tsToIso(m.timestamp)
    const { data, error } = await db
      .from('messages')
      .upsert(
        {
          conversation_id: conv.id,
          sender_type: 'agent',
          sender_id: null,
          content_type: contentType,
          content_text: contentText,
          message_id: m.id,
          status: 'sent',
          created_at: at,
        },
        { onConflict: 'conversation_id,message_id', ignoreDuplicates: true },
      )
      .select('id')
    if (error) {
      console.error('[coexistence] echo insert failed:', error.message)
      out.skipped++
      continue
    }
    if (data && data.length) {
      out.saved++
      await bumpLastMessage(db, conv, at, contentText)
    }
  }
  return out
}

/** history — one-time import of past chats (and media follow-ups). */
export async function handleHistory(db: SupabaseClient, value: Value): Promise<CoexistenceResult> {
  const out: CoexistenceResult = { field: 'history', saved: 0, skipped: 0 }
  const cfg = await configForPhone(db, value.metadata?.phone_number_id)
  if (!cfg) {
    out.note = 'no config for phone number'
    return out
  }
  const businessPhone = normalizePhone(value.metadata?.display_phone_number ?? '')

  // Media follow-up: describes a media message already imported as
  // "[media]" — fill in its type and caption.
  if (Array.isArray(value.messages)) {
    for (const m of value.messages as RawMessage[]) {
      if (!m.id) continue
      const { contentType, contentText } = describeMessage(m)
      const { error } = await db
        .from('messages')
        .update({ content_type: contentType, content_text: contentText })
        .eq('message_id', m.id)
        .eq('content_text', '[media]')
      if (error) out.skipped++
      else out.saved++
    }
    return out
  }

  const chunks = Array.isArray(value.history) ? (value.history as Array<Record<string, unknown>>) : []
  for (const chunk of chunks) {
    const errors = Array.isArray(chunk.errors) ? (chunk.errors as Array<Record<string, unknown>>) : []
    if (errors.some((e) => e.code === 2593109)) {
      out.note = 'business declined chat history sharing'
      continue
    }
    const threads = Array.isArray(chunk.threads) ? (chunk.threads as Array<Record<string, unknown>>) : []
    for (const th of threads) {
      const ctx = (th.context ?? {}) as Record<string, unknown>
      const p = person(th.id ?? ctx.wa_id, ctx.user_id, ctx.username)
      const msgs = Array.isArray(th.messages) ? (th.messages as RawMessage[]) : []
      const contact = await findOrCreateContact(db, cfg, p)
      const conv = contact ? await findOrCreateConversation(db, cfg, contact.id) : null
      if (!conv) {
        out.skipped += msgs.length
        continue
      }

      let latest: { at: string; text: string } | null = null
      const rows = msgs
        .filter((m) => typeof m.id === 'string')
        .map((m) => {
          // A message is the business's when `to` is set (echo) or
          // `from` is the business number / not the customer.
          const fromBusiness =
            !!m.to ||
            (businessPhone ? normalizePhone(m.from ?? '') === businessPhone : false) ||
            (!!p.phone && !!m.from && normalizePhone(m.from) !== p.phone)
          const { contentType, contentText } = describeMessage(m)
          const at = tsToIso(m.timestamp)
          if (!latest || at > latest.at) latest = { at, text: contentText }
          return {
            conversation_id: conv.id,
            sender_type: fromBusiness ? 'agent' : 'customer',
            sender_id: null,
            content_type: contentType,
            content_text: contentText,
            message_id: m.id as string,
            status: mapHistoryStatus(m.history_context?.status, fromBusiness),
            created_at: at,
          }
        })
      out.skipped += msgs.length - rows.length

      // Bulk insert in slices; replays are ignored by the unique index.
      for (let i = 0; i < rows.length; i += 500) {
        const slice = rows.slice(i, i + 500)
        const { error } = await db
          .from('messages')
          .upsert(slice, { onConflict: 'conversation_id,message_id', ignoreDuplicates: true })
        if (error) {
          console.error('[coexistence] history insert failed:', error.message)
          out.skipped += slice.length
        } else {
          out.saved += slice.length
        }
      }
      const last = latest as { at: string; text: string } | null
      if (last) await bumpLastMessage(db, conv, last.at, last.text)
    }
  }
  return out
}

/** smb_app_state_sync — contacts from the business's phone. */
export async function handleContactSync(db: SupabaseClient, value: Value): Promise<CoexistenceResult> {
  const out: CoexistenceResult = { field: 'smb_app_state_sync', saved: 0, skipped: 0 }
  const cfg = await configForPhone(db, value.metadata?.phone_number_id)
  const items = Array.isArray(value.state_sync) ? (value.state_sync as Array<Record<string, unknown>>) : []
  if (!cfg) {
    out.skipped = items.length
    out.note = 'no config for phone number'
    return out
  }
  for (const item of items) {
    // Removing a contact on the phone must never delete CRM data.
    if (item.type !== 'contact' || item.action !== 'add') {
      out.skipped++
      continue
    }
    const c = (item.contact ?? {}) as Record<string, unknown>
    const name = (typeof c.full_name === 'string' && c.full_name.trim()) || c.first_name
    const p = person(c.phone_number, c.user_id, name)
    const found = await findOrCreateContact(db, cfg, p)
    if (!found) {
      out.skipped++
      continue
    }
    // Fill in a real name only where WCRM has just a number.
    if (p.name && (!found.name || normalizePhone(found.name) === p.phone)) {
      await db.from('contacts').update({ name: p.name, updated_at: new Date().toISOString() }).eq('id', found.id)
    }
    out.saved++
  }
  return out
}

/** account_update — the business disconnected (from the phone app or by Meta). */
export async function handleAccountUpdate(
  db: SupabaseClient,
  value: Value,
  entryId: string | undefined,
): Promise<CoexistenceResult> {
  const out: CoexistenceResult = { field: 'account_update', saved: 0, skipped: 0 }
  const event = typeof value.event === 'string' ? value.event : ''
  if (event !== 'PARTNER_REMOVED' && event !== 'ACCOUNT_OFFBOARDED') {
    out.note = `ignored ${event || 'event'}`
    return out
  }
  const info = (value.waba_info ?? {}) as Record<string, unknown>
  // PARTNER_REMOVED carries waba_info.waba_id; ACCOUNT_OFFBOARDED uses entry.id.
  const wabaId = typeof info.waba_id === 'string' ? info.waba_id : entryId
  if (!wabaId) {
    out.skipped = 1
    return out
  }
  const disc = (value.disconnection_info ?? {}) as Record<string, unknown>
  const reason = typeof disc.reason === 'string' ? disc.reason : event
  const { data, error } = await db
    .from('whatsapp_config')
    .update({
      status: 'disconnected',
      last_registration_error: `WhatsApp was disconnected (${reason}). Connect WhatsApp again from Settings.`,
      updated_at: new Date().toISOString(),
    })
    .eq('waba_id', wabaId)
    .select('id')
  if (error) {
    console.error('[coexistence] account_update failed:', error.message)
    out.skipped = 1
  } else {
    out.saved = data?.length ?? 0
  }
  return out
}

/** Route one webhook change to the right handler. Never throws. */
export async function handleCoexistenceChange(
  db: SupabaseClient,
  change: { field?: string; value?: unknown },
  entryId: string | undefined,
): Promise<CoexistenceResult | null> {
  const value = (change.value ?? {}) as Value
  try {
    switch (change.field) {
      case 'smb_message_echoes':
        return await handleMessageEchoes(db, value)
      case 'history':
        return await handleHistory(db, value)
      case 'smb_app_state_sync':
        return await handleContactSync(db, value)
      case 'account_update':
        return await handleAccountUpdate(db, value, entryId)
      default:
        return null
    }
  } catch (err) {
    console.error(`[coexistence] ${change.field} handler failed:`, err)
    return { field: change.field ?? '', saved: 0, skipped: 0, note: 'error' }
  }
}
