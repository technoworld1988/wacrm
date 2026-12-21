import { describe, expect, it } from 'vitest'
import { checkSubmission, HONEYPOT_FIELD, newPublicKey, PUBLIC_KEY_RE, STARTED_FIELD, toFieldMap, toLeadFieldData } from './input'

const NOW = 1_800_000_000_000

describe('checkSubmission', () => {
  it('accepts a normal enquiry and keeps extra fields', () => {
    const r = checkSubmission(
      { name: ' Priya ', phone: '98300 12345', email: 'Priya@X.com', message: 'Need a quote', city: 'Kolkata', [STARTED_FIELD]: String(NOW - 9000), page_url: 'https://shop.in/contact' },
      NOW,
    )
    expect(r).toEqual({
      ok: true,
      value: {
        name: 'Priya',
        phone: '98300 12345',
        email: 'priya@x.com',
        message: 'Need a quote',
        extra: { city: 'Kolkata' },
        pageUrl: 'https://shop.in/contact',
        redirect: null,
      },
    })
  })

  it('treats the hidden field and too-fast submissions as bots', () => {
    expect(checkSubmission({ name: 'x', phone: '9830012345', [HONEYPOT_FIELD]: 'http://spam' }, NOW)).toEqual({ ok: false, reason: 'spam' })
    expect(checkSubmission({ name: 'x', phone: '9830012345', [STARTED_FIELD]: String(NOW - 500) }, NOW)).toEqual({ ok: false, reason: 'too_fast' })
  })

  it('needs a phone or an email, and a valid email', () => {
    expect(checkSubmission({}, NOW)).toEqual({ ok: false, reason: 'empty' })
    expect(checkSubmission({ name: 'A', message: 'hi' }, NOW)).toEqual({ ok: false, reason: 'missing_contact' })
    expect(checkSubmission({ email: 'not-an-email' }, NOW)).toEqual({ ok: false, reason: 'bad_email' })
    expect(checkSubmission({ email: 'a@b.co' }, NOW).ok).toBe(true)
  })

  it('accepts common field names from clients\' own forms', () => {
    const r = checkSubmission({ your_name: 'Ravi', mobile: '+91 98300 11111', enquiry: 'Price?' }, NOW)
    expect(r.ok && r.value).toMatchObject({ name: 'Ravi', phone: '+91 98300 11111', message: 'Price?' })
  })

  it('only allows https redirects and http(s) page urls; drops odd keys and control characters', () => {
    const r = checkSubmission(
      { phone: '9830012345', redirect: 'javascript:alert(1)', page_url: 'ftp://x', 'bad<key>': 'x', note: 'a\u0000b' },
      NOW,
    )
    expect(r.ok && r.value).toMatchObject({ redirect: null, pageUrl: null, extra: { note: 'ab' } })
    const ok = checkSubmission({ phone: '9830012345', redirect: 'https://shop.in/thanks' }, NOW)
    expect(ok.ok && ok.value.redirect).toBe('https://shop.in/thanks')
  })

  it('caps the number of extra fields', () => {
    const raw: Record<string, string> = { phone: '9830012345' }
    for (let i = 0; i < 40; i++) raw[`q${i}`] = 'x'
    const r = checkSubmission(raw, NOW)
    expect(r.ok && Object.keys(r.value.extra)).toHaveLength(20)
  })
})

describe('helpers', () => {
  it('reads FormData and plain objects', () => {
    const fd = new FormData()
    fd.append('name', 'A')
    fd.append('name', 'B')
    expect(toFieldMap(fd)).toEqual({ name: 'A' })
    expect(toFieldMap({ a: 1 })).toEqual({ a: 1 })
    expect(toFieldMap(null)).toEqual({})
  })
  it('maps to lead answers', () => {
    expect(
      toLeadFieldData({ name: 'A', phone: '1', email: null, message: 'm', extra: { city: 'K' }, pageUrl: null, redirect: null }),
    ).toEqual([
      { name: 'full_name', values: ['A'] },
      { name: 'phone_number', values: ['1'] },
      { name: 'message', values: ['m'] },
      { name: 'city', values: ['K'] },
    ])
  })
  it('makes random 32-hex keys', () => {
    const a = newPublicKey()
    expect(a).toMatch(PUBLIC_KEY_RE)
    expect(newPublicKey()).not.toBe(a)
  })
})
