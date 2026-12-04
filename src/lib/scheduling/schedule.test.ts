import { describe, expect, it } from 'vitest'
import { automationDue, fromIst, isValidSchedule, latestOccurrence, nextBroadcastRun, nextOccurrence } from './schedule'

const ist = (y: number, m: number, d: number, h = 0, min = 0) => fromIst(y, m, d, h, min)

describe('nextBroadcastRun', () => {
  it('weekly adds 7 days', () => {
    expect(nextBroadcastRun(ist(2026, 12, 3, 9), 'weekly')).toEqual(ist(2026, 12, 10, 9))
  })
  it('monthly keeps the day and the India time, clamping short months', () => {
    expect(nextBroadcastRun(ist(2026, 12, 15, 10, 30), 'monthly')).toEqual(ist(2027, 1, 15, 10, 30))
    expect(nextBroadcastRun(ist(2027, 1, 31, 9), 'monthly', 31)).toEqual(ist(2027, 2, 28, 9))
    expect(nextBroadcastRun(ist(2027, 2, 28, 9), 'monthly', 31)).toEqual(ist(2027, 3, 31, 9))
  })
  it('once never repeats', () => {
    expect(nextBroadcastRun(ist(2026, 12, 3, 9), 'none')).toBeNull()
  })
})

describe('automation schedules', () => {
  const weekly = { frequency: 'weekly' as const, time: '10:00', weekdays: [5] } // Fridays
  it('finds the latest Friday 10 AM', () => {
    // Thu 3 Dec 2026 → last Friday was 27 Nov
    expect(latestOccurrence(weekly, ist(2026, 12, 3, 12))).toEqual(ist(2026, 11, 27, 10))
    expect(nextOccurrence(weekly, ist(2026, 12, 3, 12))).toEqual(ist(2026, 12, 4, 10))
  })
  it('monthly on the 31st runs on the last day of short months', () => {
    const s = { frequency: 'monthly' as const, time: '09:00', month_day: 31 }
    expect(latestOccurrence(s, ist(2027, 3, 1, 8))).toEqual(ist(2027, 2, 28, 9))
  })
  it('does not fire for runs before it was saved, fires once after', () => {
    const daily = { frequency: 'daily' as const, time: '10:00' }
    // saved at 3 PM → today's 10 AM is before that
    expect(automationDue(daily, ist(2026, 12, 3, 15, 1), ist(2026, 12, 3, 15))).toEqual({ due: false })
    // next day 10:00 → due
    expect(automationDue(daily, ist(2026, 12, 4, 10, 0), ist(2026, 12, 3, 15))).toEqual({ due: true, at: ist(2026, 12, 4, 10), skip: false })
    // already ran at that occurrence
    expect(automationDue(daily, ist(2026, 12, 4, 10, 5), ist(2026, 12, 4, 10))).toEqual({ due: false })
  })
  it('skips a run that is more than 2 hours late', () => {
    const daily = { frequency: 'daily' as const, time: '10:00' }
    expect(automationDue(daily, ist(2026, 12, 4, 13), ist(2026, 12, 3, 15))).toEqual({ due: true, at: ist(2026, 12, 4, 10), skip: true })
  })
  it('validates schedules', () => {
    expect(isValidSchedule({ frequency: 'daily', time: '09:30' })).toBe(true)
    expect(isValidSchedule({ frequency: 'weekly', time: '09:30', weekdays: [] })).toBe(false)
    expect(isValidSchedule({ frequency: 'monthly', time: '09:30', month_day: 32 })).toBe(false)
    expect(isValidSchedule({ frequency: 'daily', time: '9:30' })).toBe(false)
    expect(isValidSchedule('0 9 * * 1-5')).toBe(false)
  })
})
