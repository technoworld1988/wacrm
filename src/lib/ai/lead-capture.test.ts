import { describe, expect, it } from 'vitest'
import { budgetField, buildLeadInstruction, cleanLeadFields, extractLead, parseAmount } from './lead-capture'
import { parseGeneration } from './generate'
import { buildSystemPrompt } from './defaults'

const FIELDS = ['Name', 'Budget', 'Requirement']

describe('extractLead', () => {
  it('takes the details and removes the marker from the reply', () => {
    const raw = 'Namaste Priya ji! 2BHK ₹48 lakh se. Aapka budget kitna hai?\n[[LEAD {"Name": "Priya", "Requirement": "2BHK"}]]'
    expect(extractLead(raw, FIELDS)).toEqual({
      text: 'Namaste Priya ji! 2BHK ₹48 lakh se. Aapka budget kitna hai?',
      lead: { Name: 'Priya', Requirement: '2BHK' },
    })
  })
  it('matches field names case-insensitively and drops unknown keys and empty values', () => {
    expect(extractLead('ok [[LEAD {"budget": 4800000, "phone": "x", "name": " "}]]', FIELDS)).toEqual({
      text: 'ok',
      lead: { Budget: '4800000' },
    })
  })
  it('never leaks a broken or unterminated marker to the customer', () => {
    expect(extractLead('Sure!\n[[LEAD {"Name": "Pri', FIELDS)).toEqual({ text: 'Sure!', lead: null })
    expect(extractLead('Sure! [[LEAD not json]]', FIELDS)).toEqual({ text: 'Sure!', lead: null })
  })
  it('merges several markers', () => {
    expect(extractLead('a [[LEAD {"Name":"A"}]] b [[LEAD {"Budget":"50k"}]]', FIELDS).lead).toEqual({ Name: 'A', Budget: '50k' })
  })
})

describe('parseGeneration with lead capture', () => {
  it('strips the marker even when lead capture is off, but reports nothing', () => {
    const r = parseGeneration('Hi [[LEAD {"Name":"A"}]]')
    expect(r).toEqual({ text: 'Hi', handoff: false, usage: null })
  })
  it('reports the lead on a handoff turn too', () => {
    expect(parseGeneration('[[HANDOFF]]\n[[LEAD {"Name":"Amit"}]]', null, FIELDS)).toMatchObject({
      text: '',
      handoff: true,
      lead: { Name: 'Amit' },
    })
  })
})

describe('parseAmount', () => {
  it.each([
    ['₹48 lakh', 4_800_000],
    ['48L', 4_800_000],
    ['1.2 crore', 12_000_000],
    ['1.5cr', 15_000_000],
    ['50k', 50_000],
    ['Rs. 2,50,000', 250_000],
    ['2-3 lakh', 200_000],
    ['around 75 thousand', 75_000],
    ['45 lacs', 4_500_000],
  ])('%s → %d', (input, n) => expect(parseAmount(input)).toBe(n))
  it('returns null when there is no amount', () => {
    expect(parseAmount('not decided')).toBeNull()
    expect(parseAmount('0')).toBeNull()
  })
})

describe('settings helpers', () => {
  it('cleans field lists', () => {
    expect(cleanLeadFields(['Name', 'name', ' Budget ', '[[x]]', 5, ''])).toEqual(['Name', 'Budget', 'x'])
    expect(cleanLeadFields(null)).toEqual(['Name', 'Budget', 'Requirement'])
    expect(cleanLeadFields(Array.from({ length: 12 }, (_, i) => `F${i}`))).toHaveLength(8)
  })
  it('finds the budget field', () => {
    expect(budgetField(FIELDS)).toBe('Budget')
    expect(budgetField(['Name', 'Price range'])).toBe('Price range')
    expect(budgetField(['Name'])).toBeNull()
  })
})

describe('prompt', () => {
  it('lists what is known and missing, only in auto-reply mode', () => {
    const p = buildLeadInstruction(FIELDS, { Name: 'Priya' })
    expect(p).toContain('Already known (do not ask again): Name: Priya')
    expect(p).toContain('Still missing: Budget, Requirement')
    expect(p).toContain('[[LEAD')
    const auto = buildSystemPrompt({ userPrompt: null, mode: 'auto_reply', leadCapture: { fields: FIELDS, known: {} } })
    expect(auto).toContain('Lead details:')
    const draft = buildSystemPrompt({ userPrompt: null, mode: 'draft', leadCapture: { fields: FIELDS, known: {} } })
    expect(draft).not.toContain('Lead details:')
  })
  it('stops asking when everything is known', () => {
    expect(buildLeadInstruction(['Name'], { Name: 'A' })).toContain('All details are known')
  })
})
