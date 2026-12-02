// ============================================================
// Timing rules for scheduled broadcasts and Time-Based automations.
// Pure + unit-tested. All wall-clock times are India time (IST, UTC+5:30).
// ============================================================

const IST_MS = 330 * 60_000
const DAY_MS = 86_400_000

export type BroadcastRepeat = 'none' | 'weekly' | 'monthly'
export const BROADCAST_REPEATS: BroadcastRepeat[] = ['none', 'weekly', 'monthly']

export type ScheduleFrequency = 'daily' | 'weekly' | 'monthly'

/** Time-Based automation schedule (stored in automations.trigger_config). */
export interface AutomationSchedule {
  frequency: ScheduleFrequency
  /** "HH:mm", India time. */
  time: string
  /** 0 = Sunday … 6 = Saturday (weekly only). */
  weekdays?: number[]
  /** 1–31 (monthly only); a short month uses its last day. */
  month_day?: number
}

export interface IstParts {
  year: number
  month: number // 1-12
  day: number
  hour: number
  minute: number
  weekday: number // 0 = Sunday
}

export function istParts(d: Date): IstParts {
  const s = new Date(d.getTime() + IST_MS)
  return {
    year: s.getUTCFullYear(),
    month: s.getUTCMonth() + 1,
    day: s.getUTCDate(),
    hour: s.getUTCHours(),
    minute: s.getUTCMinutes(),
    weekday: s.getUTCDay(),
  }
}

/** A wall-clock time in India → the real instant. */
export function fromIst(year: number, month: number, day: number, hour: number, minute: number): Date {
  return new Date(Date.UTC(year, month - 1, day, hour, minute) - IST_MS)
}

export function parseTime(time: unknown): { hour: number; minute: number } | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(typeof time === 'string' ? time : '')
  return m ? { hour: Number(m[1]), minute: Number(m[2]) } : null
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

/**
 * The next send for a repeating broadcast: same India time, 7 days later
 * (weekly) or the same day next month (monthly; the 31st becomes the last
 * day of a shorter month, and goes back to the 31st when it exists).
 * `anchorDay` is the day-of-month first chosen.
 */
export function nextBroadcastRun(previous: Date, repeat: BroadcastRepeat, anchorDay?: number): Date | null {
  if (repeat === 'weekly') return new Date(previous.getTime() + 7 * DAY_MS)
  if (repeat !== 'monthly') return null
  const p = istParts(previous)
  const year = p.month === 12 ? p.year + 1 : p.year
  const month = p.month === 12 ? 1 : p.month + 1
  const day = Math.min(anchorDay ?? p.day, daysInMonth(year, month))
  return fromIst(year, month, day, p.hour, p.minute)
}

/** Is this calendar day (India) one the schedule runs on? */
function runsOn(s: AutomationSchedule, year: number, month: number, day: number, weekday: number): boolean {
  if (s.frequency === 'daily') return true
  if (s.frequency === 'weekly') return Array.isArray(s.weekdays) && s.weekdays.includes(weekday)
  const want = s.month_day ?? 1
  return day === Math.min(want, daysInMonth(year, month))
}

/** The most recent planned run at or before `now`, looking back up to 62 days. */
export function latestOccurrence(s: AutomationSchedule, now: Date): Date | null {
  const t = parseTime(s.time)
  if (!t) return null
  const today = istParts(now)
  for (let back = 0; back <= 62; back++) {
    const d = new Date(Date.UTC(today.year, today.month - 1, today.day - back))
    const y = d.getUTCFullYear(), m = d.getUTCMonth() + 1, day = d.getUTCDate()
    if (!runsOn(s, y, m, day, d.getUTCDay())) continue
    const at = fromIst(y, m, day, t.hour, t.minute)
    if (at.getTime() <= now.getTime()) return at
  }
  return null
}

/** The next planned run strictly after `now` (for showing "Next: …"). */
export function nextOccurrence(s: AutomationSchedule, now: Date): Date | null {
  const t = parseTime(s.time)
  if (!t) return null
  const today = istParts(now)
  for (let ahead = 0; ahead <= 62; ahead++) {
    const d = new Date(Date.UTC(today.year, today.month - 1, today.day + ahead))
    const y = d.getUTCFullYear(), m = d.getUTCMonth() + 1, day = d.getUTCDate()
    if (!runsOn(s, y, m, day, d.getUTCDay())) continue
    const at = fromIst(y, m, day, t.hour, t.minute)
    if (at.getTime() > now.getTime()) return at
  }
  return null
}

/** A run more than this late (server was down) is skipped, not sent late. */
export const MAX_LATE_MS = 2 * 60 * 60 * 1000

export type DueDecision = { due: false } | { due: true; at: Date; skip: boolean }

/**
 * Should a Time-Based automation fire now? `since` is the later of its
 * last run and its last edit: only occurrences after that count, so
 * saving at 3 PM a "daily at 10 AM" schedule doesn't fire straight away.
 * A run missed by more than {@link MAX_LATE_MS} is marked done but not sent.
 */
export function automationDue(s: AutomationSchedule, now: Date, since: Date): DueDecision {
  const at = latestOccurrence(s, now)
  if (!at || at.getTime() <= since.getTime()) return { due: false }
  return { due: true, at, skip: now.getTime() - at.getTime() > MAX_LATE_MS }
}

export function isValidSchedule(raw: unknown): raw is AutomationSchedule {
  if (!raw || typeof raw !== 'object') return false
  const s = raw as Record<string, unknown>
  if (!parseTime(s.time)) return false
  if (s.frequency === 'daily') return true
  if (s.frequency === 'weekly') {
    return Array.isArray(s.weekdays) && s.weekdays.length > 0 && s.weekdays.every((d) => Number.isInteger(d) && (d as number) >= 0 && (d as number) <= 6)
  }
  if (s.frequency === 'monthly') {
    return Number.isInteger(s.month_day) && (s.month_day as number) >= 1 && (s.month_day as number) <= 31
  }
  return false
}
