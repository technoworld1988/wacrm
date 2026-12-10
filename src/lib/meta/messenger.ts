// ============================================================
// Facebook Messenger in the WCRM inbox (Messenger Platform, via the
// connected Facebook Page).
//
// Inbound: the `page` webhook delivers `messaging` events per Page. Each
// sender becomes a contact keyed by their Page-scoped id (PSID); their
// thread is a conversation with channel = 'messenger'. Messages the
// business sends from Facebook itself (Page inbox, Business Suite) arrive
// as echoes and are stored as outgoing.
//
// Outbound: agents reply from the inbox; we post to the Page's /messages
// endpoint with the Page token and messaging_type RESPONSE. Messenger
// allows standard replies within 24 hours of the customer's last message.
//
// Needs the pages_messaging permission and the Page subscribed to the
// `messages` webhook field. Automations, flows and AI replies stay
// WhatsApp-only for now.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { resolveAuditUserId } from '@/lib/api/v1/contacts'
import { isUniqueViolation } from '@/lib/contacts/dedupe'
import { decrypt } from '@/lib/whatsapp/encryption'
import { notifyInboundMessage } from '@/lib/push/inbound'
import { graphGet, graphPost } from './graph'
import {
  instagramWindowOpen,
  parseInstagramEvent,
  type InstagramMessagingEvent,
  type ParsedInstagramMessage,
} from './instagram'

export type MessengerMessagingEvent = InstagramMessagingEvent & {
  message?: InstagramMessagingEvent['message'] & { quick_reply?: { payload?: string } }
  postback?: { title?: string; payload?: string; mid?: string }
  read?: unknown
  delivery?: unknown
}

export interface ParsedMessengerMessage extends Omit<ParsedInstagramMessage, 'igsid'> {
  psid: string // the customer
}

/** Pure: turn one Page messaging event into what we store (null = ignore). */
export function parseMessengerEvent(pageId: string, ev: MessengerMessagingEvent): ParsedMessengerMessage | null {
  // A tapped button arrives as a postback, not a message: store its title.
  if (!ev.message && ev.postback?.title && ev.sender?.id && ev.sender.id !== pageId) {
    return {
      mid: ev.postback.mid ?? `postback.${ev.sender.id}.${ev.timestamp ?? Date.now()}`,
      psid: ev.sender.id,
      echo: false,
      contentType: 'text',
      text: ev.postback.title,
      mediaUrl: null,
      at: ev.timestamp ? new Date(ev.timestamp).toISOString() : new Date().toISOString(),
    }
  }
  const p = parseInstagramEvent(pageId, ev)
  if (!p) return null
  const text =
    p.text === '[Message type not supported by Instagram API]' ? '[Message type not supported by Messenger API]' : p.text
  return { mid: p.mid, psid: p.igsid, echo: p.echo, contentType: p.contentType, text, mediaUrl: p.mediaUrl, at: p.at }
}

/** Messenger's standard reply window is 24 hours, same rule as Instagram. */
export const messengerWindowOpen = instagramWindowOpen

async function findOrCreateMessengerContact(
  db: SupabaseClient,
  accountId: string,
  userId: string,
  psid: string,
  pageToken: string,
): Promise<string | null> {
  const { data: existing } = await db
    .from('contacts')
    .select('id')
    .eq('account_id', accountId)
    .eq('messenger_psid', psid)
    .maybeSingle()
  if (existing) return existing.id as string

  let name: string | null = null
  try {
    const profile = await graphGet(psid, pageToken, { fields: 'first_name,last_name' })
    const first = typeof profile.first_name === 'string' ? profile.first_name : ''
    const last = typeof profile.last_name === 'string' ? profile.last_name : ''
    name = `${first} ${last}`.trim() || null
  } catch {
    // Profile access can be limited (Business Asset User Profile Access); fine to skip.
  }
  const { data: created, error } = await db
    .from('contacts')
    .insert({ account_id: accountId, user_id: userId, phone: '', name: name ?? 'Messenger user', messenger_psid: psid })
    .select('id')
    .maybeSingle()
  if (error && isUniqueViolation(error)) {
    const { data: raced } = await db
      .from('contacts')
      .select('id')
      .eq('account_id', accountId)
      .eq('messenger_psid', psid)
      .maybeSingle()
    return (raced?.id as string | undefined) ?? null
  }
  return (created?.id as string | undefined) ?? null
}

