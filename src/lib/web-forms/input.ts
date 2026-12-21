// ============================================================
// Website form submissions: reading and checking what a visitor sent.
// Pure (tested). Works for JSON (hosted form / fetch) and plain HTML
// form posts (application/x-www-form-urlencoded).
// ============================================================

export const HONEYPOT_FIELD = 'company_website'
export const STARTED_FIELD = '_started'
/** A human takes longer than this to fill a form. */
export const MIN_FILL_MS = 2500

const MAX_FIELDS = 20
const MAX_VALUE = 1000

export interface CleanSubmission {
  name: string | null
  phone: string | null
  email: string | null
  message: string | null
  /** Any other fields the client's own HTML form sent (city, budget…). */
  extra: Record<string, string>
  pageUrl: string | null
  /** Where to send a plain HTML form after submitting (same-site only checked by caller). */
  redirect: string | null
}

export type SubmissionCheck =
  | { ok: true; value: CleanSubmission }
  | { ok: false; reason: 'spam' | 'too_fast' | 'empty' | 'bad_email' | 'missing_contact' }

const NAME_KEYS = ['name', 'full_name', 'your_name']
const PHONE_KEYS = ['phone', 'phone_number', 'mobile', 'whatsapp', 'whatsapp_number']
const EMAIL_KEYS = ['email', 'your_email']
const MESSAGE_KEYS = ['message', 'enquiry', 'inquiry', 'comments', 'requirement']
const RESERVED = new Set([HONEYPOT_FIELD, STARTED_FIELD, 'page_url', 'redirect', ...NAME_KEYS, ...PHONE_KEYS, ...EMAIL_KEYS, ...MESSAGE_KEYS])

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,24}$/

const clean = (v: unknown, max = MAX_VALUE): string | null => {
  if (typeof v !== 'string') return null
  // Drop control characters, collapse whitespace.
  const s = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim()
  return s ? s.slice(0, max) : null
}

const pick = (raw: Record<string, unknown>, keys: string[], max?: number): string | null => {
  for (const k of keys) {
    const v = clean(raw[k], max)
    if (v) return v
  }
  return null
}

/** Turn a FormData / JSON body into a plain string map (first value wins). */
export function toFieldMap(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object') return {}
  if (typeof (input as FormData).entries === 'function' && typeof (input as FormData).get === 'function') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of (input as FormData).entries()) if (!(k in out) && typeof v === 'string') out[k] = v
    return out
  }
  return input as Record<string, unknown>
}

export function checkSubmission(raw: Record<string, unknown>, now = Date.now()): SubmissionCheck {
  // Bots fill every field, including the hidden one.
  if (clean(raw[HONEYPOT_FIELD])) return { ok: false, reason: 'spam' }
  const started = Number(raw[STARTED_FIELD])
  if (Number.isFinite(started) && started > 0 && now - started < MIN_FILL_MS) return { ok: false, reason: 'too_fast' }

  const name = pick(raw, NAME_KEYS, 120)
  const phoneRaw = pick(raw, PHONE_KEYS, 40)
  const email = pick(raw, EMAIL_KEYS, 254)
  const message = pick(raw, MESSAGE_KEYS, 2000)
  if (!name && !phoneRaw && !email && !message) return { ok: false, reason: 'empty' }
  if (email && !EMAIL.test(email)) return { ok: false, reason: 'bad_email' }
  if (!phoneRaw && !email) return { ok: false, reason: 'missing_contact' }

  const extra: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw)) {
    if (RESERVED.has(k) || k.startsWith('_') || !/^[\w\- ?]{1,60}$/.test(k)) continue
    const val = clean(v)
    if (val) extra[k] = val
    if (Object.keys(extra).length >= MAX_FIELDS) break
  }

  const pageUrl = clean(raw.page_url, 500)
  const redirect = clean(raw.redirect, 500)
  return {
    ok: true,
    value: {
      name,
      phone: phoneRaw,
      email: email?.toLowerCase() ?? null,
      message,
      extra,
      pageUrl: pageUrl && /^https?:\/\//i.test(pageUrl) ? pageUrl : null,
      redirect: redirect && /^https:\/\//i.test(redirect) ? redirect : null,
    },
  }
}

/** The submission as Facebook-lead-style answers, so the lead helpers can be reused. */
export function toLeadFieldData(s: CleanSubmission): { name: string; values: string[] }[] {
  const out: { name: string; values: string[] }[] = []
  if (s.name) out.push({ name: 'full_name', values: [s.name] })
  if (s.phone) out.push({ name: 'phone_number', values: [s.phone] })
  if (s.email) out.push({ name: 'email', values: [s.email] })
  if (s.message) out.push({ name: 'message', values: [s.message] })
  for (const [k, v] of Object.entries(s.extra)) out.push({ name: k, values: [v] })
  return out
}

/** A new public key: 32 hex chars. */
export function newPublicKey(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

export const PUBLIC_KEY_RE = /^[0-9a-f]{32}$/
