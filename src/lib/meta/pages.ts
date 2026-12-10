// ============================================================
// Connect Facebook Pages (and their linked Instagram accounts) to a
// WCRM account through Facebook Login for Business.
//
// The browser opens the login popup with META_PAGES_LOGIN_CONFIG_ID and
// sends us the one-time `code`. We swap it for a user token, list the
// Pages the person picked, store each Page token encrypted, and
// subscribe each Page to the app's webhooks (leadgen + messages).
//
// Hidden until the operator sets META_PAGES_LOGIN_CONFIG_ID, so shipping
// this code changes nothing on the live site by itself.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import { encrypt } from '@/lib/whatsapp/encryption'
import { exchangeCodeForBusinessToken } from '@/lib/whatsapp/embedded-signup'
import { parseAppSecrets } from '@/lib/whatsapp/webhook-signature'
import { META_GRAPH_VERSION, graphGet, graphPost, longLivedUserToken } from './graph'

export const PAGE_WEBHOOK_FIELDS = ['leadgen', 'messages'] as const

export interface PagesPublicConfig {
  enabled: boolean
  appId: string | null
  configId: string | null
  graphVersion: string
  missing: string[]
}

export function getPagesPublicConfig(env: Record<string, string | undefined> = process.env): PagesPublicConfig {
  const appId = env.META_PLATFORM_APP_ID?.trim() || null
  const configId = env.META_PAGES_LOGIN_CONFIG_ID?.trim() || null
  const missing: string[] = []
  if (!appId) missing.push('META_PLATFORM_APP_ID')
  if (!configId) missing.push('META_PAGES_LOGIN_CONFIG_ID')
  if (parseAppSecrets(env.META_PLATFORM_APP_SECRET).length === 0) missing.push('META_PLATFORM_APP_SECRET')
  return { enabled: missing.length === 0, appId, configId, graphVersion: META_GRAPH_VERSION, missing }
}

export interface GraphPage {
  id: string
  name?: string
  access_token?: string
  instagram_business_account?: { id: string; username?: string }
}

export interface ConnectedPageSummary {
  page_id: string
  page_name: string | null
  instagram_username: string | null
  subscribed: boolean
  error: string | null
}

export interface ConnectPagesDeps {
  exchangeCode: (code: string) => Promise<string>
  /** Checks a JS SDK user token was issued to this app, returns a long-lived one. */
  verifyUserToken: (token: string) => Promise<string>
  listPages: (userToken: string) => Promise<GraphPage[]>
  subscribe: (pageId: string, pageToken: string) => Promise<void>
}

export function defaultConnectDeps(env: Record<string, string | undefined> = process.env): ConnectPagesDeps {
  const appId = env.META_PLATFORM_APP_ID?.trim() ?? ''
  const appSecret = parseAppSecrets(env.META_PLATFORM_APP_SECRET)[0] ?? ''
  return {
    exchangeCode: async (code) => {
      // JS SDK login codes are bound to an empty redirect_uri.
      const short = await exchangeCodeForBusinessToken({ code, appId, appSecret, redirectUri: '' })
      return longLivedUserToken(short, appId, appSecret)
    },
    verifyUserToken: async (token) => {
      // debug_token with the app token proves the user token belongs to THIS app
      // (stops a token minted for another app being replayed here).
      const dbg = await graphGet('debug_token', `${appId}|${appSecret}`, { input_token: token })
      const d = (dbg.data ?? {}) as { app_id?: string; is_valid?: boolean; type?: string }
      if (!d.is_valid || String(d.app_id) !== appId || (d.type && d.type !== 'USER')) {
        throw new Error('token_not_for_this_app')
      }
      return longLivedUserToken(token, appId, appSecret)
    },
    listPages: async (userToken) => {
      const json = await graphGet('me/accounts', userToken, {
        fields: 'id,name,access_token,instagram_business_account{id,username}',
        limit: '100',
      })
      return (Array.isArray(json.data) ? json.data : []) as GraphPage[]
    },
    subscribe: async (pageId, pageToken) => {
      try {
        await graphPost(`${pageId}/subscribed_apps`, pageToken, { subscribed_fields: PAGE_WEBHOOK_FIELDS.join(',') })
      } catch (err) {
        // The Page-level 'messages' field can need pages_messaging, which we
        // don't request. Leads only need 'leadgen'; Instagram DMs arrive via
        // the Instagram webhook object once the app is subscribed to the Page.
        console.warn('[meta-pages] full subscribe failed, retrying leadgen only:', err instanceof Error ? err.message : err)
        await graphPost(`${pageId}/subscribed_apps`, pageToken, { subscribed_fields: 'leadgen' })
      }
    },
  }
}

export type ConnectPagesResult =
  | { ok: true; pages: ConnectedPageSummary[]; skippedOtherAccount: string[] }
  | { ok: false; error: 'no_pages' | 'exchange_failed'; detail?: string }

export async function connectPages(
  db: SupabaseClient,
  args: { accountId: string; userId: string; code?: string; accessToken?: string },
  deps: ConnectPagesDeps = defaultConnectDeps(),
): Promise<ConnectPagesResult> {
  let userToken: string
  try {
    if (args.accessToken) userToken = await deps.verifyUserToken(args.accessToken)
    else if (args.code) userToken = await deps.exchangeCode(args.code)
    else throw new Error('code_or_token_required')
  } catch (err) {
    return { ok: false, error: 'exchange_failed', detail: err instanceof Error ? err.message : String(err) }
  }
  const pages = (await deps.listPages(userToken)).filter((p) => p.id && p.access_token)
  if (pages.length === 0) return { ok: false, error: 'no_pages' }

  const ids = pages.map((p) => p.id)
  const { data: existing } = await db.from('meta_pages').select('page_id, account_id').in('page_id', ids)
  const owner = new Map((existing ?? []).map((r) => [r.page_id as string, r.account_id as string]))

  const out: ConnectedPageSummary[] = []
  const skipped: string[] = []
  for (const p of pages) {
    const other = owner.get(p.id)
    if (other && other !== args.accountId) {
      skipped.push(p.name ?? p.id)
      continue
    }
    let subscribed = false
    let error: string | null = null
    try {
      await deps.subscribe(p.id, p.access_token!)
      subscribed = true
    } catch (err) {
      error = err instanceof Error ? err.message.slice(0, 300) : String(err)
    }
    const now = new Date().toISOString()
    const { error: upErr } = await db.from('meta_pages').upsert(
      {
        account_id: args.accountId,
        page_id: p.id,
        page_name: p.name ?? null,
        page_access_token: encrypt(p.access_token!),
        instagram_id: p.instagram_business_account?.id ?? null,
        instagram_username: p.instagram_business_account?.username ?? null,
        subscribed_at: subscribed ? now : null,
        last_error: error,
        connected_by: args.userId,
        updated_at: now,
      },
      { onConflict: 'page_id' },
    )
    if (upErr) error = upErr.message
    out.push({
      page_id: p.id,
      page_name: p.name ?? null,
      instagram_username: p.instagram_business_account?.username ?? null,
      subscribed,
      error,
    })
  }
  return { ok: true, pages: out, skippedOtherAccount: skipped }
}
