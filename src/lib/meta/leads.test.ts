import { beforeEach, describe, expect, it, vi } from 'vitest'

const sent: unknown[] = []
const automations: unknown[] = []
const tagged: unknown[] = []
const enrolled: unknown[] = []

vi.mock('@/lib/automations/admin-client', () => ({ supabaseAdmin: () => ({}) }))
vi.mock('@/lib/automations/meta-send', () => ({
  engineSendTemplate: vi.fn(async (a: unknown) => {
    sent.push(a)
    return { whatsapp_message_id: 'wamid' }
  }),
}))
vi.mock('@/lib/automations/engine', () => ({ runAutomationsForTrigger: vi.fn(async (a: unknown) => void automations.push(a)) }))
vi.mock('@/lib/api/v1/contacts', () => ({ resolveAuditUserId: async () => 'owner' }))
vi.mock('@/lib/contacts/tag-events', () => ({ addContactTagAndDispatch: vi.fn(async (a: unknown) => void tagged.push(a)) }))
vi.mock('@/lib/followups/engine', () => ({
  enrollContact: vi.fn(async (a: unknown) => {
    enrolled.push(a)
    return { ok: true }
  }),
  autoEnrollNewContact: vi.fn(async () => undefined),
}))
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (s: string) => s.replace('enc:', '') }))
vi.mock('@/lib/whatsapp/resolve-conversation', () => ({ findOrCreateConversationRow: async () => ({ id: 'conv1' }) }))
vi.mock('@/lib/contacts/dedupe', () => ({
  findExistingContact: async (_db: unknown, _a: string, phone: string) =>
    phone === '919999999999' ? { id: 'existing', phone } : null,
  isUniqueViolation: (e: { code?: string } | null) => e?.code === '23505',
}))

import { processLeadgen } from './leads'

type Row = Record<string, unknown>

/** Just enough of the Supabase query builder for this module. */
function fakeDb(seed: Record<string, Row[]>) {
  const tables: Record<string, Row[]> = { meta_leads: [], contacts: [], tags: [], lead_settings: [], ...seed }
  let n = 0
  const builder = (table: string) => {
    const filters: [string, unknown][] = []
    let pending: { kind: 'insert' | 'update' | 'select'; row?: Row } = { kind: 'select' }
    const rows = () => tables[table].filter((r) => filters.every(([k, v]) => r[k] === v))
    const api = {
      select: () => api,
      eq: (k: string, v: unknown) => (filters.push([k, v]), api),
      ilike: () => api,
      limit: () => api,
      order: () => api,
      insert: (row: Row) => ((pending = { kind: 'insert', row }), api),
      update: (row: Row) => ((pending = { kind: 'update', row }), api),
      maybeSingle: async () => {
        if (pending.kind === 'insert') {
          const row = pending.row!
          if (table === 'meta_leads' && tables.meta_leads.some((r) => r.leadgen_id === row.leadgen_id)) {
            return { data: null, error: { code: '23505' } }
          }
          const saved = { id: `${table}-${++n}`, ...row }
          tables[table].push(saved)
          return { data: saved, error: null }
        }
        return { data: rows()[0] ?? null, error: null }
      },
      then: (resolve: (v: unknown) => void) => {
        if (pending.kind === 'update') for (const r of rows()) Object.assign(r, pending.row)
        resolve({ data: null, error: null })
      },
    }
    return api
  }
  return { db: { from: builder } as never, tables }
}

const page = { page_id: 'p1', account_id: 'a1', page_access_token: 'enc:tok', leads_enabled: true }
const lead = {
  field_data: [
    { name: 'full_name', values: ['Priya Sen'] },
    { name: 'phone_number', values: ['98300 12345'] },
  ],
  form_id: 'f1',
  ad_name: 'Kitchen ad',
}

beforeEach(() => {
  sent.length = 0
  automations.length = 0
  tagged.length = 0
  enrolled.length = 0
})

describe('processLeadgen', () => {
  it('saves a new lead as a contact, tags it, sends the welcome template and starts the sequence', async () => {
    const { db, tables } = fakeDb({
      meta_pages: [page],
      tags: [{ id: 'tag1', account_id: 'a1', name: 'Facebook lead' }],
      lead_settings: [
        {
          account_id: 'a1',
          tag_id: null,
          welcome_template_name: 'lead_welcome',
          welcome_template_language: 'en_US',
          welcome_variables: ['{{first_name}}', '{{form}}'],
          followup_sequence_id: 'seq1',
        },
      ],
    })
    const out = await processLeadgen(
      { page_id: 'p1', leadgen_id: 'L1', form_id: 'f1' },
      { db, fetchLead: async () => lead, fetchFormName: async () => 'Kitchen offer' },
    )
    expect(out).toBe('messaged')
    expect(tables.contacts[0]).toMatchObject({ phone: '919830012345', name: 'Priya Sen', account_id: 'a1' })
    expect(sent[0]).toMatchObject({ templateName: 'lead_welcome', params: ['Priya', 'Kitchen offer'], conversationId: 'conv1' })
    expect(tagged[0]).toMatchObject({ tagId: 'tag1' })
    expect(enrolled[0]).toMatchObject({ sequenceId: 'seq1' })
    expect(automations[0]).toMatchObject({ triggerType: 'new_contact_created' })
    expect(tables.meta_leads[0]).toMatchObject({ status: 'messaged', form_name: 'Kitchen offer', full_name: 'Priya Sen' })
  })

  it('ignores Meta retries of the same lead', async () => {
    const { db } = fakeDb({ meta_pages: [page], meta_leads: [{ leadgen_id: 'L1' }] })
    const out = await processLeadgen({ page_id: 'p1', leadgen_id: 'L1' }, { db, fetchLead: async () => lead, fetchFormName: async () => null })
    expect(out).toBe('duplicate')
  })

  it('reuses an existing contact and does not fire new-contact automations', async () => {
    const { db, tables } = fakeDb({ meta_pages: [page] })
    const out = await processLeadgen(
      { page_id: 'p1', leadgen_id: 'L2' },
      {
        db,
        fetchLead: async () => ({ field_data: [{ name: 'phone_number', values: ['+91 99999 99999'] }] }),
        fetchFormName: async () => null,
      },
    )
    expect(out).toBe('saved')
    expect(tables.contacts).toHaveLength(0)
    expect(automations).toHaveLength(0)
  })

  it('keeps leads without a phone number visible but sends nothing', async () => {
    const { db, tables } = fakeDb({ meta_pages: [page] })
    const out = await processLeadgen(
      { page_id: 'p1', leadgen_id: 'L3' },
      { db, fetchLead: async () => ({ field_data: [{ name: 'email', values: ['a@b.c'] }] }), fetchFormName: async () => null },
    )
    expect(out).toBe('no_phone')
    expect(tables.meta_leads[0]).toMatchObject({ status: 'no_phone', email: 'a@b.c' })
    expect(sent).toHaveLength(0)
  })

  it('skips Pages that are not connected or switched off', async () => {
    const { db } = fakeDb({ meta_pages: [{ ...page, leads_enabled: false }] })
    const deps = { db, fetchLead: async () => lead, fetchFormName: async () => null }
    expect(await processLeadgen({ page_id: 'p1', leadgen_id: 'L4' }, deps)).toBe('disabled')
    expect(await processLeadgen({ page_id: 'nope', leadgen_id: 'L5' }, deps)).toBe('unknown_page')
  })
})
