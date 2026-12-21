import { NextResponse } from 'next/server'
import { createClient as createAdminClient } from '@supabase/supabase-js'
import {
  ForbiddenError,
  UnauthorizedError,
  requireRole,
  toErrorResponse,
} from '@/lib/auth/account'
import { pickAccountNumber } from '@/lib/whatsapp/numbers'
import { decrypt } from '@/lib/whatsapp/encryption'
import {
  FREE_SERVICE_PER_NUMBER,
  fetchMonthPricing,
  sampleMetaCost,
  type MetaCostSummary,
} from '@/lib/whatsapp/pricing-analytics'

/**
 * GET /api/whatsapp/meta-cost — "WhatsApp charges this month" for the
 * dashboard card. Owners/admins only (it's billing). Reads Meta's own
 * pricing analytics for the account's WABA; nothing is stored.
 *
 * Demo accounts get clearly-labelled sample figures. Any failure returns
 * `available: false` so the dashboard simply hides the card.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _admin: any = null
function supabaseAdmin() {
  if (!_admin) {
    _admin = createAdminClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
  }
  return _admin
}

// Per-instance cache: Meta's figures move slowly and the dashboard
// refreshes often. 15 minutes keeps us well clear of Meta rate limits.
const TTL_MS = 15 * 60 * 1000
const cache = new Map<string, { at: number; body: Record<string, unknown> }>()

export async function GET() {
  try {
    const { accountId } = await requireRole('admin')

    const hit = cache.get(accountId)
    if (hit && Date.now() - hit.at < TTL_MS) return NextResponse.json(hit.body)

    const db = supabaseAdmin()
    const { data: account } = await db.from('accounts').select('is_demo').eq('id', accountId).maybeSingle()
    if (account?.is_demo) {
      return NextResponse.json(payload(sampleMetaCost(), 1, true))
    }

    // Charges are per WhatsApp Business Account; use the default number's.
    const cfg = await pickAccountNumber(db, accountId, {
      columns: 'id, waba_id, access_token, status, is_default, created_at',
    }).catch(() => null)
    if (!cfg?.waba_id || !cfg.access_token) {
      return NextResponse.json({ available: false, reason: 'not_connected' })
    }

    let token: string
    try {
      token = decrypt(cfg.access_token)
    } catch {
      return NextResponse.json({ available: false, reason: 'token' })
    }

    let summary: MetaCostSummary
    try {
      summary = await fetchMonthPricing({ wabaId: cfg.waba_id, accessToken: token })
    } catch (err) {
      console.error('[meta-cost] pricing analytics failed:', err instanceof Error ? err.message : err)
      return NextResponse.json({ available: false, reason: 'meta_error' })
    }

    const body = payload(summary, 1, false)
    cache.set(accountId, { at: Date.now(), body })
    return NextResponse.json(body)
  } catch (error) {
    if (error instanceof UnauthorizedError || error instanceof ForbiddenError) {
      return toErrorResponse(error)
    }
    console.error('[meta-cost] unexpected error:', error)
    return NextResponse.json({ available: false, reason: 'error' })
  }
}

function payload(summary: MetaCostSummary, numbers: number, sample: boolean) {
  return {
    available: true,
    sample,
    summary,
    freeServiceAllowance: FREE_SERVICE_PER_NUMBER * numbers,
    billingUrl: 'https://business.facebook.com/billing_hub/payment_activity',
  }
}
