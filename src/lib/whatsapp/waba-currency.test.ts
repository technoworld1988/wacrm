import { afterEach, describe, expect, it, vi } from 'vitest'
import { getWabaCurrency, wabaCurrencyStatus } from './meta-api'

afterEach(() => vi.unstubAllGlobals())

describe('wabaCurrencyStatus', () => {
  it('INR is ok, other currencies are wrong, none is unknown', () => {
    expect(wabaCurrencyStatus('INR')).toBe('ok')
    expect(wabaCurrencyStatus('USD')).toBe('wrong')
    expect(wabaCurrencyStatus(null)).toBe('unknown')
  })
})

describe('getWabaCurrency', () => {
  it('reads and normalises the currency field', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ currency: 'inr ', id: '1' })))
    vi.stubGlobal('fetch', fetchMock)
    await expect(getWabaCurrency({ wabaId: '123', accessToken: 't' })).resolves.toBe('INR')
    expect(String(fetchMock.mock.calls[0][0])).toContain('/123?fields=currency')
  })

  it('returns null when Meta has no currency or the call fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: '1' }))))
    await expect(getWabaCurrency({ wabaId: '1', accessToken: 't' })).resolves.toBeNull()
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 400 })))
    await expect(getWabaCurrency({ wabaId: '1', accessToken: 't' })).resolves.toBeNull()
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network')))
    await expect(getWabaCurrency({ wabaId: '1', accessToken: 't' })).resolves.toBeNull()
  })
})
