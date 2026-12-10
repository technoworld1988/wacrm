/**
 * Embedded Signup ("Connect WhatsApp") — server-side helpers.
 *
 * Flow (Meta docs, Embedded Signup v5, Tech Provider onboarding):
 *   1. The browser opens Meta's popup with FB.login({ config_id, extras }).
 *   2. When the customer finishes, the browser receives
 *        - a session event  { type: 'WA_EMBEDDED_SIGNUP', event: 'FINISH',
 *                             data: { waba_id, phone_number_id, business_id } }
 *        - a one-time `code` (valid ~5 minutes)
 *      and POSTs both to /api/whatsapp/embedded-signup.
 *   3. The server (this file):
 *        a. exchanges the code for the customer's business token,
 *        b. checks the phone number really sits under that WABA,
 *        c. subscribes the WABA to our app's webhook,
 *        d. registers the number for Cloud API with a 2-step PIN,
 *        e. stores the connection (same columns as the manual form).
 *   4. The customer still has to add a payment method in WhatsApp Manager
 *      (Meta stops delivering replies after the free monthly tier without one).
 *
 * Everything that talks to Meta is injected (`deps`) so the logic is
 * unit-tested without network calls.
 *
 * Coexistence (keeping the WhatsApp Business phone app on the same number)
 * is OFF unless META_COEXISTENCE_ENABLED=true. Before switching it on the
 * app must be subscribed to the `history`, `smb_app_state_sync`,
 * `smb_message_echoes` and `account_update` webhook fields: Meta gives
 * partners ONE 24-hour chance to import the customer's contacts and chat
 * history after onboarding, and anything missed then is lost.
 * Handlers live in coexistence-webhook.ts; the import is started by
 * startCoexistenceSync() right after onboarding.
 */

import crypto from 'node:crypto'
import { MetaApiError } from './meta-api'
import { parseAppSecrets } from './webhook-signature'

const META_GRAPH = 'https://graph.facebook.com/v21.0'

/** Embedded Signup version we launch. v5 is current (Oct 2026). */
export const EMBEDDED_SIGNUP_VERSION = 'v5'

/**
 * `extras` passed to FB.login. In v5, WhatsApp Business app onboarding
 * (coexistence) is on by default; we opt out unless the operator has
 * switched it on — see the file comment.
 */
export function buildEmbeddedSignupExtras(coexistence = false): Record<string, unknown> {
  if (coexistence) return { version: EMBEDDED_SIGNUP_VERSION }
  return {
    version: EMBEDDED_SIGNUP_VERSION,
    features: [{ name: 'whatsapp_business_app_onboarding', enabled: false }],
  }
}

/** True when the operator has switched coexistence on. */
export function isCoexistenceEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.META_COEXISTENCE_ENABLED?.trim().toLowerCase() === 'true'
}

export interface EmbeddedSignupPublicConfig {
  /** True only when every server + client setting is present. */
  enabled: boolean
  appId: string | null
  configId: string | null
  /** Graph version the JS SDK is initialised with. */
  graphVersion: string
  extras: Record<string, unknown>
  /** Whether customers may keep the WhatsApp Business phone app. */
  coexistence: boolean
  /** Which settings are missing, so the admin knows what to add. */
  missing: string[]
}

/**
 * What the browser needs to open the popup. The feature stays hidden until
 * the operator sets META_EMBEDDED_SIGNUP_CONFIG_ID — so deploying this code
 * changes nothing on the live site by itself.
 */
export function getEmbeddedSignupPublicConfig(
  env: Record<string, string | undefined> = process.env,
): EmbeddedSignupPublicConfig {
  const appId = env.META_PLATFORM_APP_ID?.trim() || null
  const configId = env.META_EMBEDDED_SIGNUP_CONFIG_ID?.trim() || null
  const hasSecret = parseAppSecrets(env.META_PLATFORM_APP_SECRET).length > 0
  const missing: string[] = []
  if (!appId) missing.push('META_PLATFORM_APP_ID')
  if (!configId) missing.push('META_EMBEDDED_SIGNUP_CONFIG_ID')
  if (!hasSecret) missing.push('META_PLATFORM_APP_SECRET')
  return {
    enabled: missing.length === 0,
    appId,
    configId,
    graphVersion: 'v21.0',
    extras: buildEmbeddedSignupExtras(isCoexistenceEnabled(env)),
    coexistence: isCoexistenceEnabled(env),
    missing,
  }
}

