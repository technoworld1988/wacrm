// ============================================================
// Online store event → WCRM (migration 076).
//
//   order  → store_orders row, contact (by phone), tag, order details in
//            custom fields, and one WhatsApp per stage if the client
//            chose a template for that stage.
//   unpaid order / checkout → store_carts row; the per-minute cron sends
//            one reminder if it is still unfinished later.
//
// Safety rules, because every template costs the client money:
//   - one message per order per stage, ever (unique index, claimed
//     before sending), so shop retries can't double-send;
//   - stages only move forward: a late "placed" never follows "shipped";
//   - orders made before the shop was connected are recorded silently —
//     bulk-editing old orders must not message old customers;
//   - "cancelled" is only sent for an order that had been placed
//     (WooCommerce auto-cancels unpaid ones);
//   - per-shop daily limit and per-phone daily limit.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import { stoppedAccountIds, withoutAccounts } from '@/lib/platform/account-gate'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { engineSendTemplate } from '@/lib/automations/meta-send'
import { runAutomationsForTrigger } from '@/lib/automations/engine'
import { resolveAuditUserId } from '@/lib/api/v1/contacts'
import { findExistingContact, isUniqueViolation } from '@/lib/contacts/dedupe'
import { addContactTagAndDispatch } from '@/lib/contacts/tag-events'
import { intoSendingHours } from '@/lib/followups/schedule'
import { ensureTag, saveCustomAnswers } from '@/lib/meta/leads'
import { findOrCreateConversationRow } from '@/lib/whatsapp/resolve-conversation'
import { money, renderStoreVariable, type StoreVars } from './render'
import {
  STAGE_RANK,
  type MessageStage,
  type OrderStage,
  type StageMessages,
  type StoreCart,
  type StoreCustomer,
  type StoreOrder,
  type StorePlatform,
} from './types'

export const DEFAULT_STORE_TAG = 'Online customer'
export const PHONE_DAILY_LIMIT = 6
/** A stage that happened longer ago than this is old news: record, don't send. */
export const STALE_MS = 48 * 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000

export interface StoreConnectionRow {
  id: string
  account_id: string
  platform: StorePlatform
  name: string
  store_url: string | null
  enabled: boolean
  tag_id: string | null
  stage_messages: StageMessages | null
  cart_enabled: boolean
  cart_delay_minutes: number
  daily_limit: number
  created_at: string
}

export const CONNECTION_COLUMNS =
  'id, account_id, platform, name, store_url, enabled, tag_id, stage_messages, cart_enabled, cart_delay_minutes, daily_limit, created_at'

export type SendOutcome = 'sent' | 'failed' | 'limited' | 'duplicate' | 'none'

async function saveContact(
  db: SupabaseClient,
  conn: StoreConnectionRow,
  customer: StoreCustomer,
  opts: { tag: string; tagId: string | null; color: string; quiet: boolean },
): Promise<string | null> {
  if (!customer.phone) return null
  const accountId = conn.account_id
  const userId = await resolveAuditUserId(db, accountId)
  let contact: { id: string } | null = await findExistingContact(db, accountId, customer.phone)
  let created = false
  if (!contact) {
    const { data, error } = await db
      .from('contacts')
      .insert({
        account_id: accountId,
        user_id: userId,
        phone: customer.phone,
        name: customer.name,
        email: customer.email,
      })
      .select('id')
      .maybeSingle()
    if (error && isUniqueViolation(error)) contact = await findExistingContact(db, accountId, customer.phone)
    else if (error || !data) throw new Error(`Contact not saved: ${error?.message ?? 'insert failed'}`)
    else {
      contact = { id: data.id as string }
      created = true
    }
  }
  if (!contact) throw new Error('Contact not saved')

  const contactId = contact.id
  const tagId = await ensureTag(db, accountId, userId, opts.tagId, opts.tag, opts.color)
  const context = { vars: { lead_source: conn.platform, store: conn.name } }
  if (opts.quiet) {
    if (tagId) {
      await db
        .from('contact_tags')
        .upsert({ contact_id: contactId, tag_id: tagId }, { onConflict: 'contact_id,tag_id', ignoreDuplicates: true })
    }
    return contactId
  }
  // Shop customers are not leads: no auto-enrol into the lead follow-up.
  if (created) await runAutomationsForTrigger({ accountId, triggerType: 'new_contact_created', contactId, context })
  if (tagId) await addContactTagAndDispatch({ db, accountId, contactId, tagId, context })
  return contactId
}

