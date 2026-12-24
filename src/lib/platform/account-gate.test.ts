import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { PlanEndedError, accountIsRunning, assertAccountRunning, stoppedAccountIds, withoutAccounts } from './account-gate'

const NOW = new Date('2027-01-15T06:00:00Z')

function dbWith(row: unknown, error: { message: string } | null = null) {
  const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: row, error }) }
  return { from: () => q } as unknown as SupabaseClient
}

describe('accountIsRunning', () => {
  it.each([
    ['active, no end date', { status: 'active', plan_ends_at: null }, true],
    ['trial with days left', { status: 'trial', plan_ends_at: '2027-01-15T06:00:01Z' }, true],
    ['trial that just ended, before the daily job', { status: 'trial', plan_ends_at: '2027-01-15T06:00:00Z' }, false],
    ['paid plan that ended', { status: 'active', plan_ends_at: '2027-01-01T00:00:00Z' }, false],
    ['paused by hand', { status: 'paused', plan_ends_at: '2028-01-01T00:00:00Z' }, false],
    ['not activated yet', { status: 'pending', plan_ends_at: null }, false],
  ])('%s', async (_name, row, expected) => {
    expect(await accountIsRunning(dbWith(row), 'a', NOW)).toBe(expected)
  })

  it('never silences a paying client because the lookup failed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await accountIsRunning(dbWith(null, { message: 'down' }), 'a', NOW)).toBe(true)
    const broken = { from: () => { throw new Error('down') } } as unknown as SupabaseClient
    expect(await accountIsRunning(broken, 'a', NOW)).toBe(true)
    expect(await stoppedAccountIds(broken, NOW)).toEqual([])
  })
})

it('assertAccountRunning refuses a stopped client', async () => {
  await expect(assertAccountRunning(dbWith({ status: 'paused', plan_ends_at: null }), 'a')).rejects.toBeInstanceOf(PlanEndedError)
  await expect(assertAccountRunning(dbWith({ status: 'active', plan_ends_at: null }), 'a')).resolves.toBeUndefined()
})

it('withoutAccounts only filters when someone is stopped', () => {
  const not = vi.fn(() => 'filtered')
  const query = { not }
  expect(withoutAccounts(query, [])).toBe(query)
  expect(withoutAccounts(query, ['a', 'b'])).toBe('filtered')
  expect(not).toHaveBeenCalledWith('account_id', 'in', '(a,b)')
})
