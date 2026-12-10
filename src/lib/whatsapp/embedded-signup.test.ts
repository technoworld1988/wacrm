import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildEmbeddedSignupExtras,
  derivePhonePin,
  exchangeCodeForBusinessToken,
  getEmbeddedSignupPublicConfig,
  onboardEmbeddedSignup,
  parseEmbeddedSignupEvent,
  type OnboardDeps,
} from './embedded-signup'

describe('getEmbeddedSignupPublicConfig', () => {
  it('is disabled until every setting exists (so live site is unchanged)', () => {
    const cfg = getEmbeddedSignupPublicConfig({ META_PLATFORM_APP_ID: '1167856762848647' })
    expect(cfg.enabled).toBe(false)
    expect(cfg.missing).toEqual(['META_EMBEDDED_SIGNUP_CONFIG_ID', 'META_PLATFORM_APP_SECRET'])
  })

  it('is enabled when app id, config id and secret are set', () => {
    const cfg = getEmbeddedSignupPublicConfig({
      META_PLATFORM_APP_ID: '1',
      META_EMBEDDED_SIGNUP_CONFIG_ID: '2',
      META_PLATFORM_APP_SECRET: 'abc',
    })
    expect(cfg.enabled).toBe(true)
    expect(cfg.missing).toEqual([])
  })

  it('opts out of coexistence on v5', () => {
    expect(buildEmbeddedSignupExtras()).toEqual({
      version: 'v5',
      features: [{ name: 'whatsapp_business_app_onboarding', enabled: false }],
    })
  })
})

describe('parseEmbeddedSignupEvent', () => {
  it('parses a finish event (string payload)', () => {
    const ev = parseEmbeddedSignupEvent(
      JSON.stringify({
        type: 'WA_EMBEDDED_SIGNUP',
        event: 'FINISH',
        data: { waba_id: '524126980791429', phone_number_id: '106540352242922', business_id: '27' },
      }),
    )
    expect(ev).toEqual({
      kind: 'finish',
      wabaId: '524126980791429',
      phoneNumberId: '106540352242922',
      businessId: '27',
      coexistence: false,
    })
  })

  it('flags coexistence finishes', () => {
    const ev = parseEmbeddedSignupEvent({
      type: 'WA_EMBEDDED_SIGNUP',
      event: 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING',
      data: { waba_id: '5' },
    })
    expect(ev).toMatchObject({ kind: 'finish', coexistence: true, phoneNumberId: null })
  })

  it('parses cancel and error events', () => {
    expect(
      parseEmbeddedSignupEvent({
        type: 'WA_EMBEDDED_SIGNUP',
        event: 'CANCEL',
        data: { current_step: 'PHONE_NUMBER_SETUP' },
      }),
    ).toEqual({ kind: 'cancel', step: 'PHONE_NUMBER_SETUP' })
    expect(
      parseEmbeddedSignupEvent({
        type: 'WA_EMBEDDED_SIGNUP',
        event: 'ERROR',
        data: { error_message: 'Bad name', error_code: 524126, session_id: 'f3' },
      }),
    ).toEqual({ kind: 'error', message: 'Bad name', code: '524126', sessionId: 'f3' })
  })

  it('ignores unrelated or malformed messages', () => {
    expect(parseEmbeddedSignupEvent('not json')).toBeNull()
    expect(parseEmbeddedSignupEvent({ type: 'OTHER' })).toBeNull()
    expect(
      parseEmbeddedSignupEvent({ type: 'WA_EMBEDDED_SIGNUP', event: 'FINISH', data: { waba_id: 'abc' } }),
    ).toBeNull()
  })
})

describe('derivePhonePin', () => {
  it('is 6 digits and stable for the same number', () => {
    const a = derivePhonePin('106540352242922', 'k')
    expect(a).toMatch(/^\d{6}$/)
    expect(derivePhonePin('106540352242922', 'k')).toBe(a)
    expect(derivePhonePin('106540352242923', 'k')).not.toBe(a)
  })
  it('refuses an empty secret', () => {
    expect(() => derivePhonePin('1', '')).toThrow()
  })
})

