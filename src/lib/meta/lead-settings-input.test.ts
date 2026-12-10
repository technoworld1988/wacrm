import { describe, expect, it } from 'vitest'
import { parseLeadSettingsInput } from './lead-settings-input'

const id = '0b8f1c2e-1d2a-4f5b-9c3d-7e6f5a4b3c2d'

describe('parseLeadSettingsInput', () => {
  it('accepts a full setup', () => {
    const r = parseLeadSettingsInput({
      tag_id: id,
      followup_sequence_id: id,
      welcome_template_name: 'lead_welcome_v1',
      welcome_template_language: 'en_US',
      welcome_variables: ['{{first_name}}'],
    })
    expect(r.ok).toBe(true)
  })
  it('treats blanks as "none"', () => {
    const r = parseLeadSettingsInput({ tag_id: '', followup_sequence_id: null, welcome_template_name: '' })
    expect(r).toEqual({
      ok: true,
      value: { tag_id: null, followup_sequence_id: null, welcome_template_name: null, welcome_template_language: 'en_US', welcome_variables: [] },
    })
  })
  it('rejects bad values', () => {
    expect(parseLeadSettingsInput({ tag_id: 'x' })).toEqual({ ok: false, error: 'invalid_tag' })
    expect(parseLeadSettingsInput({ welcome_template_name: 'Bad Name' })).toEqual({ ok: false, error: 'invalid_template' })
    expect(parseLeadSettingsInput({ welcome_variables: 'x' })).toEqual({ ok: false, error: 'invalid_variables' })
    expect(parseLeadSettingsInput(null)).toEqual({ ok: false, error: 'invalid_body' })
  })
})
