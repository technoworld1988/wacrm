import { describe, expect, it } from 'vitest'
import { answerLabel, customAnswerFields, parseLeadFormSettingsInput, resolveLeadActions } from './lead-form-settings'

const defaults = {
  tag_id: 'tagD',
  welcome_template_name: 'hello',
  welcome_template_language: 'en_US',
  welcome_variables: ['{{first_name}}'],
  followup_sequence_id: 'seqD',
}
const form = {
  form_id: '1',
  form_name: 'F',
  tag_id: null,
  welcome_mode: 'default' as const,
  welcome_template_name: null,
  welcome_template_language: 'en_US',
  welcome_variables: [],
  followup_mode: 'default' as const,
  followup_sequence_id: null,
}
const UUID = '11111111-1111-1111-1111-111111111111'

describe('resolveLeadActions', () => {
  it('no form row = the defaults', () => {
    expect(resolveLeadActions(defaults, null)).toEqual({
      tagId: 'tagD',
      welcome: { name: 'hello', language: 'en_US', variables: ['{{first_name}}'] },
      sequenceId: 'seqD',
    })
  })
  it('form choices override, "none" switches off', () => {
    const r = resolveLeadActions(defaults, {
      ...form,
      tag_id: 'tagF',
      welcome_mode: 'custom',
      welcome_template_name: 'kitchen',
      welcome_template_language: 'hi',
      welcome_variables: ['{{name}}'],
      followup_mode: 'none',
    })
    expect(r).toEqual({ tagId: 'tagF', welcome: { name: 'kitchen', language: 'hi', variables: ['{{name}}'] }, sequenceId: null })
    expect(resolveLeadActions(defaults, { ...form, welcome_mode: 'none' }).welcome).toBeNull()
    expect(resolveLeadActions(null, { ...form, followup_mode: 'custom', followup_sequence_id: 'seqF' }).sequenceId).toBe('seqF')
  })
})

describe('parseLeadFormSettingsInput', () => {
  it('accepts a full custom form and clears unused fields', () => {
    const ok = parseLeadFormSettingsInput({
      form_id: '1828657555087756',
      form_name: 'Test',
      tag_id: UUID,
      welcome_mode: 'custom',
      welcome_template_name: 'lead_hi',
      welcome_template_language: 'hi',
      welcome_variables: ['{{first_name}}'],
      followup_mode: 'none',
      followup_sequence_id: UUID,
    })
    expect(ok).toMatchObject({ ok: true, value: { welcome_template_name: 'lead_hi', followup_sequence_id: null } })
    const def = parseLeadFormSettingsInput({ form_id: '1', welcome_template_name: 'x', welcome_variables: ['a'] })
    expect(def).toMatchObject({ ok: true, value: { welcome_mode: 'default', welcome_template_name: null, welcome_variables: [] } })
  })
  it('rejects bad input', () => {
    expect(parseLeadFormSettingsInput({ form_id: 'abc' })).toEqual({ ok: false, error: 'invalid_form' })
    expect(parseLeadFormSettingsInput({ form_id: '1', welcome_mode: 'x' })).toEqual({ ok: false, error: 'invalid_mode' })
    expect(parseLeadFormSettingsInput({ form_id: '1', welcome_mode: 'custom' })).toEqual({ ok: false, error: 'invalid_template' })
    expect(parseLeadFormSettingsInput({ form_id: '1', followup_mode: 'custom' })).toEqual({ ok: false, error: 'invalid_sequence' })
    expect(parseLeadFormSettingsInput({ form_id: '1', tag_id: 'nope' })).toEqual({ ok: false, error: 'invalid_tag' })
  })
})

describe('custom answers', () => {
  it('labels question keys readably', () => {
    expect(answerLabel('preferred_budget?')).toBe('Preferred budget')
    expect(answerLabel('when-to-call')).toBe('When to call')
  })
  it('skips name/phone/email and empty answers, dedupes labels', () => {
    expect(
      customAnswerFields([
        { name: 'full_name', values: ['A'] },
        { name: 'phone_number', values: ['1'] },
        { name: 'email', values: ['a@b.c'] },
        { name: 'city', values: ['Kolkata'] },
        { name: 'City', values: ['Howrah'] },
        { name: 'notes', values: [] },
        { name: 'rooms', values: ['2', '3'] },
      ]),
    ).toEqual([
      { label: 'City', value: 'Kolkata' },
      { label: 'Rooms', value: '2, 3' },
    ])
  })
})
