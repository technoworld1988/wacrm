/**
 * Locale-aware date / number helpers for screens. Pass the Intl tag from
 * `useIntlTag()` (client) or `intlTag(await getLocale())` (server).
 *
 * Bengali uses Bengali digits (Intl's default for bn-IN); Hindi and English
 * use 0-9. Identifiers (phone numbers, invoice numbers, GSTIN, codes) are
 * plain strings and are never passed through these.
 *
 * Browser-safe: no server imports.
 */
// The digit system is pinned in the tag (-u-nu-…): iPhone/Safari otherwise
// shows 0-9 for Bengali, while Chrome shows Bengali digits.
export type IntlTag = 'en-IN' | 'hi-IN-u-nu-latn' | 'bn-IN-u-nu-beng'

export function intlTag(locale: string | undefined | null): IntlTag {
  const base = (locale ?? '').split('-')[0]
  if (base === 'hi') return 'hi-IN-u-nu-latn'
  if (base === 'bn') return 'bn-IN-u-nu-beng'
  return 'en-IN'
}

/** Hindi/Bengali say the part of day (সকাল/দুপুর/রাত, सुबह/दोपहर/रात) instead of AM/PM. */
export function timeOptions(tag: IntlTag, extra: Intl.DateTimeFormatOptions = {}): Intl.DateTimeFormatOptions {
  const base: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit', ...extra }
  return tag === 'en-IN' ? base : { ...base, dayPeriod: 'short' }
}

export function fmtNumber(n: number, tag: IntlTag, opts?: Intl.NumberFormatOptions): string {
  return new Intl.NumberFormat(tag, opts).format(n)
}

export function fmtDate(d: Date | string, tag: IntlTag, opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' }): string {
  const date = typeof d === 'string' ? new Date(d) : d
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleDateString(tag, opts)
}

export function fmtTime(d: Date | string, tag: IntlTag, opts: Intl.DateTimeFormatOptions = timeOptions(tag)): string {
  const date = typeof d === 'string' ? new Date(d) : d
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString(tag, opts)
}

export function fmtDateTime(d: Date | string, tag: IntlTag): string {
  const date = typeof d === 'string' ? new Date(d) : d
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString(tag, { day: 'numeric', month: 'short', year: 'numeric', ...timeOptions(tag) })
}

const UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ['year', 31_536_000],
  ['month', 2_592_000],
  ['week', 604_800],
  ['day', 86_400],
  ['hour', 3_600],
  ['minute', 60],
]

function pickUnit(seconds: number): [Intl.RelativeTimeFormatUnit, number] {
  const abs = Math.abs(seconds)
  for (const [unit, size] of UNITS) {
    if (abs >= size) return [unit, Math.round(seconds / size)]
  }
  return ['minute', seconds < 0 ? -1 : 1]
}

/** "3 hours ago" / "in 2 days" — or just "3 hours" with suffix=false. */
export function fmtRelative(d: Date | string, tag: IntlTag, { suffix = true, now = Date.now() }: { suffix?: boolean; now?: number } = {}): string {
  const date = typeof d === 'string' ? new Date(d) : d
  if (Number.isNaN(date.getTime())) return ''
  const [unit, value] = pickUnit((date.getTime() - now) / 1000)
  if (suffix) return new Intl.RelativeTimeFormat(tag, { numeric: 'auto' }).format(value, unit)
  return new Intl.NumberFormat(tag, { style: 'unit', unit, unitDisplay: 'short' }).format(Math.abs(value))
}
