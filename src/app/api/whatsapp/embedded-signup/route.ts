import { canAddNumber, listAccountNumbers, numberLimit } from '@/lib/whatsapp/numbers'
import { NextResponse } from 'next/server'
import { createClient as createAdminClient } from '@supabase/supabase-js'
import {
  ForbiddenError,
  UnauthorizedError,
  requireRole,
  toErrorResponse,
} from '@/lib/auth/account'
import {
  listWabaPhoneNumbers,
  registerPhoneNumber,
  subscribeWabaToApp,
  getWabaCurrency,
  wabaCurrencyStatus,
} from '@/lib/whatsapp/meta-api'
import {
  derivePhonePin,
  exchangeCodeForBusinessToken,
  getEmbeddedSignupPublicConfig,
  onboardEmbeddedSignup,
  startCoexistenceSync,
  type OnboardStep,
} from '@/lib/whatsapp/embedded-signup'
import { explainMetaError, metaErrorPayload } from '@/lib/whatsapp/meta-error-explain'
import { parseAppSecrets } from '@/lib/whatsapp/webhook-signature'
import { encrypt } from '@/lib/whatsapp/encryption'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'

/**
 * Connect WhatsApp (Meta Embedded Signup).
 *
 * GET  → what the browser needs to open Meta's popup, or `enabled: false`
 *        with the missing settings. Hidden until the operator sets
 *        META_EMBEDDED_SIGNUP_CONFIG_ID, so shipping this code changes
 *        nothing for existing accounts.
 * POST → finish onboarding after the popup: exchange the code, check the
 *        number, subscribe the webhook, register the number, save.
 *        Writes the same `whatsapp_config` columns as the manual form.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _admin: any = null
function supabaseAdmin() {
  if (!_admin) {
    _admin = createAdminClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
    )
  }
  return _admin
}

const DIGITS = /^\d{1,32}$/

const STEP_MESSAGES: Record<OnboardStep, string> = {
  exchange_code:
    'Meta did not accept the sign-in code. It expires after 5 minutes — please click Connect WhatsApp and try again.',
  waba_phone_numbers: 'Could not read the phone numbers in your WhatsApp account from Meta.',
  no_phone_number:
    'We could not find the phone number you chose in that WhatsApp account. Please try again and pick the number on the last step.',
  number_claimed: 'This WhatsApp number is already connected to another WCRM account.',
  subscribe_waba:
    'Your number was added, but WCRM could not subscribe to its messages. Please try again; if it repeats, contact support.',
}

export async function GET() {
  try {
    await requireRole('admin')
    const cfg = getEmbeddedSignupPublicConfig()
    // Never expose which server secrets exist to the browser beyond a flag.
    return NextResponse.json({
      enabled: cfg.enabled,
      appId: cfg.enabled ? cfg.appId : null,
      configId: cfg.enabled ? cfg.configId : null,
      graphVersion: cfg.graphVersion,
      extras: cfg.extras,
      coexistence: cfg.coexistence,
    })
  } catch (error) {
    if (error instanceof UnauthorizedError || error instanceof ForbiddenError) {
      return toErrorResponse(error)
    }
    return NextResponse.json({ enabled: false }, { status: 200 })
  }
}

export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')

    const limit = checkRateLimit(`whatsapp-admin:${userId}`, RATE_LIMITS.whatsappAdmin)
    if (!limit.success) return rateLimitResponse(limit)

    const cfg = getEmbeddedSignupPublicConfig()
    if (!cfg.enabled || !cfg.appId) {
      return NextResponse.json(
        { error: 'Connect WhatsApp is not switched on for this server yet.' },
        { status: 503 },
      )
    }
    const appSecret = parseAppSecrets(process.env.META_PLATFORM_APP_SECRET)[0]
    const pinSecret = process.env.ENCRYPTION_KEY
    if (!appSecret || !pinSecret) {
      return NextResponse.json(
        { error: 'Connect WhatsApp is missing a server setting.' },
        { status: 503 },
      )
    }

    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
    const code = typeof body.code === 'string' ? body.code.trim() : ''
    const wabaId = typeof body.waba_id === 'string' ? body.waba_id.trim() : ''
    const phoneRaw = typeof body.phone_number_id === 'string' ? body.phone_number_id.trim() : ''
    const coexistence = body.coexistence === true

    if (!code || code.length > 4096) {
      return NextResponse.json({ error: 'Missing sign-in code from Meta.' }, { status: 400 })
    }
    if (!DIGITS.test(wabaId)) {
      return NextResponse.json({ error: 'Missing WhatsApp account ID from Meta.' }, { status: 400 })
    }
    if (phoneRaw && !DIGITS.test(phoneRaw)) {
      return NextResponse.json({ error: 'Invalid phone number ID.' }, { status: 400 })
    }
    if (coexistence && !cfg.coexistence) {
      // Switched off: the history/contacts import webhooks are not
      // subscribed yet, and Meta allows only one 24-hour import window.
      return NextResponse.json(
        {
          error:
            'Connecting a number that is still used in the WhatsApp Business app is not available yet.',
        },
        { status: 400 },
      )
    }

    // Several numbers (073). Reconnecting a number this account already
    // has updates it. A new number is added if the plan allows; on a
    // one-number plan it replaces the current number (the old behaviour).
    const numbers = await listAccountNumbers(supabase, accountId, 'id, phone_number_id, is_default, created_at')
    const sameNumber = phoneRaw ? numbers.find((n) => n.phone_number_id === phoneRaw) : undefined
    let replaceId: string | null = sameNumber?.id ?? null
    if (!sameNumber && numbers.length > 0) {
      const limit = await numberLimit(supabaseAdmin(), accountId)
      if (!canAddNumber(numbers.length, limit)) {
        if (limit === 1 && numbers.length === 1) {
          replaceId = numbers[0].id
        } else {
          return NextResponse.json(
            {
              error: `Your plan allows ${limit} WhatsApp numbers. Remove one in Settings first, or ask TECHNO WORLD to upgrade your plan.`,
              code: 'number_limit_reached',
            },
            { status: 402 },
          )
        }
      }
    }

    const result = await onboardEmbeddedSignup(
      { code, wabaId, phoneNumberId: phoneRaw || null, coexistence },
      {
        exchangeCode: (c) =>
          exchangeCodeForBusinessToken({ code: c, appId: cfg.appId!, appSecret }),
        listNumbers: (w, token) => listWabaPhoneNumbers({ wabaId: w, accessToken: token }),
        subscribe: (w, token) => subscribeWabaToApp({ wabaId: w, accessToken: token }),
        register: (p, token, pin) =>
          registerPhoneNumber({ phoneNumberId: p, accessToken: token, pin }),
        derivePin: (p) => derivePhonePin(p, pinSecret),
        numberClaimedElsewhere: async (p) => {
          const { data, error } = await supabaseAdmin()
            .from('whatsapp_config')
            .select('account_id')
            .eq('phone_number_id', p)
            .neq('account_id', accountId)
            .maybeSingle()
          if (error) throw error
          return Boolean(data)
        },
      },
    )

    if (!result.ok) {
      const status = result.step === 'number_claimed' ? 409 : 400
      const meta =
        result.step === 'waba_phone_numbers' || result.step === 'subscribe_waba'
          ? metaErrorPayload(explainMetaError(result.error, result.step, { wabaId }))
          : null
      console.error('[embedded-signup] failed at', result.step, result.error)
      return NextResponse.json({ error: STEP_MESSAGES[result.step], step: result.step, meta }, { status })
    }

    let encryptedToken: string
    try {
      encryptedToken = encrypt(result.accessToken)
    } catch {
      return NextResponse.json({ error: 'Could not secure the connection token.' }, { status: 500 })
    }

    const now = new Date().toISOString()
    const row = {
      phone_number_id: result.phoneNumberId,
      waba_id: result.wabaId,
      access_token: encryptedToken,
      status: result.registrationError ? 'disconnected' : 'connected',
      connected_at: result.registrationError ? null : now,
      registered_at: result.registered ? now : null,
      subscribed_apps_at: now,
      last_registration_error: result.registrationError,
      display_phone_number: result.displayPhoneNumber,
      updated_at: now,
    }

    // The popup may report a number the body didn't name; match again.
    const existingId =
      numbers.find((n) => n.phone_number_id === result.phoneNumberId)?.id ?? replaceId

    const { error: saveError } = existingId
      ? await supabase.from('whatsapp_config').update(row).eq('id', existingId).eq('account_id', accountId)
      : await supabase
          .from('whatsapp_config')
          .insert({ account_id: accountId, user_id: userId, is_default: numbers.length === 0, ...row })

    if (saveError) {
      console.error('[embedded-signup] save failed:', saveError)
      return NextResponse.json({ error: 'Could not save the connection.' }, { status: 500 })
    }

    // Coexistence: start the one-time contacts + chat history import now —
    // Meta allows it once, within 24 hours of onboarding. The data then
    // arrives as webhooks (coexistence-webhook.ts). Best-effort: a failure
    // is reported to the admin but the connection itself is fine.
    const sync = coexistence
      ? await startCoexistenceSync(result.phoneNumberId, result.accessToken)
      : null
    if (sync && (!sync.contacts.ok || !sync.history.ok)) {
      console.error('[embedded-signup] coexistence sync request failed:', sync)
    }

    const currency = await getWabaCurrency({ wabaId: result.wabaId, accessToken: result.accessToken })

    return NextResponse.json({
      currency,
      currency_status: wabaCurrencyStatus(currency),
      coexistence,
      sync: sync
        ? { contacts: sync.contacts.ok, history: sync.history.ok }
        : null,
      success: !result.registrationError,
      saved: true,
      registered: result.registered,
      registration_error: result.registrationError,
      phone_number_id: result.phoneNumberId,
      display_phone_number: result.displayPhoneNumber,
      waba_id: result.wabaId,
      // Meta: the customer must add a payment method in WhatsApp Manager,
      // or replies stop after the free monthly service-message tier.
      payment_method_url: 'https://business.facebook.com/wa/manage/home/',
    })
  } catch (error) {
    if (error instanceof UnauthorizedError || error instanceof ForbiddenError) {
      return toErrorResponse(error)
    }
    console.error('[embedded-signup] unexpected error:', error)
    return NextResponse.json({ error: 'Something went wrong connecting WhatsApp.' }, { status: 500 })
  }
}
