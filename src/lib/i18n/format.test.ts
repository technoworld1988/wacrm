import { describe, expect, it } from 'vitest'
import { fmtDate, fmtNumber, fmtRelative, intlTag } from './format'

describe('locale formatting', () => {
  it('maps app locales to Indian Intl tags', () => {
    expect(intlTag('bn')).toBe('bn-IN')
    expect(intlTag('hi')).toBe('hi-IN')
    expect(intlTag('es')).toBe('en-IN')
    expect(intlTag(undefined)).toBe('en-IN')
  })
  it('Bengali uses Bengali digits, Hindi and English use 0-9', () => {
    expect(fmtNumber(1234, 'bn-IN')).toBe('১,২৩৪')
    expect(fmtNumber(1234, 'hi-IN')).toBe('1,234')
    expect(fmtNumber(1234, 'en-IN')).toBe('1,234')
  })
  it('dates use the language month names', () => {
    const d = new Date('2026-12-12T06:00:00Z')
    expect(fmtDate(d, 'bn-IN', { day: 'numeric', month: 'long', timeZone: 'Asia/Kolkata' })).toBe('১২ ডিসেম্বর')
    expect(fmtDate(d, 'hi-IN', { day: 'numeric', month: 'long', timeZone: 'Asia/Kolkata' })).toBe('12 दिसंबर')
  })
  it('relative time with and without suffix', () => {
    const now = Date.parse('2026-12-02T12:00:00Z')
    expect(fmtRelative(new Date(now - 3 * 3600_000), 'en-IN', { now })).toBe('3 hours ago')
    expect(fmtRelative(new Date(now - 3 * 3600_000), 'bn-IN', { now })).toBe('৩ ঘণ্টা আগে')
    expect(fmtRelative(new Date(now - 5 * 60_000), 'en-IN', { now, suffix: false })).toBe('5 mins')
    expect(fmtDate('not a date', 'en-IN')).toBe('')
  })
})
