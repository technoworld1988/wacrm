// ============================================================
// Instagram messages in the WCRM inbox (Messenger API for Instagram,
// via the Facebook Page linked to the Instagram professional account).
//
// Inbound: the `instagram` webhook delivers `messaging` events per
// Instagram account. Each sender becomes a contact keyed by their
// Instagram-scoped id (IGSID); their thread is a conversation with
// channel = 'instagram'. Messages the business sends from the Instagram
// app itself arrive as echoes and are stored as outgoing, so the
// thread stays complete.
//
// Outbound: agents reply from the inbox; we post to the Page's
// /messages endpoint with the Page token. Instagram allows replies
// within 24 hours of the customer's last message (same rule as
// WhatsApp's service window), text and image only in this version.
//
// Automations, flows and AI replies stay WhatsApp-only for now.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { resolveAuditUserId } from '@/lib/api/v1/contacts'
import { isUniqueViolation } from '@/lib/contacts/dedupe'
import { decrypt } from '@/lib/whatsapp/encryption'
import { notifyInboundMessage } from '@/lib/push/inbound'
import { graphGet, graphPost } from './graph'

export const INSTAGRAM_REPLY_WINDOW_MS = 24 * 60 * 60 * 1000

export interface InstagramMessagingEvent {
  sender?: { id?: string }
  recipient?: { id?: string }
  timestamp?: number
  message?: {
    mid?: string
    text?: string
    is_echo?: boolean
    is_deleted?: boolean
    is_unsupported?: boolean
    attachments?: { type?: string; payload?: { url?: string } }[]
    reply_to?: { mid?: string; story?: { url?: string } }
  }
}

export interface ParsedInstagramMessage {
  mid: string
  igsid: string // the customer
  echo: boolean
  contentType: 'text' | 'image' | 'video' | 'audio' | 'document'
  text: string | null
  mediaUrl: string | null
  at: string
}

const ATTACHMENT_KINDS: Record<string, ParsedInstagramMessage['contentType']> = {
  image: 'image',
  video: 'video',
  audio: 'audio',
  file: 'document',
  ig_reel: 'video',
  reel: 'video',
  story_mention: 'image',
}

/** Pure: turn one webhook event into what we store (null = ignore). */
export function parseInstagramEvent(igAccountId: string, ev: InstagramMessagingEvent): ParsedInstagramMessage | null {
  const m = ev.message
  if (!m?.mid || m.is_deleted) return null
  const echo = Boolean(m.is_echo) || ev.sender?.id === igAccountId
  const igsid = echo ? ev.recipient?.id : ev.sender?.id
  if (!igsid) return null
  const att = m.attachments?.[0]
  const kind = att?.type ? ATTACHMENT_KINDS[att.type] : undefined
  const text = m.text?.trim() || (m.is_unsupported ? '[Message type not supported by Instagram API]' : null)
  if (!text && !kind) return null
  return {
    mid: m.mid,
    igsid,
    echo,
    contentType: kind && !text ? kind : 'text',
    text: text ?? (att?.type === 'story_mention' ? '[Mentioned you in their story]' : null),
    mediaUrl: kind ? att?.payload?.url ?? null : null,
    at: ev.timestamp ? new Date(ev.timestamp).toISOString() : new Date().toISOString(),
  }
}

/** Is the Instagram reply window still open? */
export function instagramWindowOpen(lastInboundAt: string | null | undefined, now: Date = new Date()): boolean {
  if (!lastInboundAt) return false
  return now.getTime() - new Date(lastInboundAt).getTime() < INSTAGRAM_REPLY_WINDOW_MS
}

