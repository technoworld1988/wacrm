/**
 * Embedded Signup session events (browser-safe: no Node imports).
 * The popup posts these to the page that opened it.
 */

export type EmbeddedSignupFinish = {
  kind: 'finish'
  wabaId: string
  phoneNumberId: string | null
  businessId: string | null
  /** True when the customer onboarded an existing WhatsApp Business app number. */
  coexistence: boolean
}
export type EmbeddedSignupCancel = { kind: 'cancel'; step: string | null }
export type EmbeddedSignupError = {
  kind: 'error'
  message: string | null
  code: string | null
  sessionId: string | null
}
export type EmbeddedSignupEvent =
  | EmbeddedSignupFinish
  | EmbeddedSignupCancel
  | EmbeddedSignupError

const DIGITS = /^\d{1,32}$/

function str(v: unknown): string | null {
  if (typeof v === 'string' && v.trim()) return v.trim()
  if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  return null
}

/**
 * Parse Meta's `message` event payload (string or object). Returns null
 * for anything that isn't an Embedded Signup event — the page receives
 * many unrelated postMessages.
 */
export function parseEmbeddedSignupEvent(raw: unknown): EmbeddedSignupEvent | null {
  let obj: unknown = raw
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw)
    } catch {
      return null
    }
  }
  if (!obj || typeof obj !== 'object') return null
  const o = obj as Record<string, unknown>
  if (o.type !== 'WA_EMBEDDED_SIGNUP') return null
  const event = typeof o.event === 'string' ? o.event : ''
  const data = (o.data && typeof o.data === 'object' ? o.data : {}) as Record<string, unknown>

  if (event === 'CANCEL') {
    return { kind: 'cancel', step: str(data.current_step) }
  }
  if (event === 'ERROR') {
    return {
      kind: 'error',
      message: str(data.error_message),
      code: str(data.error_code),
      sessionId: str(data.session_id),
    }
  }
  if (event.startsWith('FINISH')) {
    const wabaId = str(data.waba_id)
    if (!wabaId || !DIGITS.test(wabaId)) return null
    const phone = str(data.phone_number_id)
    const business = str(data.business_id)
    return {
      kind: 'finish',
      wabaId,
      phoneNumberId: phone && DIGITS.test(phone) ? phone : null,
      businessId: business && DIGITS.test(business) ? business : null,
      coexistence: event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING',
    }
  }
  return null
}

