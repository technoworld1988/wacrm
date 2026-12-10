// ============================================================
// Tiny Graph API client for Facebook Pages, Lead Ads and Instagram.
// Server-only. Never logs tokens.
// ============================================================

import { MetaApiError } from '@/lib/whatsapp/meta-api'

export const META_GRAPH_VERSION = 'v21.0'
export const META_GRAPH = `https://graph.facebook.com/${META_GRAPH_VERSION}`

type Json = Record<string, unknown>

function toError(body: Json, status: number, fallback: string): MetaApiError {
  const err = (body.error ?? {}) as Json
  return new MetaApiError(typeof err.message === 'string' ? err.message : `${fallback} (${status})`, {
    code: typeof err.code === 'number' ? err.code : null,
    subcode: typeof err.error_subcode === 'number' ? err.error_subcode : null,
    type: typeof err.type === 'string' ? err.type : null,
    fbtraceId: typeof err.fbtrace_id === 'string' ? err.fbtrace_id : null,
    httpStatus: status,
  })
}

async function call(
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  token: string,
  params: Record<string, string> = {},
  body?: Json,
): Promise<Json> {
  const url = new URL(`${META_GRAPH}/${path.replace(/^\//, '')}`)
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)
  const res = await fetch(url.toString(), {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  let json: Json = {}
  try {
    json = (await res.json()) as Json
  } catch {
    // empty body
  }
  if (!res.ok || json.error) throw toError(json, res.status, `Graph ${method} ${path.split('?')[0]} failed`)
  return json
}

export const graphGet = (path: string, token: string, params?: Record<string, string>) =>
  call('GET', path, token, params)
export const graphPost = (path: string, token: string, params?: Record<string, string>, body?: Json) =>
  call('POST', path, token, params, body)
export const graphDelete = (path: string, token: string, params?: Record<string, string>) =>
  call('DELETE', path, token, params)

/** Swap a short-lived user token for a long-lived one (Page tokens made from it don't expire). */
export async function longLivedUserToken(shortToken: string, appId: string, appSecret: string): Promise<string> {
  const url = new URL(`${META_GRAPH}/oauth/access_token`)
  url.searchParams.set('grant_type', 'fb_exchange_token')
  url.searchParams.set('client_id', appId)
  url.searchParams.set('client_secret', appSecret)
  url.searchParams.set('fb_exchange_token', shortToken)
  const res = await fetch(url.toString())
  const json = (await res.json().catch(() => ({}))) as Json
  if (!res.ok || typeof json.access_token !== 'string') return shortToken
  return json.access_token
}
