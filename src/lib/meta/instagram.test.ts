import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/automations/admin-client', () => ({ supabaseAdmin: () => ({}) }))

import { instagramWindowOpen, parseInstagramEvent } from './instagram'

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