/** Claim, check limits, send, record. Never throws. */
export async function sendStoreMessage(
  db: SupabaseClient,
  conn: StoreConnectionRow,
  args: {
    orderId?: string
    cartId?: string
    stage: MessageStage | 'cart'
    contactId: string
    phone: string
    vars: StoreVars
    now: number
  },
): Promise<SendOutcome> {
  const config = conn.stage_messages?.[args.stage]
  if (!config?.template) return 'none'

  const { data: claim, error: claimErr } = await db
    .from('store_messages')
    .insert({
      account_id: conn.account_id,
      connection_id: conn.id,
      order_id: args.orderId ?? null,
      cart_id: args.cartId ?? null,
      stage: args.stage,
      phone: args.phone,
    })
    .select('id')
    .maybeSingle()
  if (claimErr || !claim) return isUniqueViolation(claimErr) ? 'duplicate' : 'failed'
  const mark = (status: string, error: string | null = null) =>
    db
      .from('store_messages')
      .update({ status, error: error?.slice(0, 500) ?? null })
      .eq('id', claim.id as string)

  const since = new Date(args.now - DAY_MS).toISOString()
  const count = async (phone?: string) => {
    let q = db
      .from('store_messages')
      .select('id', { count: 'exact', head: true })
      .eq('connection_id', conn.id)
      .in('status', ['sending', 'sent'])
      .gte('created_at', since)
    if (phone) q = q.eq('phone', phone)
    return (await q).count ?? 0
  }
  // The claim above is already counted, hence ">" and not ">=".
  const [today, toPhone] = await Promise.all([count(), count(args.phone)])
  if (today > conn.daily_limit || toPhone > PHONE_DAILY_LIMIT) {
    await mark('limited', today > conn.daily_limit ? 'Daily limit reached' : 'Too many messages to this number today')
    return 'limited'
  }

  try {
    const userId = await resolveAuditUserId(db, conn.account_id)
    const conversation = await findOrCreateConversationRow(db, conn.account_id, args.contactId, userId)
    await engineSendTemplate({
      accountId: conn.account_id,
      userId,
      conversationId: conversation.id,
      contactId: args.contactId,
      templateName: config.template,
      language: config.language || 'en_US',
      params: (config.variables ?? []).map((v) => renderStoreVariable(v, args.vars)),
    })
    await mark('sent')
    return 'sent'
  } catch (err) {
    await mark('failed', `WhatsApp: ${err instanceof Error ? err.message : String(err)}`)
    return 'failed'
  }
}

