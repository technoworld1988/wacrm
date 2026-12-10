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
const graphPost = vi.hoisted(() => vi.fn(async () => ({ message_id: 'm_out' })))
vi.mock('./graph', () => ({ graphGet: vi.fn(), graphPost }))
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (s: string) => `plain:${s}` }))

import { parseMessengerEvent, sendMessengerReply } from './messenger'

const PAGE = '1284795108061427'

describe('parseMessengerEvent', () => {
  it('reads a customer text message', () => {
    const p = parseMessengerEvent(PAGE, {
      sender: { id: '555' },
      recipient: { id: PAGE },
      timestamp: 1765380000000,
      message: { mid: 'm1', text: 'Is this available?' },
    })
    expect(p).toMatchObject({ mid: 'm1', psid: '555', echo: false, contentType: 'text', text: 'Is this available?' })
  })

  it('stores echoes (sent from the Page inbox) against the customer', () => {
    const p = parseMessengerEvent(PAGE, {
      sender: { id: PAGE },
      recipient: { id: '555' },
      message: { mid: 'm2', text: 'Yes', is_echo: true },
    })
    expect(p).toMatchObject({ psid: '555', echo: true })
  })

  it('stores a tapped button (postback) as the customer’s text', () => {
    const p = parseMessengerEvent(PAGE, {
      sender: { id: '555' },
      recipient: { id: PAGE },
      timestamp: 1765380000000,
      postback: { title: 'Get started', payload: 'GET_STARTED', mid: 'pb1' },
    })
    expect(p).toMatchObject({ mid: 'pb1', psid: '555', echo: false, text: 'Get started' })
  })

  it('ignores read and delivery receipts', () => {
    expect(parseMessengerEvent(PAGE, { sender: { id: '555' }, recipient: { id: PAGE }, read: { watermark: 1 } })).toBeNull()
    expect(parseMessengerEvent(PAGE, { sender: { id: '555' }, recipient: { id: PAGE }, delivery: { mids: ['x'] } })).toBeNull()
  })

  it('labels unsupported messages as Messenger, not Instagram', () => {
    const p = parseMessengerEvent(PAGE, {
      sender: { id: '555' },
      recipient: { id: PAGE },
      message: { mid: 'm3', is_unsupported: true },
    })
    expect(p?.text).toBe('[Message type not supported by Messenger API]')
  })
})

describe('sendMessengerReply', () => {
  const args = { accountId: 'a1', psid: '555', lastInboundAt: new Date().toISOString(), messageType: 'text', text: 'Hi' }

  it('sends a RESPONSE through the Page using the service client', async () => {
    adminState.page = { page_id: PAGE, page_access_token: 'enc' }
    await expect(sendMessengerReply(undefined, args)).resolves.toBe('m_out')
    expect(graphPost).toHaveBeenCalledWith(`${PAGE}/messages`, 'plain:enc', undefined, {
      recipient: { id: '555' },
      messaging_type: 'RESPONSE',
      message: { text: 'Hi' },
    })
  })

  it('reports not_connected when Messenger is off or no Page', async () => {
    adminState.page = null
    await expect(sendMessengerReply(undefined, args)).rejects.toMatchObject({ code: 'not_connected' })
  })

  it('refuses outside the 24-hour window', async () => {
    adminState.page = { page_id: PAGE, page_access_token: 'enc' }
    await expect(
      sendMessengerReply(undefined, { ...args, lastInboundAt: '2020-01-01T00:00:00Z' }),
    ).rejects.toMatchObject({ code: 'window_closed' })
  })
})
