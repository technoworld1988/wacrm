// ============================================================
// Lead form answers → contact fields. Pure helpers (tested).
//
// Meta returns field_data as [{ name, values: [] }]. Standard question
// keys are stable (full_name, first_name, last_name, phone_number,
// email, city, …); custom questions use whatever key the advertiser
// gave them, so everything is kept in `answers` as well.
// ============================================================

import { parseInternationalPhone } from '@/lib/whatsapp/phone-utils'

export interface LeadFieldDatum {
  name: string
  values?: string[]
}

export interface ParsedLead {
  fullName: string | null
  firstName: string | null
  phone: string | null
  rawPhone: string | null
  email: string | null
  city: string | null
  answers: { name: string; values: string[] }[]
}

const first = (d: Map<string, string>, ...keys: string[]): string | null => {
  for (const k of keys) {
    const v = d.get(k)
    if (v && v.trim()) return v.trim()
  }
  return null
}

/** Country code to assume for 10-digit numbers typed without one. */
export const DEFAULT_LEAD_COUNTRY_CODE = '91'

export function normalizeLeadPhone(raw: string | null, defaultCc = DEFAULT_LEAD_COUNTRY_CODE): string | null {
  if (!raw) return null
  const digits = raw.replace(/[^\d+]/g, '')
  if (!digits) return null
  const intl = parseInternationalPhone(digits.startsWith('+') ? digits : null)
  if (intl) return intl
  const bare = digits.replace(/^\+/, '').replace(/^0+/, '')
  if (bare.length === 10) return `${defaultCc}${bare}`
  if (bare.length >= 11 && bare.length <= 15) return bare
  return null
}

export function parseLeadFields(fieldData: LeadFieldDatum[] | null | undefined): ParsedLead {
  const answers = (fieldData ?? [])
    .filter((f) => f && typeof f.name === 'string')
    .map((f) => ({ name: f.name, values: (f.values ?? []).map((v) => String(v)) }))
  const d = new Map<string, string>()
  for (const a of answers) d.set(a.name.toLowerCase(), a.values.join(', '))

  const firstName = first(d, 'first_name')
  const lastName = first(d, 'last_name')
  const fullName = first(d, 'full_name', 'name') ?? ([firstName, lastName].filter(Boolean).join(' ') || null)
  const rawPhone = first(d, 'phone_number', 'phone', 'mobile', 'mobile_number', 'whatsapp_number', 'whatsapp')
  return {
    fullName,
    firstName: firstName ?? (fullName ? fullName.split(/\s+/)[0] : null),
    rawPhone,
    phone: normalizeLeadPhone(rawPhone),
    email: first(d, 'email', 'work_email'),
    city: first(d, 'city'),
    answers,
  }
}

/** Fill a welcome-template variable: {{name}}, {{first_name}}, {{form}}, or literal text. */
export function renderLeadVariable(
  tpl: string,
  vars: { name: string | null; firstName: string | null; formName: string | null; phone: string | null },
): string {
  const out = tpl
    .replace(/\{\{\s*first_name\s*\}\}/gi, vars.firstName ?? vars.name ?? '')
    .replace(/\{\{\s*name\s*\}\}/gi, vars.name ?? vars.firstName ?? '')
    .replace(/\{\{\s*form\s*\}\}/gi, vars.formName ?? '')
    .replace(/\{\{\s*phone\s*\}\}/gi, vars.phone ?? '')
    .trim()
  // Meta rejects empty template parameters.
  return out || 'there'
}