describe('exchangeCodeForBusinessToken', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('calls oauth/access_token and returns the token', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ access_token: 'BIZ', token_type: 'bearer' })))
    vi.stubGlobal('fetch', fetchMock)
    await expect(
      exchangeCodeForBusinessToken({ code: 'C', appId: 'A', appSecret: 'S' }),
    ).resolves.toBe('BIZ')
    const url = new URL(fetchMock.mock.calls[0][0])
    expect(url.pathname).toMatch(/\/oauth\/access_token$/)
    expect(url.searchParams.get('client_id')).toBe('A')
    expect(url.searchParams.get('code')).toBe('C')
    expect(url.searchParams.has('redirect_uri')).toBe(false)
  })

  it('sends an empty redirect_uri for JS SDK codes when asked', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ access_token: 'U' })))
    vi.stubGlobal('fetch', fetchMock)
    await exchangeCodeForBusinessToken({ code: 'C', appId: 'A', appSecret: 'S', redirectUri: '' })
    const url = new URL(fetchMock.mock.calls[0][0])
    expect(url.searchParams.has('redirect_uri')).toBe(true)
    expect(url.searchParams.get('redirect_uri')).toBe('')
  })

  it('throws a MetaApiError on failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: { message: 'Code expired', code: 100 } }), { status: 400 }),
      ),
    )
    await expect(
      exchangeCodeForBusinessToken({ code: 'C', appId: 'A', appSecret: 'S' }),
    ).rejects.toMatchObject({ name: 'MetaApiError', message: 'Code expired', code: 100 })
  })
})

function deps(over: Partial<OnboardDeps> = {}): OnboardDeps {
  return {
    exchangeCode: vi.fn().mockResolvedValue('TOKEN'),
    listNumbers: vi.fn().mockResolvedValue([{ id: '111', display_phone_number: '+91 90000 00000' }]),
    subscribe: vi.fn().mockResolvedValue(undefined),
    register: vi.fn().mockResolvedValue({ success: true }),
    derivePin: vi.fn().mockReturnValue('123456'),
    numberClaimedElsewhere: vi.fn().mockResolvedValue(false),
    ...over,
  }
}

describe('onboardEmbeddedSignup', () => {
  const input = { code: 'C', wabaId: '999', phoneNumberId: '111', coexistence: false }

  it('runs exchange → list → subscribe → register', async () => {
    const d = deps()
    const r = await onboardEmbeddedSignup(input, d)
    expect(r).toMatchObject({
      ok: true,
      phoneNumberId: '111',
      accessToken: 'TOKEN',
      registered: true,
      registrationError: null,
    })
    expect(d.subscribe).toHaveBeenCalledWith('999', 'TOKEN')
    expect(d.register).toHaveBeenCalledWith('111', 'TOKEN', '123456')
  })

  it('stops if the code cannot be exchanged', async () => {
    const d = deps({ exchangeCode: vi.fn().mockRejectedValue(new Error('expired')) })
    const r = await onboardEmbeddedSignup(input, d)
    expect(r).toMatchObject({ ok: false, step: 'exchange_code' })
    expect(d.subscribe).not.toHaveBeenCalled()
  })

  it('rejects a number not under the WABA', async () => {
    const r = await onboardEmbeddedSignup({ ...input, phoneNumberId: '222' }, deps())
    expect(r).toMatchObject({ ok: false, step: 'no_phone_number' })
  })

  it('uses the only number when the popup gave none', async () => {
    const r = await onboardEmbeddedSignup({ ...input, phoneNumberId: null }, deps())
    expect(r).toMatchObject({ ok: true, phoneNumberId: '111' })
  })

  it('refuses a number already used by another account', async () => {
    const d = deps({ numberClaimedElsewhere: vi.fn().mockResolvedValue(true) })
    const r = await onboardEmbeddedSignup(input, d)
    expect(r).toMatchObject({ ok: false, step: 'number_claimed' })
    expect(d.subscribe).not.toHaveBeenCalled()
  })

  it('fails if the webhook subscription fails', async () => {
    const r = await onboardEmbeddedSignup(
      input,
      deps({ subscribe: vi.fn().mockRejectedValue(new Error('nope')) }),
    )
    expect(r).toMatchObject({ ok: false, step: 'subscribe_waba' })
  })

  it('saves with an error when /register fails (retryable)', async () => {
    const r = await onboardEmbeddedSignup(
      input,
      deps({ register: vi.fn().mockRejectedValue(new Error('PIN mismatch')) }),
    )
    expect(r).toMatchObject({ ok: true, registered: false, registrationError: 'PIN mismatch' })
  })

  it('skips /register for coexistence numbers', async () => {
    const d = deps()
    const r = await onboardEmbeddedSignup({ ...input, coexistence: true }, d)
    expect(r).toMatchObject({ ok: true, registered: true })
    expect(d.register).not.toHaveBeenCalled()
  })
})
