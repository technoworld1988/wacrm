import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  WINDOW_CLOSED_ERROR_CODE,
  assertServiceWindowOpen,
  checkServiceWindow,
  isServiceWindowOpen,
  isWindowClosedError,
} from './service-window'

const HOUR = 60 * 60 * 1000
const now = Date.parse('2026-12-01T12:00:00Z')
const ago = (ms: number) => new Date(now - ms).toISOString()

function db(conv: { last_inbound_at: string | null } | null, opts: { error?: boolean } = {}) {
  const inserts: Record<string, unknown>[] = []
  const client = {
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () =>
            opts.error ? { data: null, error: { message: 'boom' } } : { data: conv, error: null },
        }),
      }),
      insert: async (row: Record<string, unknown>) => {
        inserts.push({ table, ...row })
        return { error: null }
      },
    }),
  }
  return { client: client as unknown as SupabaseClient, inserts }
}

describe('isServiceWindowOpen', () => {
  it('is open within 24h (minus a 2 minute margin)', () => {
    expect(isServiceWindowOpen(ago(1 * HOUR), now)).toBe(true)
    expect(isServiceWindowOpen(ago(23.9 * HOUR), now)).toBe(true)
    expect(isServiceWindowOpen(ago(24 * HOUR - 60 * 1000), now)).toBe(false)
    expect(isServiceWindowOpen(ago(30 * HOUR), now)).toBe(false)
  })
  it('is closed when the customer never wrote', () => {
    expect(isServiceWindowOpen(null, now)).toBe(false)
    expect(isServiceWindowOpen('not a date', now)).toBe(false)
  })
})

describe('checkServiceWindow', () => {
  it('reads last_inbound_at', async () => {
    expect(await checkServiceWindow(db({ last_inbound_at: ago(2 * HOUR) }).client, 'c', now)).toBe(true)
    expect(await checkServiceWindow(db({ last_inbound_at: ago(48 * HOUR) }).client, 'c', now)).toBe(false)
  })
  it('fails open if the lookup fails (Meta still enforces the rule)', async () => {
    expect(await checkServiceWindow(db(null, { error: true }).client, 'c', now)).toBe(true)
    expect(await checkServiceWindow(db(null).client, 'c', now)).toBe(true)
  })
})

describe('assertServiceWindowOpen', () => {
  it('does nothing while the window is open', async () => {
    vi.useFakeTimers().setSystemTime(now)
    const { client, inserts } = db({ last_inbound_at: ago(1 * HOUR) })
    await expect(
      assertServiceWindowOpen(client, { conversationId: 'c', senderType: 'bot', contentType: 'text', contentText: 'Hi' }),
    ).resolves.toBeUndefined()
    expect(inserts).toHaveLength(0)
    vi.useRealTimers()
  })

  it('records a failed bubble and throws when closed', async () => {
    vi.useFakeTimers().setSystemTime(now)
    const { client, inserts } = db({ last_inbound_at: ago(30 * HOUR) })
    const err = await assertServiceWindowOpen(client, {
      conversationId: 'c',
      senderType: 'bot',
      contentType: 'text',
      contentText: 'Still interested?',
    }).catch((e) => e)
    expect(isWindowClosedError(err)).toBe(true)
    expect(inserts[0]).toMatchObject({
      table: 'messages',
      conversation_id: 'c',
      status: 'failed',
      error_code: WINDOW_CLOSED_ERROR_CODE,
      content_text: 'Still interested?',
    })
    vi.useRealTimers()
  })
})