async function findOrCreateInstagramContact(
  db: SupabaseClient,
  accountId: string,
  userId: string,
  igsid: string,
  pageToken: string,
): Promise<string | null> {
  const { data: existing } = await db
    .from('contacts')
    .select('id')
    .eq('account_id', accountId)
    .eq('instagram_id', igsid)
    .maybeSingle()
  if (existing) return existing.id as string

  let name: string | null = null
  let username: string | null = null
  try {
    const profile = await graphGet(igsid, pageToken, { fields: 'name,username' })
    name = typeof profile.name === 'string' ? profile.name : null
    username = typeof profile.username === 'string' ? profile.username : null
  } catch {
    // Profile lookup needs the user to have messaged first; fine to skip.
  }
  const { data: created, error } = await db
    .from('contacts')
    .insert({
      account_id: accountId,
      user_id: userId,
      phone: '',
      name: name ?? (username ? `@${username}` : 'Instagram user'),
      instagram_id: igsid,
      instagram_username: username,
    })
    .select('id')
    .maybeSingle()
  if (error && isUniqueViolation(error)) {
    const { data: raced } = await db
      .from('contacts')
      .select('id')
      .eq('account_id', accountId)
      .eq('instagram_id', igsid)
      .maybeSingle()
    return (raced?.id as string | undefined) ?? null
  }
  return (created?.id as string | undefined) ?? null
}

async function findOrCreateInstagramConversation(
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
    .insert({ account_id: accountId, user_id: userId, contact_id: contactId, status: 'open', channel: 'instagram' })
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

export async function handleInstagramMessaging(
  igAccountId: string,
  ev: InstagramMessagingEvent,
  db: SupabaseClient = supabaseAdmin(),
): Promise<'ignored' | 'unknown_account' | 'duplicate' | 'stored'> {
  const parsed = parseInstagramEvent(igAccountId, ev)
  if (!parsed) return 'ignored'

  const { data: page } = await db
    .from('meta_pages')
    .select('account_id, page_access_token, instagram_enabled')
    .eq('instagram_id', igAccountId)
    .maybeSingle()
  if (!page || !page.instagram_enabled) return 'unknown_account'
  const accountId = page.account_id as string

  const { data: dup } = await db.from('messages').select('id').eq('message_id', parsed.mid).maybeSingle()
  if (dup) return 'duplicate'

  const userId = await resolveAuditUserId(db, accountId)
  const token = decrypt(page.page_access_token as string)
  const contactId = await findOrCreateInstagramContact(db, accountId, userId, parsed.igsid, token)
  if (!contactId) return 'ignored'
  const conversation = await findOrCreateInstagramConversation(db, accountId, userId, contactId)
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

export class InstagramSendError extends Error {
  constructor(
    readonly code: 'window_closed' | 'not_connected' | 'unsupported' | 'meta_error',
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'InstagramSendError'
  }
}

/** Send an agent reply on an Instagram conversation. Returns Meta's message id. */
export async function sendInstagramReply(
  // meta_pages has RLS with no policies (it holds Page tokens), so the
  // caller's user-scoped client can never read it. Look the Page up with the
  // service client, scoped by accountId (which the caller already verified).
  pagesDb: SupabaseClient = supabaseAdmin(),
  args: {
    accountId: string
    igsid: string
    lastInboundAt: string | null
    messageType: string
    text?: string | null
    mediaUrl?: string | null
  },
): Promise<string> {
  if (!instagramWindowOpen(args.lastInboundAt)) {
    throw new InstagramSendError(
      'window_closed',
      'Instagram only allows replies within 24 hours of the customer’s last message.',
      422,
    )
  }
  const { data: page } = await pagesDb
    .from('meta_pages')
    .select('page_id, page_access_token')
    .eq('account_id', args.accountId)
    .not('instagram_id', 'is', null)
    .eq('instagram_enabled', true)
    .limit(1)
    .maybeSingle()
  if (!page) throw new InstagramSendError('not_connected', 'Instagram is not connected for this account.', 409)

  let message: Record<string, unknown>
  if (args.messageType === 'text') {
    message = { text: args.text ?? '' }
  } else if (args.messageType === 'image' && args.mediaUrl) {
    message = { attachment: { type: 'image', payload: { url: args.mediaUrl } } }
  } else {
    throw new InstagramSendError('unsupported', 'Instagram replies support text and images only.', 400)
  }
  try {
    const res = await graphPost(`${page.page_id}/messages`, decrypt(page.page_access_token as string), undefined, {
      recipient: { id: args.igsid },
      message,
    })
    return String(res.message_id ?? '')
  } catch (err) {
    throw new InstagramSendError('meta_error', err instanceof Error ? err.message : String(err), 502)
  }
}
