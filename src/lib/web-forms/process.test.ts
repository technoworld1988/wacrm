import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

const sent: Record<string, unknown>[] = []
const automations: unknown[] = []
const tagged: Record<string, unknown>[] = []
const enrolled: unknown[] = []

vi.mock('@/lib/automations/admin-client', () => ({ supabaseAdmin: () => ({}) }))
vi.mock('@/lib/automations/meta-send', () => ({
  engineSendTemplate: vi.fn(async (a: Record<string, unknown>) => {
    if (a.templateName === 'broken') throw new Error('template not approved')
    sent.push(a)
    return { whatsapp_message_id: 'wamid' }
  }),
}))
vi.mock('@/lib/automations/engine', () => ({ runAutomationsForTrigger: vi.fn(async (a: unknown) => void automations.push(a)) }))
vi.mock('@/lib/api/v1/contacts', () => ({ resolveAuditUserId: async () => 'owner' }))
vi.mock('@/lib/contacts/tag-events', () => ({
  addContactTagAndDispatch: vi.fn(async (a: Record<string, unknown>) => void tagged.push(a)),
}))
vi.mock('@/lib/followups/engine', () => ({
  enrollContact: vi.fn(async (a: unknown) => void enrolled.push(a)),
  autoEnrollNewContact: vi.fn(async () => undefined),
}))
vi.mock('@/lib/whatsapp/resolve-conversation', () => ({ findOrCreateConversationRow: async () => ({ id: 'conv1' }) }))
vi.mock('@/lib/contacts/dedupe', () => ({
  findExistingContact: async (_db: unknown, _a: string, phone: string) =>
    phone === '919999999999' ? { id: 'existing', phone } : null,
  isUniqueViolation: (e: { code?: string } | null) => e?.code === '23505',
}))

import { processWebFormSubmission, IP_LIMIT } from './process'

type Row = Record<string, unknown>
let seq = 0

/** Just enough of the Supabase query builder for this module. */
function fakeDb(seed: Record<string, Row[]>) {
  const tables: Record<string, Row[]> = {
    web_forms: [], web_form_submissions: [], contacts: [], tags: [], contact_tags: [],
    custom_fields: [], contact_custom_values: [], ...seed,
  }
  const db = {
    from(table: string) {
      const eqs: [string, unknown][] = []
      const ilikes: [string, string][] = []
      let gte: [string, string] | null = null
      let countMode = false
      let pending: { kind: 'select' | 'insert' | 'update' | 'upsert'; row?: Row } = { kind: 'select' }
      const rows = () =>
        tables[table].filter(
          (r) =>
            eqs.every(([k, v]) => r[k] === v) &&
            ilikes.every(([k, v]) => String(r[k] ?? '').toLowerCase() === v.toLowerCase()) &&
            (!gte || String(r[gte[0]] ?? '') >= gte[1]),
        )
      const api: Record<string, unknown> = {
        select: (_c?: string, opts?: { count?: string }) => {
          if (opts?.count) countMode = true
          return api
        },
        eq: (k: string, v: unknown) => (eqs.push([k, v]), api),
        ilike: (k: string, v: string) => (ilikes.push([k, v]), api),
        gte: (k: string, v: string) => ((gte = [k, v]), api),
        limit: () => api,
        insert: (row: Row) => ((pending = { kind: 'insert', row }), api),
        update: (row: Row) => ((pending = { kind: 'update', row }), api),
        upsert: (row: Row) => ((pending = { kind: 'upsert', row }), api),
        maybeSingle: async () => {
          if (pending.kind === 'insert') {
            const row = { id: `${table}-${++seq}`, created_at: new Date(NOW).toISOString(), ...pending.row }
            tables[table].push(row)
            return { data: row, error: null }
          }
          return { data: rows()[0] ?? null, error: null }
        },
        then: (resolve: (v: unknown) => unknown) => {
          if (pending.kind === 'update') for (const r of rows()) Object.assign(r, pending.row)
          if (pending.kind === 'upsert') tables[table].push({ ...pending.row })
          if (pending.kind === 'insert') tables[table].push({ id: `${table}-${++seq}`, ...pending.row })
          return resolve(countMode ? { count: rows().length, error: null } : { data: rows(), error: null })
        },
      }
      return api
    },
  }
  return { db: db as unknown as SupabaseClient, tables }
}

const NOW = Date.parse('2026-12-21T10:00:00Z')
const KEY = '0123456789abcdef0123456789abcdef'
const form = {
  id: 'form1',
  account_id: 'a1',
  name: 'Kitchen enquiry',
  public_key: KEY,
  enabled: true,
  success_message: 'Thanks!',
  tag_id: null,
  welcome_template_name: 'web_hello',
  welcome_template_language: 'en_US',
  welcome_variables: ['{{first_name}}', '{{form}}'],
  followup_sequence_id: 'seq1',
  daily_limit: 200,
}
const human = { name: 'Priya Sen', phone: '98300 12345', message: 'Need modular kitchen', budget: '2 lakh', _started: String(NOW - 20_000) }
const run = (db: SupabaseClient, raw: Record<string, unknown> = human, ip = '1.2.3.4') =>
  processWebFormSubmission({ publicKey: KEY, raw, ip, now: NOW }, db)

