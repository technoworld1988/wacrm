import { describe, expect, it } from 'vitest'
import { embedSnippets, parseWebFormSettings } from './settings'

const ID = '11111111-1111-1111-1111-111111111111'

describe('parseWebFormSettings', () => {
  it('keeps only the keys sent and clears empty texts', () => {
    expect(parseWebFormSettings({ id: ID, title: '  Contact us ', intro: '', enabled: false, tag_id: '', daily_limit: 50 })).toEqual({
      ok: true,
      value: { id: ID, title: 'Contact us', intro: null, enabled: false, tag_id: null, daily_limit: 50 },
    })
  })
  it('accepts a welcome template with variables', () => {
    const r = parseWebFormSettings({ id: ID, welcome_template_name: 'web_hello', welcome_template_language: 'hi', welcome_variables: ['{{first_name}}'] })
    expect(r).toMatchObject({ ok: true, value: { welcome_template_name: 'web_hello', welcome_template_language: 'hi' } })
  })
  it('rejects bad input', () => {
    expect(parseWebFormSettings(null)).toEqual({ ok: false, error: 'invalid_body' })
    expect(parseWebFormSettings({ id: 'x' })).toEqual({ ok: false, error: 'invalid_form' })
    expect(parseWebFormSettings({ id: ID, name: '' })).toEqual({ ok: false, error: 'invalid_text' })
    expect(parseWebFormSettings({ id: ID, title: 'x'.repeat(121) })).toEqual({ ok: false, error: 'invalid_text' })
    expect(parseWebFormSettings({ id: ID, welcome_template_name: 'Bad Name' })).toEqual({ ok: false, error: 'invalid_template' })
    expect(parseWebFormSettings({ id: ID, daily_limit: 0 })).toEqual({ ok: false, error: 'invalid_limit' })
    expect(parseWebFormSettings({ id: ID, tag_id: 'nope' })).toEqual({ ok: false, error: 'invalid_tag' })
    expect(parseWebFormSettings({ id: ID, enabled: 'yes' })).toEqual({ ok: false, error: 'invalid_body' })
  })
})

describe('embedSnippets', () => {
  it('builds the link, iframe and HTML form for a key', () => {
    const s = embedSnippets('https://wcrm.in', 'abc')
    expect(s.link).toBe('https://wcrm.in/f/abc')
    expect(s.iframe).toContain('src="https://wcrm.in/f/abc?embed=1"')
    expect(s.html).toContain('action="https://wcrm.in/api/forms/abc"')
    expect(s.html).toContain('name="company_website"')
  })
})
