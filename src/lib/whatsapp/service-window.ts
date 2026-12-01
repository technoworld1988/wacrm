/**
 * WhatsApp's 24-hour customer service window.
 *
 * A business may send free-form messages (text, media, buttons, lists)
 * only within 24 hours of the customer's last message. After that only
 * approved templates are delivered. Meta usually ACCEPTS a free-form send
 * outside the window and fails it a few seconds later (error 131047) —
 * so an automation would log "sent" while the customer gets nothing.
 *
 * The engines call `checkServiceWindow` before any free-form send. When
 * the window is closed they don't call Meta at all: the message is saved
 * in the chat as failed with the same error code Meta would have used,
 * so the inbox shows it (with "Resend as template"), and the step fails
 * with a clear reason — or the automation sends its fallback template.
 *
 * `conversations.last_inbound_at` is kept up to date by a trigger on
 * customer messages (migration 059).
 */

import type { SupabaseClient } from '@supabase/supabase-js'

/** Meta's "re-engagement message" error — outside the 24h window. */
export const WINDOW_CLOSED_ERROR_CODE = 131047

const WINDOW_MS = 24 * 60 * 60 * 1000
/** Stop a little early: Meta measures from its own clock. */
const SAFETY_MS = 2 * 60 * 1000

export function isServiceWindowOpen(lastInboundAt: string | null | undefined, now = Date.now()): boolean {
  if (!lastInboundAt) return false
  const t = Date.parse(lastInboundAt)
  if (!Number.isFinite(t)) return false
  return now - t < WINDOW_MS - SAFETY_MS
}

export class WindowClosedError extends Error {
  readonly code = WINDOW_CLOSED_ERROR_CODE
  constructor(message = 'The 24-hour reply window has closed. Only an approved template can be sent now.') {
    super(message)
    this.name = 'WindowClosedError'
  }
}

export function isWindowClosedError(err: unknown): err is WindowClosedError {
  return err instanceof WindowClosedError || (err as { name?: string })?.name === 'WindowClosedError'
}

/**
 * True when the window is open, false when it is closed. A failed lookup
 * returns true (fail-open): Meta still enforces the rule and the status
 * webhook marks the message failed, which is today's behaviour.
 */
export async function checkServiceWindow(
  db: SupabaseClient,
  conversationId: string,
  now = Date.now(),
): Promise<boolean> {
  try {
    const { data, error } = await db
      .from('conversations')
      .select('last_inbound_at')
      .eq('id', conversationId)
      .maybeSingle()
    if (error || !data) return true
    return isServiceWindowOpen((data as { last_inbound_at?: string | null }).last_inbound_at ?? null, now)
  } catch {
    return true
  }
}

/**
 * Save the message the engine meant to send as a failed bubble, so the
 * team sees it in the chat and can resend it as a template. Best-effort.
 */
export async function recordWindowClosedMessage(
  db: SupabaseClient,
  args: {
    conversationId: string
    senderType: 'bot' | 'agent'
    contentType: string
    contentText: string | null
    aiGenerated?: boolean
  },
): Promise<void> {
  try {
    await db.from('messages').insert({
      conversation_id: args.conversationId,
      sender_type: args.senderType,
      content_type: args.contentType,
      content_text: args.contentText,
      status: 'failed',
      error_code: WINDOW_CLOSED_ERROR_CODE,
      error_title: 'Not sent: 24-hour reply window closed',
      error_details: 'The customer has not messaged in the last 24 hours. Send an approved template instead.',
      ...(args.aiGenerated ? { ai_generated: true } : {}),
    })
  } catch (err) {
    console.error('[service-window] could not record failed message:', err)
  }
}

/**
 * Check the window; when closed, record the failed bubble and throw
 * WindowClosedError. One call per free-form send path.
 */
export async function assertServiceWindowOpen(
  db: SupabaseClient,
  args: {
    conversationId: string
    senderType: 'bot' | 'agent'
    contentType: string
    contentText: string | null
    aiGenerated?: boolean
  },
): Promise<void> {
  if (await checkServiceWindow(db, args.conversationId)) return
  await recordWindowClosedMessage(db, args)
  throw new WindowClosedError()
}
