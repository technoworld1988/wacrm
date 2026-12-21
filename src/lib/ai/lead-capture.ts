// ============================================================
// AI lead capture (migration 075) — pure helpers, tested.
//
// The model is asked to end its reply with a hidden line
//   [[LEAD {"Name": "Priya", "Budget": "48 lakh"}]]
// holding only details the customer actually stated. WCRM strips every
// [[LEAD …]] (even a broken one) before anything reaches the customer.
// ============================================================

export const LEAD_MARKER = '[[LEAD'
export const DEFAULT_LEAD_FIELDS = ['Name', 'Budget', 'Requirement']
export const MAX_LEAD_FIELDS = 8

export type CapturedLead = Record<string, string>

/** Clean a list of field labels from settings: trimmed, unique, ≤ 8, ≤ 40 chars. */
export function cleanLeadFields(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [...DEFAULT_LEAD_FIELDS]
  const out: string[] = []
  for (const v of raw) {
    if (typeof v !== 'string') continue
    const label = v.replace(/[\[\]{}"]/g, '').trim().slice(0, 40)
    if (label && !out.some((x) => x.toLowerCase() === label.toLowerCase())) out.push(label)
    if (out.length >= MAX_LEAD_FIELDS) break
  }
  return out
}

/** The extra system-prompt paragraph. `known` = details already on file. */
export function buildLeadInstruction(fields: string[], known: CapturedLead): string {
  const knownList = fields.filter((f) => known[f]).map((f) => `${f}: ${known[f]}`)
  const missing = fields.filter((f) => !known[f])
  const lines = [
    `Lead details: while helping the customer, naturally find out these details: ${fields.join(', ')}.`,
    knownList.length > 0
      ? `Already known (do not ask again): ${knownList.join('; ')}.`
      : 'Nothing is known yet.',
    missing.length > 0
      ? `Still missing: ${missing.join(', ')}. Answer the customer's question first, then ask for at most one missing detail per message, politely. Never make the customer feel interrogated, and stop asking if they don't want to share.`
      : 'All details are known — do not ask for them again.',
    `Whenever the customer's latest message states any of these details, add one final line, after your reply, exactly in this form: ${LEAD_MARKER} {"<detail>": "<value as the customer said it>"}]] — use only the detail names listed above, include only what the customer actually stated (never guesses), and never mention this line in the conversation. The line is removed before your reply is sent.`,
  ]
  return lines.join(' ')
}

/**
 * Remove every lead marker from the model output and return what it held.
 * Only keys matching `fields` (case-insensitive) survive, values ≤ 200 chars.
 */
export function extractLead(raw: string, fields: string[]): { text: string; lead: CapturedLead | null } {
  let lead: CapturedLead | null = null
  const byLower = new Map(fields.map((f) => [f.toLowerCase(), f]))
  const take = (json: string) => {
    try {
      const obj = JSON.parse(json) as unknown
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return
      for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
        const field = byLower.get(k.trim().toLowerCase())
        if (!field || (typeof v !== 'string' && typeof v !== 'number')) continue
        const value = String(v).replace(/\s+/g, ' ').trim().slice(0, 200)
        if (!value) continue
        lead = { ...(lead ?? {}), [field]: value }
      }
    } catch {
      /* broken JSON: still stripped below */
    }
  }
  // Well-formed markers first.
  let text = raw.replace(/\[\[LEAD\s*(\{[\s\S]*?\})\s*\]\]/g, (_m, json: string) => {
    take(json)
    return ''
  })
  // Anything left that starts a marker (broken / unterminated) is cut to the end of the line.
  text = text.replace(/\[\[LEAD[^\n]*/g, '')
  return { text: text.replace(/\n{3,}/g, '\n\n').trim(), lead }
}

const UNITS: [RegExp, number][] = [
  [/^(crore|crores|cr)$/i, 1e7],
  [/^(lakh|lakhs|lac|lacs|l)$/i, 1e5],
  [/^(thousand|k)$/i, 1e3],
  [/^(million|mn|m)$/i, 1e6],
]

/**
 * Read an Indian-style amount: "₹48 lakh" → 4800000, "1.2 cr" → 12000000,
 * "50k" → 50000, "₹ 2,50,000" → 250000, "2-3 lakh" → 200000 (the lower end).
 * Returns null when no number can be read.
 */
export function parseAmount(input: string): number | null {
  const s = input.toLowerCase().replace(/[₹]|rs\.?|inr/g, ' ')
  const m = s.match(/(\d[\d,]*(?:\.\d+)?)\s*(?:-|to|–)?\s*(?:\d[\d,]*(?:\.\d+)?)?\s*([a-z]+)?/)
  if (!m) return null
  const n = Number(m[1].replace(/,/g, ''))
  if (!Number.isFinite(n) || n <= 0) return null
  const unit = m[2] ? UNITS.find(([re]) => re.test(m[2]!)) : undefined
  const value = Math.round(n * (unit ? unit[1] : 1))
  return value > 0 && value < 1e13 ? value : null
}

/** Which captured field holds the budget / value, if any. */
export function budgetField(fields: string[]): string | null {
  return fields.find((f) => /budget|price|amount|value|बजट|বাজেট/i.test(f)) ?? null
}
