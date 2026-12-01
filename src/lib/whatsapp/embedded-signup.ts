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
 * is deliberately NOT enabled yet: Meta gives partners a single 24-hour,
 * one-shot chance to import the customer's contacts + chat history after
 * onboarding, and WCRM does not yet handle the `history`,
 * `smb_app_state_sync` and `smb_message_echoes` webhooks. Turning it on
 * before that would silently lose the customer's history.
 */

import crypto from 'node:crypto'
import { MetaApiError } from './meta-api'
import { parseAppSecrets } from './webhook-signature'

const META_GRAPH = 'https://graph.facebook.com/v21.0'

/** Embedded Signup version we launch. v5 is current (Oct 2026). */
export const EMBEDDED_SIGNUP_VERSION = 'v5'

/**
 * `extras` passed to FB.login. Coexistence (WhatsApp Business app
 * onboarding) is on by default in v5, so we opt out explicitly until the
 * history-sync webhooks exist — see the file comment.
 */
export function buildEmbeddedSignupExtras(): Record<string, unknown> {
  return {
    version: EMBEDDED_SIGNUP_VERSION,
    features: [{ name: 'whatsapp_business_app_onboarding', enabled: false }],
  }
}

export interface EmbeddedSignupPublicConfig {
  /** True only when every server + client setting is present. */
  enabled: boolean
  appId: string | null
  configId: string | null
  /** Graph version the JS SDK is initialised with. */
  graphVersion: string
  extras: Record<string, unknown>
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
    extras: buildEmbeddedSignupExtras(),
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
}

/** GET /oauth/access_token — server to server only. */
export async function exchangeCodeForBusinessToken(args: ExchangeCodeArgs): Promise<string> {
  const url = new URL(`${META_GRAPH}/oauth/access_token`)
  url.searchParams.set('client_id', args.appId)
  url.searchParams.set('client_secret', args.appSecret)
  url.searchParams.set('code', args.code)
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
