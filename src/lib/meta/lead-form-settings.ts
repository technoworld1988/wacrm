// ============================================================
// Per-form lead settings: validation, and merging a form's overrides
// with the account default. Pure helpers (tested).
// ============================================================

import type { LeadSettingsRow } from './leads'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TEMPLATE_NAME = /^[a-z0-9_]{1,512}$/
const LANG = /^[a-z]{2,3}(_[A-Z]{2})?$/
const FORM_ID = /^\d{1,30}$/

export type Mode = 'default' | 'none' | 'custom'
const MODES: readonly Mode[] = ['default', 'none', 'custom']

export interface LeadFormSettingsRow {
  form_id: string
  form_name: string | null
  tag_id: string | null
  welcome_mode: Mode
  welcome_template_name: string | null
  welcome_template_language: string
  welcome_variables: unknown
  followup_mode: Mode
  followup_sequence_id: string | null
}

export interface ResolvedLeadActions {
  tagId: string | null
  welcome: { name: string; language: string; variables: string[] } | null
  sequenceId: string | null
}

const toVars = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : [])

/** A form's own choice wins; 'default' (or no row) falls back to the account setting. */
export function resolveLeadActions(
  defaults: LeadSettingsRow | null,
  form: LeadFormSettingsRow | null,
): ResolvedLeadActions {
  const defaultWelcome = defaults?.welcome_template_name
    ? {
        name: defaults.welcome_template_name,
        language: defaults.welcome_template_language || 'en_US',
        variables: toVars(defaults.welcome_variables),
      }
    : null

  let welcome = defaultWelcome
  if (form?.welcome_mode === 'none') welcome = null
  else if (form?.welcome_mode === 'custom' && form.welcome_template_name) {
    welcome = {
      name: form.welcome_template_name,
      language: form.welcome_template_language || 'en_US',
      variables: toVars(form.welcome_variables),
    }
  }

  let sequenceId = defaults?.followup_sequence_id ?? null
  if (form?.followup_mode === 'none') sequenceId = null
  else if (form?.followup_mode === 'custom' && form.followup_sequence_id) sequenceId = form.followup_sequence_id

  return { tagId: form?.tag_id ?? defaults?.tag_id ?? null, welcome, sequenceId }
}

export type LeadFormSettingsParse =
  | { ok: true; value: Omit<LeadFormSettingsRow, 'welcome_variables'> & { welcome_variables: string[] } }
  | {
      ok: false
      error:
        | 'invalid_body'
        | 'invalid_form'
        | 'invalid_tag'
        | 'invalid_mode'
        | 'invalid_template'
        | 'invalid_language'
        | 'invalid_variables'
        | 'invalid_sequence'
    }

const optId = (v: unknown): string | null | false =>
  v === null || v === undefined || v === '' ? null : typeof v === 'string' && UUID.test(v) ? v : false

export function parseLeadFormSettingsInput(raw: unknown): LeadFormSettingsParse {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'invalid_body' }
  const r = raw as Record<string, unknown>
  if (typeof r.form_id !== 'string' || !FORM_ID.test(r.form_id)) return { ok: false, error: 'invalid_form' }
  const formName = typeof r.form_name === 'string' ? r.form_name.slice(0, 200) : null
  const tag = optId(r.tag_id)
  if (tag === false) return { ok: false, error: 'invalid_tag' }

  const welcomeMode = (r.welcome_mode ?? 'default') as Mode
  const followupMode = (r.followup_mode ?? 'default') as Mode
  if (!MODES.includes(welcomeMode) || !MODES.includes(followupMode)) return { ok: false, error: 'invalid_mode' }

  let template: string | null = null
  if (welcomeMode === 'custom') {
    if (typeof r.welcome_template_name !== 'string' || !TEMPLATE_NAME.test(r.welcome_template_name)) {
      return { ok: false, error: 'invalid_template' }
    }
    template = r.welcome_template_name
  }
  const lang = r.welcome_template_language ?? 'en_US'
  if (typeof lang !== 'string' || !LANG.test(lang)) return { ok: false, error: 'invalid_language' }
  const vars = r.welcome_variables ?? []
  if (!Array.isArray(vars) || vars.length > 10 || vars.some((v) => typeof v !== 'string' || v.length > 200)) {
    return { ok: false, error: 'invalid_variables' }
  }

  let seq: string | null = null
  if (followupMode === 'custom') {
    const s = optId(r.followup_sequence_id)
    if (!s) return { ok: false, error: 'invalid_sequence' }
    seq = s
  }

  return {
    ok: true,
    value: {
      form_id: r.form_id,
      form_name: formName,
      tag_id: tag,
      welcome_mode: welcomeMode,
      welcome_template_name: template,
      welcome_template_language: lang,
      welcome_variables: welcomeMode === 'custom' ? (vars as string[]) : [],
      followup_mode: followupMode,
      followup_sequence_id: seq,
    },
  }
}

// ------------------------------------------------------------
// Custom answers → contact custom fields
// ------------------------------------------------------------

/** Answers already stored on the contact itself (name, phone, email). */
const CONTACT_COLUMN_KEYS = new Set([
  'full_name',
  'first_name',
  'last_name',
  'name',
  'phone_number',
  'phone',
  'mobile',
  'mobile_number',
  'whatsapp_number',
  'whatsapp',
  'email',
  'work_email',
])

/** "preferred_budget?" → "Preferred budget" */
export function answerLabel(key: string): string {
  const words = key
    .replace(/[_\-]+/g, ' ')
    .replace(/[?:]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!words) return ''
  return (words[0].toUpperCase() + words.slice(1)).slice(0, 100)
}

/** The answers worth copying into custom fields, with a readable field name. Max 20. */
export function customAnswerFields(
  answers: { name: string; values: string[] }[],
): { label: string; value: string }[] {
  const out: { label: string; value: string }[] = []
  const seen = new Set<string>()
  for (const a of answers) {
    if (CONTACT_COLUMN_KEYS.has(a.name.toLowerCase())) continue
    const label = answerLabel(a.name)
    const value = a.values.join(', ').trim().slice(0, 1000)
    if (!label || !value || seen.has(label.toLowerCase())) continue
    seen.add(label.toLowerCase())
    out.push({ label, value })
    if (out.length >= 20) break
  }
  return out
}
