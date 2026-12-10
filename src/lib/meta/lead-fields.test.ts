import { describe, expect, it } from 'vitest'
import { normalizeLeadPhone, parseLeadFields, renderLeadVariable } from './lead-fields'

describe('parseLeadFields', () => {
  it('reads the standard questions and keeps every answer', () => {
    const p = parseLeadFields([
      { name: 'full_name', values: ['Priya Sen'] },
      { name: 'phone_number', values: ['+91 98300 12345'] },
      { name: 'email', values: ['priya@example.com'] },
      { name: 'which_service?', values: ['Kitchen'] },
    ])
    expect(p.fullName).toBe('Priya Sen')
    expect(p.firstName).toBe('Priya')
    expect(p.phone).toBe('919830012345')
    expect(p.email).toBe('priya@example.com')
    expect(p.answers).toHaveLength(4)
  })

  it('joins first and last name when there is no full name', () => {
    const p = parseLeadFields([
      { name: 'first_name', values: ['Amit'] },
      { name: 'last_name', values: ['Das'] },
    ])
    expect(p.fullName).toBe('Amit Das')
    expect(p.firstName).toBe('Amit')
    expect(p.phone).toBeNull()
  })

  it('copes with missing data', () => {
    expect(parseLeadFields(undefined).answers).toEqual([])
  })
})

describe('normalizeLeadPhone', () => {
  it('adds India code to 10-digit numbers', () => {
    expect(normalizeLeadPhone('98300 12345')).toBe('919830012345')
    expect(normalizeLeadPhone('098300 12345')).toBe('919830012345')
  })
  it('keeps international numbers', () => {
    expect(normalizeLeadPhone('+971 50 123 4567')).toBe('971501234567')
    expect(normalizeLeadPhone('919830012345')).toBe('919830012345')
  })
  it('rejects junk', () => {
    expect(normalizeLeadPhone('12345')).toBeNull()
    expect(normalizeLeadPhone('')).toBeNull()
  })
})

describe('renderLeadVariable', () => {
  const v = { name: 'Priya Sen', firstName: 'Priya', formName: 'Kitchen offer', phone: '919830012345' }
  it('fills placeholders', () => {
    expect(renderLeadVariable('{{first_name}}', v)).toBe('Priya')
    expect(renderLeadVariable('Thanks for the {{form}} enquiry', v)).toBe('Thanks for the Kitchen offer enquiry')
  })
  it('never returns an empty parameter', () => {
    expect(renderLeadVariable('{{name}}', { name: null, firstName: null, formName: null, phone: null })).toBe('there')
  })
})
