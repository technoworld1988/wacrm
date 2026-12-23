// Validation for Settings → Online store, and the plugin's connection
// code. Pure (tested).

import { MESSAGE_STAGES, type StageMessages, type StorePlatform } from './types'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TEMPLATE_NAME = /^[a-z0-9_]{1,512}$/
const LANG = /^[a-z]{2,3}(_[A-Z]{2})?$/

export const STAGE_KEYS = [...MESSAGE_STAGES, 'cart'] as const

export interface StoreSettings {
  id: string
  name?: string
  store_url?: string | null
  enabled?: boolean
  tag_id?: string | null
  stage_messages?: StageMessages
  cart_enabled?: boolean
  cart_delay_minutes?: number
  daily_limit?: number
  /** Shopify's own signing secret, typed in by the client. */
  secret?: string
}
export type StoreSettingsParse = { ok: true; value: StoreSettings } | { ok: false; error: string }

/** "myshop.com" or a full link → https origin + path, or null. */
export function cleanStoreUrl(v: unknown): string | null {
  if (typeof v !== 'string' || !v.trim() || v.length > 300) return null
  try {
    const u = new URL(/^https?:\/\//i.test(v.trim()) ? v.trim() : `https://${v.trim()}`)
    if (!/^https?:$/.test(u.protocol) || !u.hostname.includes('.') || u.username || u.password) return null
    return `${u.origin}${u.pathname}`.replace(/\/+$/, '')
  } catch {
    return null
  }
}

export function isPlatform(v: unknown): v is StorePlatform {
  return v === 'woocommerce' || v === 'shopify'
}

function parseStages(raw: unknown): StageMessages | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const out: StageMessages = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!(STAGE_KEYS as readonly string[]).includes(k)) return null
    if (v === null) continue
    if (typeof v !== 'object') return null
    const s = v as Record<string, unknown>
    if (typeof s.template !== 'string' || !TEMPLATE_NAME.test(s.template)) return null
    const language = s.language ?? 'en_US'
    if (typeof language !== 'string' || !LANG.test(language)) return null
    const variables = s.variables ?? []
    if (!Array.isArray(variables) || variables.length > 10) return null
    if (variables.some((x) => typeof x !== 'string' || !x.trim() || x.length > 200)) return null
    out[k as keyof StageMessages] = { template: s.template, language, variables: variables as string[] }
  }
  return out
}

/** Only keys present in the body change. */
export function parseStoreSettings(raw: unknown): StoreSettingsParse {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'invalid_body' }
  const r = raw as Record<string, unknown>
  if (typeof r.id !== 'string' || !UUID.test(r.id)) return { ok: false, error: 'invalid_store' }
  const out: StoreSettings = { id: r.id }
  if ('name' in r) {
    if (typeof r.name !== 'string' || !r.name.trim() || r.name.length > 80) return { ok: false, error: 'invalid_name' }
    out.name = r.name.trim()
  }
  if ('store_url' in r) {
    if (r.store_url === null || r.store_url === '') out.store_url = null
    else {
      const url = cleanStoreUrl(r.store_url)
      if (!url) return { ok: false, error: 'invalid_url' }
      out.store_url = url
    }
  }
  for (const k of ['enabled', 'cart_enabled'] as const) {
    if (!(k in r)) continue
    if (typeof r[k] !== 'boolean') return { ok: false, error: 'invalid_body' }
    out[k] = r[k] as boolean
  }
  if ('tag_id' in r) {
    if (r.tag_id === null || r.tag_id === '') out.tag_id = null
    else if (typeof r.tag_id === 'string' && UUID.test(r.tag_id)) out.tag_id = r.tag_id
    else return { ok: false, error: 'invalid_tag' }
  }
  if ('stage_messages' in r) {
    const stages = parseStages(r.stage_messages)
    if (!stages) return { ok: false, error: 'invalid_messages' }
    out.stage_messages = stages
  }
  const int = (k: 'cart_delay_minutes' | 'daily_limit', min: number, max: number) => {
    if (!(k in r)) return true
    const n = r[k]
    if (typeof n !== 'number' || !Number.isInteger(n) || n < min || n > max) return false
    out[k] = n
    return true
  }
  if (!int('cart_delay_minutes', 30, 2880)) return { ok: false, error: 'invalid_delay' }
  if (!int('daily_limit', 1, 10000)) return { ok: false, error: 'invalid_limit' }
  if ('secret' in r) {
    if (typeof r.secret !== 'string' || !/^[\x21-\x7e]{16,200}$/.test(r.secret.trim())) return { ok: false, error: 'invalid_secret' }
    out.secret = r.secret.trim()
  }
  return { ok: true, value: out }
}

/** One string the client pastes into our WordPress plugin. */
export function connectionCode(endpoint: string, secret: string): string {
  return `wcrm1.${Buffer.from(JSON.stringify({ u: endpoint, s: secret })).toString('base64url')}`
}