export {
  parseEmbeddedSignupEvent,
  type EmbeddedSignupEvent,
  type EmbeddedSignupFinish,
  type EmbeddedSignupCancel,
  type EmbeddedSignupError,
} from './embedded-signup-event'

// ------------------------------------------------------------------
// Two-step verification PIN
// ------------------------------------------------------------------

/**
 * Registering a number sets its two-step verification PIN. We derive it
 * from the server's ENCRYPTION_KEY + the phone number ID, so it can be
 * recomputed later (e.g. to re-register) without storing it anywhere.
 * Always 6 digits.
 */
export function derivePhonePin(phoneNumberId: string, secret: string): string {
  if (!secret) throw new Error('Cannot derive PIN without a secret')
  const h = crypto.createHmac('sha256', secret).update(`wcrm-pin:${phoneNumberId}`).digest()
  const n = h.readUInt32BE(0) % 1_000_000
  return n.toString().padStart(6, '0')
}

// ------------------------------------------------------------------
// Code → business token
// ------------------------------------------------------------------

export interface ExchangeCodeArgs {
  code: string
  appId: string
  appSecret: string
  /**
   * Codes from the Facebook JS SDK (FB.login with response_type 'code') are
   * bound to an empty redirect_uri and must be exchanged with
   * `redirect_uri=` (empty). Leave undefined to omit the parameter
   * (Embedded Signup, which Meta documents without it).
   */
  redirectUri?: string
}

/** GET /oauth/access_token — server to server only. */
export async function exchangeCodeForBusinessToken(args: ExchangeCodeArgs): Promise<string> {
  const url = new URL(`${META_GRAPH}/oauth/access_token`)
  url.searchParams.set('client_id', args.appId)
  url.searchParams.set('client_secret', args.appSecret)
  url.searchParams.set('code', args.code)
  if (args.redirectUri !== undefined) url.searchParams.set('redirect_uri', args.redirectUri)
  const res = await fetch(url.toString(), { method: 'GET' })
  let body: Record<string, unknown> = {}
  try {
    body = (await res.json()) as Record<string, unknown>
  } catch {
    // fall through
  }
  if (!res.ok || typeof body.access_token !== 'string') {
    const err = (body.error ?? {}) as Record<string, unknown>
    throw new MetaApiError(
      typeof err.message === 'string' ? err.message : `Token exchange failed (${res.status})`,
      {
        code: typeof err.code === 'number' ? err.code : null,
        subcode: typeof err.error_subcode === 'number' ? err.error_subcode : null,
        type: typeof err.type === 'string' ? err.type : null,
        fbtraceId: typeof err.fbtrace_id === 'string' ? err.fbtrace_id : null,
        httpStatus: res.status,
      },
    )
  }
  return body.access_token
}

// ------------------------------------------------------------------
// Onboarding orchestration
// ------------------------------------------------------------------

export interface OnboardDeps {
  exchangeCode: (code: string) => Promise<string>
  listNumbers: (wabaId: string, token: string) => Promise<Array<{ id: string; display_phone_number?: string }>>
  subscribe: (wabaId: string, token: string) => Promise<void>
  register: (phoneNumberId: string, token: string, pin: string) => Promise<unknown>
  derivePin: (phoneNumberId: string) => string
  /** True when another WCRM account already uses this phone number ID. */
  numberClaimedElsewhere: (phoneNumberId: string) => Promise<boolean>
}

export interface OnboardInput {
  code: string
  wabaId: string
  phoneNumberId: string | null
  coexistence: boolean
}

export type OnboardResult =
  | {
      ok: true
      wabaId: string
      phoneNumberId: string
      displayPhoneNumber: string | null
      accessToken: string
      subscribed: boolean
      registered: boolean
      registrationError: string | null
    }
  | { ok: false; step: OnboardStep; error: unknown }

export type OnboardStep =
  | 'exchange_code'
  | 'waba_phone_numbers'
  | 'no_phone_number'
  | 'number_claimed'
  | 'subscribe_waba'

/**
 * Run the Tech Provider onboarding calls in order. Stops at the first
 * step that makes the connection unusable; a failed /register is NOT
 * fatal (the row is saved with the error so the admin can retry), which
 * matches the manual form's behaviour.
 */
