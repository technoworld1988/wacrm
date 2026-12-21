// Validation for a website form's settings (Settings → Website forms). Pure, tested.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TEMPLATE_NAME = /^[a-z0-9_]{1,512}$/
const LANG = /^[a-z]{2,3}(_[A-Z]{2})?$/

export interface WebFormSettings {
  id: string
  name?: string
  enabled?: boolean
  title?: string | null
  intro?: string | null
  button_label?: string | null
  success_message?: string | null
  ask_email?: boolean
  ask_message?: boolean
  message_label?: string | null
  tag_id?: string | null
  welcome_template_name?: string | null
  welcome_template_language?: string
  welcome_variables?: string[]
  followup_sequence_id?: string | null
  daily_limit?: number
}

export type WebFormSettingsParse =
  | { ok: true; value: WebFormSettings }
  | {
      ok: false
      error:
        | 'invalid_body'
        | 'invalid_form'
        | 'invalid_text'
        | 'invalid_tag'
        | 'invalid_template'
        | 'invalid_language'
        | 'invalid_variables'
        | 'invalid_sequence'
        | 'invalid_limit'
    }

const TEXT_LIMITS: Record<string, number> = {
  title: 120,
  intro: 500,
  button_label: 40,
  success_message: 300,
  message_label: 80,
}

/** Only keys present in the body change; '' or null clears an optional text. */
export function parseWebFormSettings(raw: unknown): WebFormSettingsParse {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'invalid_body' }
  const r = raw as Record<string, unknown>
  if (typeof r.id !== 'string' || !UUID.test(r.id)) return { ok: false, error: 'invalid_form' }
  const out: WebFormSettings = { id: r.id }

  if ('name' in r) {
    if (typeof r.name !== 'string' || !r.name.trim() || r.name.length > 80) return { ok: false, error: 'invalid_text' }
    out.name = r.name.trim()
  }
  for (const k of ['enabled', 'ask_email', 'ask_message'] as const) {
    if (k in r) {
      if (typeof r[k] !== 'boolean') return { ok: false, error: 'invalid_body' }
      out[k] = r[k] as boolean
    }
  }
  for (const [k, max] of Object.entries(TEXT_LIMITS)) {
    if (!(k in r)) continue
    const v = r[k]
    if (v === null || v === '') (out as unknown as Record<string, unknown>)[k] = null
    else if (typeof v === 'string' && v.trim().length <= max) (out as unknown as Record<string, unknown>)[k] = v.trim() || null
    else return { ok: false, error: 'invalid_text' }
  }
  if ('tag_id' in r) {
    if (r.tag_id === null || r.tag_id === '') out.tag_id = null
    else if (typeof r.tag_id === 'string' && UUID.test(r.tag_id)) out.tag_id = r.tag_id
    else return { ok: false, error: 'invalid_tag' }
  }
  if ('welcome_template_name' in r) {
    if (r.welcome_template_name === null || r.welcome_template_name === '') out.welcome_template_name = null
    else if (typeof r.welcome_template_name === 'string' && TEMPLATE_NAME.test(r.welcome_template_name))
      out.welcome_template_name = r.welcome_template_name
    else return { ok: false, error: 'invalid_template' }
  }
  if ('welcome_template_language' in r) {
    if (typeof r.welcome_template_language !== 'string' || !LANG.test(r.welcome_template_language))
      return { ok: false, error: 'invalid_language' }
    out.welcome_template_language = r.welcome_template_language
  }
  if ('welcome_variables' in r) {
    const v = r.welcome_variables
    if (!Array.isArray(v) || v.length > 10 || v.some((x) => typeof x !== 'string' || x.length > 200))
      return { ok: false, error: 'invalid_variables' }
    out.welcome_variables = v as string[]
  }
  if ('followup_sequence_id' in r) {
    if (r.followup_sequence_id === null || r.followup_sequence_id === '') out.followup_sequence_id = null
    else if (typeof r.followup_sequence_id === 'string' && UUID.test(r.followup_sequence_id))
      out.followup_sequence_id = r.followup_sequence_id
    else return { ok: false, error: 'invalid_sequence' }
  }
  if ('daily_limit' in r) {
    const n = r.daily_limit
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 5000) return { ok: false, error: 'invalid_limit' }
    out.daily_limit = n
  }
  return { ok: true, value: out }
}

/** The three ways to put a form on a website. */
export function embedSnippets(origin: string, publicKey: string): { link: string; iframe: string; html: string } {
  const link = `${origin}/f/${publicKey}`
  const iframe = `<iframe src="${link}?embed=1" title="Enquiry form" style="width:100%;max-width:480px;height:560px;border:0" loading="lazy"></iframe>`
  const html = [
    `<form action="${origin}/api/forms/${publicKey}" method="post">`,
    `  <input name="name" placeholder="Name" required>`,
    `  <input name="phone" type="tel" placeholder="WhatsApp number" required>`,
    `  <input name="email" type="email" placeholder="Email (optional)">`,
    `  <textarea name="message" placeholder="Your message"></textarea>`,
    `  <!-- leave this hidden field empty: it stops spam bots -->`,
    `  <input name="company_website" style="display:none" tabindex="-1" autocomplete="off">`,
    `  <!-- optional: your own thank-you page (https) -->`,
    `  <!-- <input type="hidden" name="redirect" value="https://yoursite.com/thank-you"> -->`,
    `  <button type="submit">Send</button>`,
    `</form>`,
  ].join('\n')
  return { link, iframe, html }
}
