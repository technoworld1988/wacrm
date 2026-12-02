// Validation for the wishes settings form (PUT /api/wishes/settings).

export interface WishSettingsInput {
  enabled: boolean
  send_hour: number
  birthday_template_name: string | null
  birthday_template_language: string
  birthday_variables: string[]
  anniversary_template_name: string | null
  anniversary_template_language: string
  anniversary_variables: string[]
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: 'invalid' | 'variableRequired' | 'hourInvalid' }

const LANG = /^[a-zA-Z]{2,3}(_[a-zA-Z]{2,4})?$/

function templatePart(b: Record<string, unknown>, prefix: 'birthday' | 'anniversary') {
  const rawName = b[`${prefix}_template_name`]
  const name = typeof rawName === 'string' && rawName.trim() ? rawName.trim().slice(0, 512) : null
  const rawLang = b[`${prefix}_template_language`]
  const language = typeof rawLang === 'string' && LANG.test(rawLang) ? rawLang : 'en_US'
  const rawVars = b[`${prefix}_variables`]
  const variables = Array.isArray(rawVars)
    ? rawVars.slice(0, 10).map((v) => (typeof v === 'string' ? v.slice(0, 200) : ''))
    : []
  return { name, language, variables }
}

export function parseWishSettingsInput(body: unknown): ParseResult<WishSettingsInput> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, error: 'invalid' }
  const b = body as Record<string, unknown>
  const hour = b.send_hour === undefined ? 9 : Number(b.send_hour)
  if (!Number.isInteger(hour) || hour < 7 || hour > 19) return { ok: false, error: 'hourInvalid' }
  const bd = templatePart(b, 'birthday')
  const an = templatePart(b, 'anniversary')
  if ((bd.name && bd.variables.some((v) => !v.trim())) || (an.name && an.variables.some((v) => !v.trim()))) {
    return { ok: false, error: 'variableRequired' }
  }
  return {
    ok: true,
    value: {
      enabled: b.enabled !== false,
      send_hour: hour,
      birthday_template_name: bd.name,
      birthday_template_language: bd.language,
      birthday_variables: bd.variables,
      anniversary_template_name: an.name,
      anniversary_template_language: an.language,
      anniversary_variables: an.variables,
    },
  }
}