export async function onboardEmbeddedSignup(
  input: OnboardInput,
  deps: OnboardDeps,
): Promise<OnboardResult> {
  let token: string
  try {
    token = await deps.exchangeCode(input.code)
  } catch (error) {
    return { ok: false, step: 'exchange_code', error }
  }

  let numbers: Array<{ id: string; display_phone_number?: string }>
  try {
    numbers = await deps.listNumbers(input.wabaId, token)
  } catch (error) {
    return { ok: false, step: 'waba_phone_numbers', error }
  }

  // Prefer the number the popup reported; it must belong to the WABA.
  // If the popup gave none (shouldn't happen on v5), take the only number.
  const phone = input.phoneNumberId
    ? numbers.find((n) => n.id === input.phoneNumberId)
    : numbers.length === 1
      ? numbers[0]
      : undefined
  if (!phone) {
    return {
      ok: false,
      step: 'no_phone_number',
      error: new Error(
        input.phoneNumberId
          ? 'The phone number from the signup popup is not listed under that WhatsApp account.'
          : 'Could not tell which phone number to use — the WhatsApp account has none or several.',
      ),
    }
  }

  if (await deps.numberClaimedElsewhere(phone.id)) {
    return {
      ok: false,
      step: 'number_claimed',
      error: new Error('This WhatsApp number is already connected to another WCRM account.'),
    }
  }

  try {
    await deps.subscribe(input.wabaId, token)
  } catch (error) {
    return { ok: false, step: 'subscribe_waba', error }
  }

  // Coexistence numbers are already registered by Meta — skip /register.
  let registered = input.coexistence
  let registrationError: string | null = null
  if (!input.coexistence) {
    try {
      await deps.register(phone.id, token, deps.derivePin(phone.id))
      registered = true
    } catch (error) {
      registrationError = error instanceof Error ? error.message : 'Registration failed'
    }
  }

  return {
    ok: true,
    wabaId: input.wabaId,
    phoneNumberId: phone.id,
    displayPhoneNumber: phone.display_phone_number ?? null,
    accessToken: token,
    subscribed: true,
    registered,
    registrationError,
  }
}

// ------------------------------------------------------------------
// Coexistence: start the one-time contacts + chat history import
// ------------------------------------------------------------------

export type SyncKind = 'smb_app_state_sync' | 'history'

/**
 * POST /{phone_number_id}/smb_app_data. Each kind can be requested only
 * ONCE per onboarding (repeating needs the customer to offboard and
 * connect again), and only within 24 hours of onboarding.
 */
export async function requestSmbAppData(
  phoneNumberId: string,
  accessToken: string,
  syncType: SyncKind,
): Promise<string | null> {
  const res = await fetch(`${META_GRAPH}/${phoneNumberId}/smb_app_data`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({ messaging_product: 'whatsapp', sync_type: syncType }),
  })
  let body: Record<string, unknown> = {}
  try {
    body = (await res.json()) as Record<string, unknown>
  } catch {
    // ignore
  }
  if (!res.ok) {
    const err = (body.error ?? {}) as Record<string, unknown>
    throw new MetaApiError(
      typeof err.message === 'string' ? err.message : `smb_app_data ${syncType} failed (${res.status})`,
      {
        code: typeof err.code === 'number' ? err.code : null,
        fbtraceId: typeof err.fbtrace_id === 'string' ? err.fbtrace_id : null,
        httpStatus: res.status,
      },
    )
  }
  return typeof body.request_id === 'string' ? body.request_id : null
}

export interface CoexistenceSyncResult {
  contacts: { ok: boolean; requestId: string | null; error: string | null }
  history: { ok: boolean; requestId: string | null; error: string | null }
}

/** Contacts first, then history (Meta's documented order). Never throws. */
export async function startCoexistenceSync(
  phoneNumberId: string,
  accessToken: string,
  request: typeof requestSmbAppData = requestSmbAppData,
): Promise<CoexistenceSyncResult> {
  const run = async (kind: SyncKind) => {
    try {
      return { ok: true, requestId: await request(phoneNumberId, accessToken, kind), error: null }
    } catch (e) {
      return { ok: false, requestId: null, error: e instanceof Error ? e.message : String(e) }
    }
  }
  const contacts = await run('smb_app_state_sync')
  const history = await run('history')
  return { contacts, history }
}