beforeEach(() => {
  sent.length = 0
  automations.length = 0
  tagged.length = 0
  enrolled.length = 0
})

describe('processWebFormSubmission', () => {
  it('saves the contact, tags it, sends the welcome WhatsApp and starts the sequence', async () => {
    const { db, tables } = fakeDb({ web_forms: [{ ...form }] })
    const out = await run(db)
    expect(out).toMatchObject({ status: 'ok', successMessage: 'Thanks!' })
    expect(tables.contacts[0]).toMatchObject({ account_id: 'a1', phone: '919830012345', name: 'Priya Sen' })
    expect(tables.tags[0]).toMatchObject({ name: 'Website enquiry' })
    expect(tagged[0]).toMatchObject({ contactId: tables.contacts[0].id, context: { vars: { lead_source: 'website_form' } } })
    expect(automations).toHaveLength(1)
    expect(sent[0]).toMatchObject({ templateName: 'web_hello', params: ['Priya', 'Kitchen enquiry'] })
    expect(enrolled[0]).toMatchObject({ sequenceId: 'seq1' })
    expect(tables.web_form_submissions[0]).toMatchObject({ status: 'messaged', phone: '919830012345', extra: { budget: '2 lakh' } })
    // Custom questions land in custom fields.
    expect(tables.custom_fields.map((f) => f.field_name)).toEqual(expect.arrayContaining(['Message', 'Budget']))
  })

  it('reuses an existing contact and does not fire "new contact" automations', async () => {
    const { db, tables } = fakeDb({ web_forms: [{ ...form }] })
    await run(db, { ...human, phone: '+91 99999 99999' })
    expect(tables.contacts).toHaveLength(0)
    expect(automations).toHaveLength(0)
    expect(sent[0]).toMatchObject({ contactId: 'existing' })
  })

  it('sends at most one welcome per phone per day', async () => {
    const { db, tables } = fakeDb({ web_forms: [{ ...form }] })
    await run(db, human, '1.1.1.1')
    await run(db, human, '2.2.2.2')
    expect(sent).toHaveLength(1)
    expect(tables.web_form_submissions.map((s) => s.status)).toEqual(['messaged', 'saved'])
  })

  it('keeps an email-only enquiry as a "No WhatsApp" contact', async () => {
    const { db, tables } = fakeDb({ web_forms: [{ ...form }] })
    const out = await run(db, { name: 'Amit', email: 'Amit@X.com', _started: String(NOW - 9000) })
    expect(out.status).toBe('ok')
    expect(tables.contacts[0]).toMatchObject({ phone: '', email: 'amit@x.com' })
    expect(tables.tags.map((t) => t.name)).toEqual(expect.arrayContaining(['Website enquiry', 'No WhatsApp']))
    expect(tables.web_form_submissions[0]).toMatchObject({ status: 'no_phone' })
    expect(sent).toHaveLength(0)
  })

  it('pretends to accept bots but saves nothing', async () => {
    const { db, tables } = fakeDb({ web_forms: [{ ...form }] })
    expect(await run(db, { ...human, company_website: 'x' })).toMatchObject({ status: 'ok', submissionId: null })
    expect(await run(db, { ...human, _started: String(NOW - 300) })).toMatchObject({ status: 'ok', submissionId: null })
    expect(tables.web_form_submissions).toHaveLength(0)
    expect(sent).toHaveLength(0)
  })

  it('limits one visitor and the whole form per day', async () => {
    const { db } = fakeDb({ web_forms: [{ ...form }] })
    for (let i = 0; i < IP_LIMIT; i++) {
      expect((await run(db, { ...human, phone: `98300 0000${i}` })).status).toBe('ok')
    }
    expect((await run(db, { ...human, phone: '98300 77777' })).status).toBe('limited')

    const small = fakeDb({ web_forms: [{ ...form, daily_limit: 1 }] })
    expect((await run(small.db, human, '5.5.5.5')).status).toBe('ok')
    expect((await run(small.db, human, '6.6.6.6')).status).toBe('limited')
  })

  it('unknown, switched-off or malformed keys are not found', async () => {
    const { db } = fakeDb({ web_forms: [{ ...form, enabled: false }] })
    expect(await run(db)).toEqual({ status: 'not_found' })
    expect(await processWebFormSubmission({ publicKey: 'nope', raw: human, ip: '1' }, db)).toEqual({ status: 'not_found' })
  })

  it('rejects an enquiry with no way to reply', async () => {
    const { db } = fakeDb({ web_forms: [{ ...form }] })
    expect(await run(db, { name: 'A', message: 'hi' })).toEqual({ status: 'rejected', reason: 'missing_contact' })
  })

  it('still thanks the visitor when WhatsApp fails, and records why', async () => {
    const { db, tables } = fakeDb({ web_forms: [{ ...form, welcome_template_name: 'broken' }] })
    expect((await run(db)).status).toBe('ok')
    expect(tables.web_form_submissions[0]).toMatchObject({ status: 'failed', error: 'WhatsApp: template not approved' })
  })
})