export async function processStoreOrder(
  conn: StoreConnectionRow,
  order: StoreOrder,
  now = Date.now(),
  db: SupabaseClient = supabaseAdmin(),
): Promise<{ status: 'saved' | 'stale'; sent: SendOutcome }> {
  const find = async () =>
    (
      await db
        .from('store_orders')
        .select('id, stage, contact_id, external_updated_at')
        .eq('connection_id', conn.id)
        .eq('external_id', order.externalId)
        .maybeSingle()
    ).data as { id: string; stage: OrderStage; contact_id: string | null; external_updated_at: string | null } | null

  let existing = await find()
  const outdated = (row: typeof existing) =>
    Boolean(row?.external_updated_at && order.updatedAt && Date.parse(order.updatedAt) < Date.parse(row.external_updated_at))
  if (outdated(existing)) return { status: 'stale', sent: 'none' }

  const madeAt = order.createdAt ? Date.parse(order.createdAt) : now
  const beforeConnect = madeAt < Date.parse(conn.created_at)
  const changedAt = order.updatedAt ? Date.parse(order.updatedAt) : now
  const quiet = beforeConnect || now - changedAt > STALE_MS

  // An unpaid order is not a customer yet: only its reminder needs a contact.
  let contactId = existing?.contact_id ?? null
  if (!contactId && order.stage !== 'unpaid') {
    contactId = await saveContact(db, conn, order.customer, {
      tag: DEFAULT_STORE_TAG,
      tagId: conn.tag_id,
      color: '#7c3aed',
      quiet,
    })
  }

  const row = {
    account_id: conn.account_id,
    connection_id: conn.id,
    source: conn.platform,
    external_id: order.externalId,
    order_number: order.number,
    contact_id: contactId,
    customer_name: order.customer.name,
    phone: order.customer.phone,
    email: order.customer.email,
    stage: order.stage,
    store_status: order.storeStatus,
    total: order.total,
    currency: order.currency,
    items: order.items,
    tracking_number: order.trackingNumber,
    tracking_url: order.trackingUrl,
    order_url: order.orderUrl,
    external_created_at: order.createdAt,
    external_updated_at: order.updatedAt,
    updated_at: new Date(now).toISOString(),
  }
  let orderId = existing?.id ?? null
  if (!orderId) {
    const { data, error } = await db.from('store_orders').insert(row).select('id').maybeSingle()
    if (error && isUniqueViolation(error)) {
      // "created" and "updated" arrived together; the other one won.
      existing = await find()
      if (!existing || outdated(existing)) return { status: 'stale', sent: 'none' }
      orderId = existing.id
    } else if (error || !data) throw new Error(`Order not saved: ${error?.message ?? 'insert failed'}`)
    else orderId = data.id as string
  }
  if (existing) {
    const { error } = await db.from('store_orders').update(row).eq('id', orderId)
    if (error) throw new Error(`Order not saved: ${error.message}`)
  }

  const before: OrderStage | null = existing?.stage ?? null

  if (order.stage === 'unpaid') {
    if (!quiet && (before === null || before === 'unpaid')) {
      await saveStoreCart(
        conn,
        {
          externalId: `order:${order.externalId}`,
          customer: order.customer,
          total: order.total,
          currency: order.currency,
          items: order.items,
          recoverUrl: order.orderUrl ?? conn.store_url,
          updatedAt: order.updatedAt,
          completed: false,
        },
        now,
        db,
      )
    }
    return { status: 'saved', sent: 'none' }
  }

  if (order.stage === 'cancelled' && before !== 'placed' && before !== 'shipped' && before !== 'completed') {
    // Never placed (e.g. the shop's unpaid-order timeout). The pay link is
    // dead now, so any waiting reminder should point at the shop instead.
    await db
      .from('store_carts')
      .update({ recover_url: conn.store_url })
      .eq('connection_id', conn.id)
      .eq('external_id', `order:${order.externalId}`)
      .eq('status', 'open')
    return { status: 'saved', sent: 'none' }
  }

  await closeCarts(db, conn, order, now)

  if (contactId) {
    const userId = await resolveAuditUserId(db, conn.account_id)
    await saveCustomAnswers(db, conn.account_id, userId, contactId, [
      { name: 'Last order', values: [`#${order.number}`] },
      { name: 'Last order total', values: [money(order.total, order.currency)] },
      { name: 'Last order status', values: [order.stage] },
    ])
  }

  const forward = before === null || STAGE_RANK[order.stage] > STAGE_RANK[before]
  if (quiet || !forward || !contactId || !order.customer.phone) return { status: 'saved', sent: 'none' }
  const sent = await sendStoreMessage(db, conn, {
    orderId,
    stage: order.stage,
    contactId,
    phone: order.customer.phone,
    now,
    vars: {
      name: order.customer.name,
      order: order.number,
      total: order.total,
      currency: order.currency,
      items: order.items,
      status: order.storeStatus,
      tracking: order.trackingNumber,
      trackingUrl: order.trackingUrl,
      link: order.trackingUrl ?? order.orderUrl ?? conn.store_url,
      store: conn.name,
    },
  })
  return { status: 'saved', sent }
}

/** The customer bought: stop reminders for this checkout and this phone. */
async function closeCarts(db: SupabaseClient, conn: StoreConnectionRow, order: StoreOrder, now: number) {
  const patch = { status: 'recovered', remind_at: null, updated_at: new Date(now).toISOString() }
  const close = (col: string, val: string) =>
    db
      .from('store_carts')
      .update(patch)
      .eq('connection_id', conn.id)
      .eq(col, val)
      .in('status', ['open', 'reminded'])
  await close('external_id', `order:${order.externalId}`)
  if (order.cartId) await close('external_id', order.cartId)
  if (order.customer.phone) await close('phone', order.customer.phone)
}

export async function saveStoreCart(
  conn: StoreConnectionRow,
  cart: StoreCart,
  now = Date.now(),
  db: SupabaseClient = supabaseAdmin(),
): Promise<'saved' | 'closed' | 'ignored'> {
  const { data } = await db
    .from('store_carts')
    .select('id, status')
    .eq('connection_id', conn.id)
    .eq('external_id', cart.externalId)
    .maybeSingle()
  const existing = data as { id: string; status: string } | null
  const nowIso = new Date(now).toISOString()

  if (cart.completed || cart.items.length === 0) {
    if (existing && (existing.status === 'open' || existing.status === 'reminded')) {
      await db
        .from('store_carts')
        .update({ status: cart.completed ? 'recovered' : 'skipped', remind_at: null, updated_at: nowIso })
        .eq('id', existing.id)
    }
    return 'closed'
  }
  // No number = nobody to remind. One reminder per checkout, so a cart
  // that was already reminded or closed is never re-opened.
  if (!cart.customer.phone) return 'ignored'
  if (existing && existing.status !== 'open') return 'ignored'

  const row = {
    account_id: conn.account_id,
    connection_id: conn.id,
    external_id: cart.externalId,
    customer_name: cart.customer.name,
    phone: cart.customer.phone,
    email: cart.customer.email,
    total: cart.total,
    currency: cart.currency,
    items: cart.items,
    recover_url: cart.recoverUrl ?? conn.store_url,
    last_activity_at: nowIso,
    // Every change restarts the wait; never at night.
    remind_at: conn.cart_enabled
      ? intoSendingHours(new Date(now + conn.cart_delay_minutes * 60_000)).toISOString()
      : null,
    updated_at: nowIso,
  }
  if (existing) await db.from('store_carts').update(row).eq('id', existing.id).eq('status', 'open')
  else {
    const { error } = await db.from('store_carts').insert(row)
    if (error && !isUniqueViolation(error)) throw new Error(`Cart not saved: ${error.message}`)
  }
  return 'saved'
}

