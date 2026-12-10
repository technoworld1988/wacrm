// Validate the lead settings form (pure, tested).

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TEMPLATE_NAME = /^[a-z0-9_]{1,512}$/
const LANG = /^[a-z]{2,3}(_[A-Z]{2})?$/

export interface LeadSettingsValue {
  tag_id: string | null
  welcome_template_name: string | null
  welcome_template_language: string
  welcome_variables: string[]
  followup_sequence_id: string | null
}

export type LeadSettingsParse =
  | { ok: true; value: LeadSettingsValue }
  | { ok: false; error: 'invalid_body' | 'invalid_tag' | 'invalid_template' | 'invalid_language' | 'invalid_variables' | 'invalid_sequence' }

const optId = (v: unknown): string | null | false =>
  v === null || v === undefined || v === '' ? null : typeof v === 'string' && UUID.test(v) ? v : false

export function parseLeadSettingsInput(raw: unknown): LeadSettingsParse {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'invalid_body' }
  const r = raw as Record<string, unknown>
  const tag = optId(r.tag_id)
  if (tag === false) return { ok: false, error: 'invalid_tag' }
  const seq = optId(r.followup_sequence_id)
  if (seq === false) return { ok: false, error: 'invalid_sequence' }
  const name = r.welcome_template_name
  let template: string | null = null
  if (name !== null && name !== undefined && name !== '') {
    if (typeof name !== 'string' || !TEMPLATE_NAME.test(name)) return { ok: false, error: 'invalid_template' }
    template = name
  }
  const lang = r.welcome_template_language ?? 'en_US'
  if (typeof lang !== 'string' || !LANG.test(lang)) return { ok: false, error: 'invalid_language' }
  const vars = r.welcome_variables ?? []
  if (!Array.isArray(vars) || vars.length > 10 || vars.some((v) => typeof v !== 'string' || v.length > 200)) {
    return { ok: false, error: 'invalid_variables' }
  }
  return {
    ok: true,
    value: {
      tag_id: tag,
      welcome_template_name: template,
      welcome_template_language: lang,
      welcome_variables: vars as string[],
      followup_sequence_id: seq,
    },
  }
}
