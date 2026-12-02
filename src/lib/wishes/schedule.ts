// ============================================================
// Birthday / anniversary wishes — pure helpers, unit-tested.
// Dates are stored as "MM-DD" (no year). "Today" is India time.
// ============================================================

const IST_OFFSET_MIN = 330

export type WishKind = 'birthday' | 'anniversary'
export const WISH_KINDS: WishKind[] = ['birthday', 'anniversary']

/** Earliest / latest hour (India time) a wish may go out. */
export const SEND_FROM_HOUR = 7
export const SEND_UNTIL_HOUR = 20

export function istNow(now: Date): { year: number; month: number; day: number; hour: number } {
  const s = new Date(now.getTime() + IST_OFFSET_MIN * 60_000)
  return { year: s.getUTCFullYear(), month: s.getUTCMonth() + 1, day: s.getUTCDate(), hour: s.getUTCHours() }
}

const pad = (n: number) => String(n).padStart(2, '0')

export function toMonthDay(month: number, day: number): string {
  return `${pad(month)}-${pad(day)}`
}

function isLeap(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0
}

/**
 * The stored dates that fall on today (India time). On 28 Feb of a
 * non-leap year, 29 Feb birthdays are wished too.
 */
export function monthDaysForToday(now: Date): string[] {
  const t = istNow(now)
  const md = toMonthDay(t.month, t.day)
  if (md === '02-28' && !isLeap(t.year)) return [md, '02-29']
  return [md]
}

/** "MM-DD" for today and the next `days - 1` days (India time). */
export function upcomingMonthDays(now: Date, days: number): string[] {
  const t = istNow(now)
  const out: string[] = []
  for (let i = 0; i < days; i++) {
    const d = new Date(Date.UTC(t.year, t.month - 1, t.day + i))
    out.push(toMonthDay(d.getUTCMonth() + 1, d.getUTCDate()))
  }
  return out
}

/** Is it time to send today's wishes for an account that chose `sendHour`? */
export function inSendWindow(now: Date, sendHour: number): boolean {
  const h = istNow(now).hour
  return h >= Math.max(SEND_FROM_HOUR, sendHour) && h < SEND_UNTIL_HOUR
}

const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

/** Validate a month/day pair (29 Feb allowed). */
export function isValidMonthDay(month: number, day: number): boolean {
  return Number.isInteger(month) && Number.isInteger(day) && month >= 1 && month <= 12 && day >= 1 && day <= DAYS_IN_MONTH[month - 1]
}

export function parseMonthDay(md: string | null | undefined): { month: number; day: number } | null {
  const m = /^(\d{2})-(\d{2})$/.exec(md ?? '')
  if (!m) return null
  const month = Number(m[1])
  const day = Number(m[2])
  return isValidMonthDay(month, day) ? { month, day } : null
}

/**
 * Read a date typed in a spreadsheet: "25-12", "25/12", "25.12.1990",
 * "1990-12-25", "25 Dec", "Dec 25". Day comes first for d/m/y (India).
 * Returns "MM-DD" or null. The year is dropped.
 */
export function parseLooseDate(input: string | null | undefined): string | null {
  const s = (input ?? '').trim().toLowerCase()
  if (!s) return null
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
  let m: RegExpExecArray | null
  if ((m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s))) {
    const month = Number(m[2]), day = Number(m[3])
    return isValidMonthDay(month, day) ? toMonthDay(month, day) : null
  }
  if ((m = /^(\d{1,2})[-/.](\d{1,2})(?:[-/.](\d{2,4}))?$/.exec(s))) {
    const day = Number(m[1]), month = Number(m[2])
    return isValidMonthDay(month, day) ? toMonthDay(month, day) : null
  }
  if ((m = /^(\d{1,2})(?:st|nd|rd|th)?[\s-]+([a-z]{3})[a-z]*\.?(?:[\s,-]+\d{2,4})?$/.exec(s))) {
    const day = Number(m[1]), month = months.indexOf(m[2]) + 1
    return month > 0 && isValidMonthDay(month, day) ? toMonthDay(month, day) : null
  }
  if ((m = /^([a-z]{3})[a-z]*\.?[\s-]+(\d{1,2})(?:st|nd|rd|th)?(?:[\s,-]+\d{2,4})?$/.exec(s))) {
    const month = months.indexOf(m[1]) + 1, day = Number(m[2])
    return month > 0 && isValidMonthDay(month, day) ? toMonthDay(month, day) : null
  }
  return null
}

/** Fill {{first_name}}, {{name}}, {{phone}} in a template variable. */
export function renderWishVariable(value: string, v: { name?: string | null; phone?: string | null }): string {
  const raw = (v.name ?? '').trim()
  const looksLikePhone = /^\+?[\d\s-]{6,}$/.test(raw)
  const name = raw && !looksLikePhone ? raw : 'there'
  const first = name === 'there' ? 'there' : name.split(/\s+/)[0]
  return value
    .replace(/\{\{\s*first_name\s*\}\}/gi, first)
    .replace(/\{\{\s*name\s*\}\}/gi, name)
    .replace(/\{\{\s*phone\s*\}\}/gi, (v.phone ?? '').trim())
}
