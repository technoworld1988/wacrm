import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/automations/admin-client', () => ({ supabaseAdmin: () => ({}) }))

import { followingRun } from './scheduled'

const row = (scheduled_at: string, repeat: 'none' | 'weekly' | 'monthly', anchorDay?: number) => ({
  scheduled_at,
  audience_filter: { type: 'all' as const, schedule: { repeat, anchorDay } },
})

describe('followingRun', () => {
  it('returns nothing for a one-off schedule', () => {
    expect(followingRun(row('2026-12-05T04:30:00Z', 'none'), new Date('2026-12-05T04:31:00Z'))).toBeNull()
  })

  it('moves a weekly schedule on by seven days', () => {
    const next = followingRun(row('2026-12-05T04:30:00Z', 'weekly'), new Date('2026-12-05T04:31:00Z'))
    expect(next?.toISOString()).toBe('2026-12-12T04:30:00.000Z')
  })

  it('skips occurrences that were missed while the server was down', () => {
    const next = followingRun(row('2026-12-05T04:30:00Z', 'weekly'), new Date('2026-12-20T00:00:00Z'))
    expect(next?.toISOString()).toBe('2026-12-26T04:30:00.000Z')
  })

  it('keeps a monthly schedule on its chosen day after a short month', () => {
    // 31 Jan 10:00 IST → 28 Feb → back to 31 Mar
    const feb = followingRun(row('2027-01-31T04:30:00Z', 'monthly', 31), new Date('2027-01-31T05:00:00Z'))
    expect(feb?.toISOString()).toBe('2027-02-28T04:30:00.000Z')
    const mar = followingRun(row(feb!.toISOString(), 'monthly', 31), new Date('2027-02-28T05:00:00Z'))
    expect(mar?.toISOString()).toBe('2027-03-31T04:30:00.000Z')
  })
})
