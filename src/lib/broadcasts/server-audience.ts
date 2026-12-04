// ============================================================
// Audience resolution for scheduled broadcasts and Time-Based
// automations. Runs with the service role (no RLS), so EVERY contact
// read is filtered on account_id here — tag / custom-field matches are
// only used as id lists and then re-checked against the account.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchCustomFieldContactIds, fetchTaggedContactIds, type AudienceConfig } from '@/lib/broadcast-audience'
import { fetchAllInChunks, fetchAllPages } from '@/lib/supabase/paged-query'
import type { Contact } from '@/types'

/** What a stored schedule keeps about its audience. CSV audiences are
 *  saved as the contact ids they resolved to when the schedule was made. */
export interface StoredAudience {
  type: AudienceConfig['type']
  tagIds?: string[]
  excludeTagIds?: string[]
  customField?: AudienceConfig['customField']
  contactIds?: string[]
}

const CONTACT_COLS = '*'

export async function resolveAudienceForAccount(
  db: SupabaseClient,
  accountId: string,
  audience: StoredAudience,
  cap = 5000,
): Promise<Contact[]> {
  let ids: string[] | null = null
  if (audience.type === 'tags') {
    if (!audience.tagIds?.length) return []
    ids = [...(await fetchTaggedContactIds(db, audience.tagIds))]
  } else if (audience.type === 'custom_field') {
    if (!audience.customField?.fieldId) return []
    ids = [...(await fetchCustomFieldContactIds(db, audience.customField))]
  } else if (audience.type === 'csv') {
    ids = audience.contactIds ?? []
  } else if (audience.type !== 'all') {
    return []
  }

  let contacts: Contact[]
  if (ids === null) {
    contacts = await fetchAllPages<Contact>((from, to) =>
      db.from('contacts').select(CONTACT_COLS).eq('account_id', accountId).order('id').range(from, to),
    )
  } else {
    if (ids.length === 0) return []
    contacts = await fetchAllInChunks<Contact, string>(ids, (slice, from, to) =>
      db.from('contacts').select(CONTACT_COLS).eq('account_id', accountId).in('id', slice).order('id').range(from, to),
    )
  }

  if (audience.excludeTagIds?.length) {
    const excluded = await fetchTaggedContactIds(db, audience.excludeTagIds)
    contacts = contacts.filter((c) => !excluded.has(c.id))
  }
  return contacts.slice(0, cap)
}

/** contactId → (customFieldId → value), for {{custom field}} variables. */
export async function fetchCustomValuesFor(
  db: SupabaseClient,
  contactIds: string[],
): Promise<Map<string, Map<string, string>>> {
  const index = new Map<string, Map<string, string>>()
  if (contactIds.length === 0) return index
  const rows = await fetchAllInChunks<{ contact_id: string; custom_field_id: string; value: string | null }, string>(
    contactIds,
    (slice, from, to) =>
      db.from('contact_custom_values').select('contact_id, custom_field_id, value').in('contact_id', slice).order('id').range(from, to),
  )
  for (const row of rows) {
    const bucket = index.get(row.contact_id) ?? new Map<string, string>()
    bucket.set(row.custom_field_id, row.value ?? '')
    index.set(row.contact_id, bucket)
  }
  return index
}
