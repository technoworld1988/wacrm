import { describe, expect, it } from 'vitest'
import { parseWishSettingsInput } from './input'

describe('parseWishSettingsInput', () => {
  it('accepts a full form', () => {
    const r = parseWishSettingsInput({
      enabled: true,
      send_hour: 10,
      birthday_template_name: 'birthday_wish',
      birthday_template_language: 'en',
      birthday_variables: ['{{first_name}}'],
      anniversary_template_name: '',
    })
    expect(r).toEqual({
      ok: true,
      value: {
        enabled: true,
        send_hour: 10,
        birthday_template_name: 'birthday_wish',
        birthday_template_language: 'en',
        birthday_variables: ['{{first_name}}'],
        anniversary_template_name: null,
        anniversary_template_language: 'en_US',
        anniversary_variables: [],
      },
    })
  })
  it('rejects empty variables, bad hours and junk', () => {
    expect(parseWishSettingsInput({ birthday_template_name: 'x', birthday_variables: [' '] })).toEqual({ ok: false, error: 'variableRequired' })
    expect(parseWishSettingsInput({ send_hour: 6 })).toEqual({ ok: false, error: 'hourInvalid' })
    expect(parseWishSettingsInput({ send_hour: 20 })).toEqual({ ok: false, error: 'hourInvalid' })
    expect(parseWishSettingsInput(null)).toEqual({ ok: false, error: 'invalid' })
    expect(parseWishSettingsInput([])).toEqual({ ok: false, error: 'invalid' })
  })
})