/** Cron: send every due cart reminder once. Returns how many were handled. */
export async function processDueCartReminders(
  limit = 30,
  now = Date.now(),
  db: SupabaseClient = supabaseAdmin(),
): Promise<number> {
  const nowIso = new Date(now).toISOString()
  const stopped = await stoppedAccountIds(db, new Date(now))
  const { data: due, error } = await withoutAccounts(
    db
      .from('store_carts')
      .select('id, connection_id, contact_id, customer_name, phone, email, total, currency, items, recover_url, remind_at, created_at'),
    stopped,
  )
    .eq('status', 'open')
    .lte('remind_at', nowIso)
    .order('remind_at', { ascending: true })
    .limit(limit)
  if (error || !due) return 0

  let handled = 0
  for (const c of due) {
    const { data: claimed } = await db
      .from('store_carts')
      .update({ status: 'sending', updated_at: nowIso })
      .eq('id', c.id)
      .eq('status', 'open')
      .select('id')
    if (!claimed || claimed.length === 0) continue
    handled++
    const finish = (status: string, message: string | null = null) =>
      db
        .from('store_carts')
        .update({ status, error: message?.slice(0, 500) ?? null, remind_at: null, updated_at: new Date(now).toISOString() })
        .eq('id', c.id)
    try {
      const { data: connData } = await db.from('store_connections').select(CONNECTION_COLUMNS).eq('id', c.connection_id).maybeSingle()
      const conn = connData as StoreConnectionRow | null
      if (!conn || !conn.enabled || !conn.cart_enabled || !conn.stage_messages?.cart?.template) {
        await finish('skipped', 'Reminders are switched off')
        continue
      }
      if (now - Date.parse(c.remind_at as string) > STALE_MS) {
        await finish('skipped', 'Too late to remind')
        continue
      }
      const phone = c.phone as string
      // Shops can deliver "checkout updated" after "order created", so
      // check again that this person hasn't bought in the meantime.
      const { count: bought } = await db
        .from('store_orders')
        .select('id', { count: 'exact', head: true })
        .eq('connection_id', conn.id)
        .eq('phone', phone)
        .in('stage', ['placed', 'shipped', 'completed'])
        .gte('created_at', new Date(Date.parse(c.created_at as string) - 60 * 60_000).toISOString())
      if (bought) {
        await finish('recovered')
        continue
      }
      // One reminder per phone per day, however many carts they left.
      const { count } = await db
        .from('store_messages')
        .select('id', { count: 'exact', head: true })
        .eq('connection_id', conn.id)
        .eq('phone', phone)
        .eq('stage', 'cart')
        .gte('created_at', new Date(now - DAY_MS).toISOString())
      if (count) {
        await finish('skipped', 'Already reminded today')
        continue
      }
      const contactId = await saveContact(
        db,
        conn,
        { name: c.customer_name as string | null, phone, email: c.email as string | null },
        { tag: 'Abandoned cart', tagId: null, color: '#f97316', quiet: false },
      )
      if (!contactId) {
        await finish('skipped', 'No phone number')
        continue
      }
      await db.from('store_carts').update({ contact_id: contactId }).eq('id', c.id)
      const sent = await sendStoreMessage(db, conn, {
        cartId: c.id as string,
        stage: 'cart',
        contactId,
        phone,
        now,
        vars: {
          name: c.customer_name as string | null,
          total: c.total === null ? null : Number(c.total),
          currency: c.currency as string | null,
          items: (c.items as StoreCart['items']) ?? [],
          link: c.recover_url as string | null,
          store: conn.name,
        },
      })
      await finish(
        sent === 'sent' || sent === 'duplicate' ? 'reminded' : sent === 'limited' ? 'skipped' : 'failed',
        sent === 'sent' || sent === 'duplicate' ? null : `Reminder ${sent}`,
      )
    } catch (err) {
      await finish('failed', err instanceof Error ? err.message : String(err))
    }
  }
  return handled
}
