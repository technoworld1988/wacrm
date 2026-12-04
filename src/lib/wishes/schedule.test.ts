import { describe, expect, it } from 'vitest'
import {
  inSendWindow,
  monthDaysForToday,
  parseLooseDate,
  parseMonthDay,
  renderWishVariable,
  upcomingMonthDays,
} from './schedule'

// 2026-12-02 03:30 UTC = 09:00 IST
const at = (iso: string) => new Date(iso)

describe('wishes schedule', () => {
  it('uses the India calendar day', () => {
    expect(monthDaysForToday(at('2026-12-01T19:00:00Z'))).toEqual(['12-02']) // 00:30 IST on 2 Dec
    expect(monthDaysForToday(at('2026-12-01T18:00:00Z'))).toEqual(['12-01'])
  })
  it('wishes 29 Feb birthdays on 28 Feb in non-leap years only', () => {
    expect(monthDaysForToday(at('2027-02-28T06:00:00Z'))).toEqual(['02-28', '02-29'])
    expect(monthDaysForToday(at('2028-02-28T06:00:00Z'))).toEqual(['02-28'])
    expect(monthDaysForToday(at('2028-02-29T06:00:00Z'))).toEqual(['02-29'])
  })
  it('lists the coming days across a year end', () => {
    expect(upcomingMonthDays(at('2026-12-30T06:00:00Z'), 4)).toEqual(['12-30', '12-31', '01-01', '01-02'])
  })
  it('sends only from the chosen hour until 8 pm, never before 7 am', () => {
    expect(inSendWindow(at('2026-12-02T03:30:00Z'), 9)).toBe(true) // 09:00
    expect(inSendWindow(at('2026-12-02T03:29:00Z'), 9)).toBe(false) // 08:59
    expect(inSendWindow(at('2026-12-02T14:29:00Z'), 9)).toBe(true) // 19:59
    expect(inSendWindow(at('2026-12-02T14:30:00Z'), 9)).toBe(false) // 20:00
    expect(inSendWindow(at('2026-12-02T00:30:00Z'), 7)).toBe(false) // 06:00
  })
  it('reads dates the way people type them in India', () => {
    expect(parseLooseDate('25-12')).toBe('12-25')
    expect(parseLooseDate('25/12/1990')).toBe('12-25')
    expect(parseLooseDate('5.1.88')).toBe('01-05')
    expect(parseLooseDate('1990-12-25')).toBe('12-25')
    expect(parseLooseDate('25 Dec')).toBe('12-25')
    expect(parseLooseDate('25th December 1990')).toBe('12-25')
    expect(parseLooseDate('Dec 25, 1990')).toBe('12-25')
    expect(parseLooseDate('29/02')).toBe('02-29')
    expect(parseLooseDate('31/04')).toBeNull()
    expect(parseLooseDate('13/13')).toBeNull()
    expect(parseLooseDate('')).toBeNull()
    expect(parseLooseDate('tomorrow')).toBeNull()
  })
  it('validates stored values', () => {
    expect(parseMonthDay('12-25')).toEqual({ month: 12, day: 25 })
    expect(parseMonthDay('02-30')).toBeNull()
    expect(parseMonthDay('2-5')).toBeNull()
  })
  it('fills the name tokens', () => {
    expect(renderWishVariable('Happy birthday {{first_name}}!', { name: 'Riya Das' })).toBe('Happy birthday Riya!')
    expect(renderWishVariable('{{name}}', { name: '+91 98300 12345' })).toBe('there')
    expect(renderWishVariable('{{phone}}', { phone: '+919830012345' })).toBe('+919830012345')
  })
})
