import { describe, expect, it, vi } from 'vitest'

vi.mock('./admin-client', () => ({ supabaseAdmin: () => ({}) }))

import { runSince } from './time-based'

describe('runSince', () => {
  it('uses the latest of last run, last edit and creation', () => {
    const since = runSince({
      trigger_config: { frequency: 'daily', time: '10:00', last_run_at: '2026-12-01T04:30:00Z' },
      updated_at: '2026-12-02T08:00:00Z',
      created_at: '2026-11-01T00:00:00Z',
    })
    expect(since.toISOString()).toBe('2026-12-02T08:00:00.000Z')
  })

  it('works before the first run', () => {
    const since = runSince({
      trigger_config: { frequency: 'daily', time: '10:00' },
      updated_at: '2026-12-02T08:00:00Z',
      created_at: '2026-12-02T08:00:00Z',
    })
    expect(since.toISOString()).toBe('2026-12-02T08:00:00.000Z')
  })
})
