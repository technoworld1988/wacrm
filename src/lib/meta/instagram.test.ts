import { describe, expect, it, vi } from 'vitest'

const adminState = vi.hoisted(() => ({ page: null as Record<string, unknown> | null }))
vi.mock('@/lib/automations/admin-client', () => ({
  supabaseAdmin: () => {
    const q: Record<string, unknown> = {}
    for (const k of ['from', 'select', 'eq', 'not', 'limit']) q[k] = () => q
    q.maybeSingle = async () => ({ data: adminState.page })
    return q
  },
}))
const graphPost = vi.hoisted(() => vi.fn(async () => ({ message_id: 'mid.1' })))
vi.mock('./graph', () => ({ graphGet: vi.fn(), graphPost }))
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (s: string) => `plain:${s}` }))

import { instagramWindowOpen, parseInstagramEvent, sendInstagramReply } from './instagram'

const IG = '17841400000000000'

describe('parseInstagramEvent', () => {
  it('reads a customer text message', () => {
    const p = parseInstagramEvent(IG, {
      sender: { id: '111' },
      recipient: { id: IG },
      timestamp: 1765380000000,
      message: { mid: 'm1', text: 'Price?' },
    })
    expect(p).toMatchObject({ mid: 'm1', igsid: '111', echo: false, contentType: 'text', text: 'Price?' })
  })

  it('stores echoes (sent from the Instagram app) against the customer', () => {
    const p = parseInstagramEvent(IG, {
      sender: { id: IG },
      recipient: { id: '111' },
      message: { mid: 'm2', text: 'Rs 500', is_echo: true },
    })
    expect(p).toMatchObject({ igsid: '111', echo: true })
  })

  it('reads an image', () => {
    const p = parseInstagramEvent(IG, {
      sender: { id: '111' },
      message: { mid: 'm3', attachments: [{ type: 'image', payload: { url: 'https://cdn/x.jpg' } }] },
    })
    expect(p).toMatchObject({ contentType: 'image', mediaUrl: 'https://cdn/x.jpg' })
  })

  it('ignores deleted and empty events', () => {
    expect(parseInstagramEvent(IG, { sender: { id: '1' }, message: { mid: 'm', is_deleted: true } })).toBeNull()
    expect(parseInstagramEvent(IG, { sender: { id: '1' } })).toBeNull()
  })
})

describe('instagramWindowOpen', () => {
  const now = new Date('2026-12-10T12:00:00Z')
  it('is open for 24 hours after the last customer message', () => {
    expect(instagramWindowOpen('2026-12-09T12:30:00Z', now)).toBe(true)
    expect(instagramWindowOpen('2026-12-09T11:59:00Z', now)).toBe(false)
    expect(instagramWindowOpen(null, now)).toBe(false)
  })
})

describe('sendInstagramReply', () => {
  const args = { accountId: 'a1', igsid: '111', lastInboundAt: new Date().toISOString(), messageType: 'text', text: 'Hi' }

  it('reads the Page with the service client (user client cannot see meta_pages) and sends', async () => {
    adminState.page = { page_id: 'p1', page_access_token: 'enc' }
    await expect(sendInstagramReply(undefined, args)).resolves.toBe('mid.1')
    expect(graphPost).toHaveBeenCalledWith('p1/messages', 'plain:enc', undefined, {
      recipient: { id: '111' },
      message: { text: 'Hi' },
    })
  })

  it('reports not_connected when the account has no Instagram Page', async () => {
    adminState.page = null
    await expect(sendInstagramReply(undefined, args)).rejects.toMatchObject({ code: 'not_connected' })
  })

  it('refuses outside the 24-hour window', async () => {
    adminState.page = { page_id: 'p1', page_access_token: 'enc' }
    await expect(
      sendInstagramReply(undefined, { ...args, lastInboundAt: '2020-01-01T00:00:00Z' }),
    ).rejects.toMatchObject({ code: 'window_closed' })
  })
})
