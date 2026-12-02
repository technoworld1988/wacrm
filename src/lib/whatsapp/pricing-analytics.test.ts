import { describe, expect, it } from 'vitest'
import { monthStartIst, sampleMetaCost, summarizePricing } from './pricing-analytics'

describe('summarizePricing', () => {
  it('splits charged, free-service and free-from-ads volumes', () => {
    const s = summarizePricing(
      [
        { pricing_category: 'MARKETING', pricing_type: 'REGULAR', volume: 10, cost: 8.631 },
        { pricing_category: 'MARKETING_LITE', pricing_type: 'REGULAR', volume: 2, cost: 1.5 },
        { pricing_category: 'UTILITY', pricing_type: 'REGULAR', volume: 4, cost: 0.46 },
        { pricing_category: 'SERVICE', pricing_type: 'FREE_CUSTOMER_SERVICE', volume: 30, cost: 0 },
        { pricing_category: 'SERVICE', pricing_type: 'FREE_ENTRY_POINT', volume: 5, cost: 0 },
        { pricing_category: 'SERVICE', pricing_type: 'REGULAR', volume: 3, cost: 0.345 },
      ],
      'INR',
    )
    expect(s.currency).toBe('INR')
    expect(s.charged.marketing).toEqual({ volume: 12, cost: 10.13 })
    expect(s.charged.utility).toEqual({ volume: 4, cost: 0.46 })
    expect(s.charged.service.volume).toBe(3)
    expect(s.freeServiceUsed).toBe(30)
    expect(s.freeFromAds).toBe(5)
    expect(s.totalVolume).toBe(54)
    expect(s.totalCost).toBe(10.94)
    expect(s.costUnavailable).toBe(false)
  })

  it('flags missing cost figures and buckets unknown categories as other', () => {
    const s = summarizePricing([{ pricing_category: 'REFERRAL_CONVERSION', pricing_type: 'REGULAR', volume: 7 }], null)
    expect(s.charged.other.volume).toBe(7)
    expect(s.costUnavailable).toBe(true)
    expect(s.totalCost).toBe(0)
  })

  it('is empty and not "unavailable" with no data', () => {
    const s = summarizePricing([], 'INR')
    expect(s.totalVolume).toBe(0)
    expect(s.costUnavailable).toBe(false)
  })

  it('sample data is labelled-ready and non-empty', () => {
    const s = sampleMetaCost()
    expect(s.totalVolume).toBeGreaterThan(0)
    expect(s.freeFromAds).toBe(113)
  })
})

describe('monthStartIst', () => {
  it('returns 1st of the month 00:00 IST', () => {
    // 2 Dec 2026 10:00 UTC -> 1 Dec 2026 00:00 IST = 30 Nov 18:30 UTC
    expect(monthStartIst(new Date('2026-12-02T10:00:00Z'))).toBe(Date.parse('2026-11-30T18:30:00Z') / 1000)
  })
  it('rolls into the new IST month before UTC does', () => {
    // 31 Dec 2026 20:00 UTC is already 1 Jan 2027 01:30 IST
    expect(monthStartIst(new Date('2026-12-31T20:00:00Z'))).toBe(Date.parse('2026-12-31T18:30:00Z') / 1000)
  })
})