async function findOrCreateMessengerConversation(
  db: SupabaseClient,
  accountId: string,
  userId: string,
  contactId: string,
): Promise<{ id: string; unread_count: number | null } | null> {
  const { data: existing } = await db
    .from('conversations')
    .select('id, unread_count')
    .eq('account_id', accountId)
    .eq('contact_id', contactId)
    .maybeSingle()
  if (existing) return existing as { id: string; unread_count: number | null }
  const { data: created, error } = await db
    .from('conversations')
    .insert({ account_id: accountId, user_id: userId, contact_id: contactId, status: 'open', channel: 'messenger' })
    .select('id, unread_count')
    .maybeSingle()
  if (error && isUniqueViolation(error)) {
    const { data: raced } = await db
      .from('conversations')
      .select('id, unread_count')
      .eq('account_id', accountId)
      .eq('contact_id', contactId)
      .maybeSingle()
    return (raced as { id: string; unread_count: number | null } | null) ?? null
  }
  return (created as { id: string; unread_count: number | null } | null) ?? null
}

export async function handleMessengerMessaging(
  pageId: string,
  ev: MessengerMessagingEvent,
  db: SupabaseClient = supabaseAdmin(),
): Promise<'ignored' | 'unknown_page' | 'duplicate' | 'stored'> {
  const parsed = parseMessengerEvent(pageId, ev)
  if (!parsed) return 'ignored'

  const { data: page } = await db
    .from('meta_pages')
    .select('account_id, page_access_token, messenger_enabled')
    .eq('page_id', pageId)
    .maybeSingle()
  if (!page || !page.messenger_enabled) return 'unknown_page'
  const accountId = page.account_id as string

  const { data: dup } = await db.from('messages').select('id').eq('message_id', parsed.mid).maybeSingle()
  if (dup) return 'duplicate'

  const userId = await resolveAuditUserId(db, accountId)
  const token = decrypt(page.page_access_token as string)
  const contactId = await findOrCreateMessengerContact(db, accountId, userId, parsed.psid, token)
  if (!contactId) return 'ignored'
  const conversation = await findOrCreateMessengerConversation(db, accountId, userId, contactId)
  if (!conversation) return 'ignored'

  const { data: inserted } = await db
    .from('messages')
    .insert({
      conversation_id: conversation.id,
      sender_type: parsed.echo ? 'agent' : 'customer',
      content_type: parsed.contentType,
      content_text: parsed.text,
      media_url: parsed.mediaUrl,
      message_id: parsed.mid,
      status: parsed.echo ? 'sent' : 'delivered',
      created_at: parsed.at,
    })
    .select('id')
    .maybeSingle()

  const preview = parsed.text ?? `[${parsed.contentType}]`
  const patch: Record<string, unknown> = {
    last_message_text: preview,
    last_message_at: parsed.at,
    updated_at: new Date().toISOString(),
  }
  if (!parsed.echo) {
    patch.last_inbound_at = parsed.at
    patch.unread_count = (conversation.unread_count ?? 0) + 1
    patch.status = 'open'
  }
  await db.from('conversations').update(patch).eq('id', conversation.id)

  if (!parsed.echo && inserted) {
    await notifyInboundMessage(db, {
      accountId,
      conversationId: conversation.id,
      contactId,
      messageId: inserted.id as string,
      contentType: parsed.contentType,
      contentText: parsed.text,
    })
  }
  return 'stored'
}

export class MessengerSendError extends Error {
  constructor(
    readonly code: 'window_closed' | 'not_connected' | 'unsupported' | 'meta_error',
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'MessengerSendError'
  }
}

/** Send an agent reply on a Messenger conversation. Returns Meta's message id. */
export async function sendMessengerReply(
  // meta_pages has RLS with no policies (Page tokens), so always use the
  // service client, scoped by the caller-verified accountId.
  pagesDb: SupabaseClient = supabaseAdmin(),
  args: {
    accountId: string
    psid: string
    lastInboundAt: string | null
    messageType: string
    text?: string | null
    mediaUrl?: string | null
  },
): Promise<string> {
  if (!messengerWindowOpen(args.lastInboundAt)) {
    throw new MessengerSendError(
      'window_closed',
      'Messenger only allows replies within 24 hours of the customer’s last message.',
      422,
    )
  }
  const { data: page } = await pagesDb
    .from('meta_pages')
    .select('page_id, page_access_token')
    .eq('account_id', args.accountId)
    .eq('messenger_enabled', true)
    .limit(1)
    .maybeSingle()
  if (!page) throw new MessengerSendError('not_connected', 'Messenger is not connected for this account.', 409)

  let message: Record<string, unknown>
  if (args.messageType === 'text') {
    message = { text: args.text ?? '' }
  } else if (args.messageType === 'image' && args.mediaUrl) {
    message = { attachment: { type: 'image', payload: { url: args.mediaUrl, is_reusable: false } } }
  } else {
    throw new MessengerSendError('unsupported', 'Messenger replies support text and images only.', 400)
  }
  try {
    const res = await graphPost(`${page.page_id}/messages`, decrypt(page.page_access_token as string), undefined, {
      recipient: { id: args.psid },
      messaging_type: 'RESPONSE',
      message,
    })
    return String(res.message_id ?? '')
  } catch (err) {
    throw new MessengerSendError('meta_error', err instanceof Error ? err.message : String(err), 502)
  }
}
