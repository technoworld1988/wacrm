/**
 * "WhatsApp charges this month" — Meta's own pricing analytics for the
 * account's WhatsApp Business Account (Messaging account).
 *
 * GET /{waba_id}?fields=currency,pricing_analytics
 *       .start(<unix>).end(<unix>).granularity(MONTHLY)
 *       .dimensions(PRICING_CATEGORY,PRICING_TYPE)
 *
 * Each data point carries `volume` (delivered messages), `cost`
 * (approximate, in the Messaging account's currency), `pricing_category`
 * (MARKETING, UTILITY, AUTHENTICATION, SERVICE, …) and `pricing_type`
 * (REGULAR = charged, FREE_CUSTOMER_SERVICE = within the free monthly
 * service tier, FREE_ENTRY_POINT = free because the chat started from a
 * Click-to-WhatsApp ad / Page button).
 *
 * Meta: data is approximate and may differ from the invoice; COST is not
 * returned for accounts on a Solution Partner's credit line (WCRM clients
 * pay Meta directly, so it is). No WCRM database storage needed.
 */

const META_GRAPH = 'https://graph.facebook.com/v21.0'

/** Free service (reply) messages per business phone number per month (Meta, Oct 2026). */
export const FREE_SERVICE_PER_NUMBER = 1000

export type PricingCategory =
  | 'MARKETING'
  | 'MARKETING_LITE'
  | 'UTILITY'
  | 'AUTHENTICATION'
  | 'AUTHENTICATION_INTERNATIONAL'
  | 'SERVICE'
  | 'REFERRAL_CONVERSION'

export interface PricingDataPoint {
  start?: number
  end?: number
  volume?: number
  cost?: number
  pricing_type?: string
  pricing_category?: string
  country?: string
}

export interface CategoryTotal {
  volume: number
  cost: number
}

export interface MetaCostSummary {
  currency: string | null
  /** Approximate charged amount this month. */
  totalCost: number
  /** Charged (REGULAR) messages and cost per category. */
  charged: Record<'marketing' | 'utility' | 'authentication' | 'service' | 'other', CategoryTotal>
  /** Replies delivered inside the free monthly service tier. */
  freeServiceUsed: number
  /** Messages that were free because the chat came from an ad (free entry point). */
  freeFromAds: number
  /** All delivered messages this month. */
  totalVolume: number
  /** True when Meta returned no cost figures (e.g. partner credit line). */
  costUnavailable: boolean
}

function bucket(category: string | undefined): keyof MetaCostSummary['charged'] {
  switch (category) {
    case 'MARKETING':
    case 'MARKETING_LITE':
      return 'marketing'
    case 'UTILITY':
      return 'utility'
    case 'AUTHENTICATION':
    case 'AUTHENTICATION_INTERNATIONAL':
      return 'authentication'
    case 'SERVICE':
      return 'service'
    default:
      return 'other'
  }
}

const zero = (): CategoryTotal => ({ volume: 0, cost: 0 })
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

/** Fold Meta's data points into the card's figures. Pure; unit-tested. */
export function summarizePricing(
  points: PricingDataPoint[],
  currency: string | null,
): MetaCostSummary {
  const charged = { marketing: zero(), utility: zero(), authentication: zero(), service: zero(), other: zero() }
  let freeServiceUsed = 0
  let freeFromAds = 0
  let totalVolume = 0
  let totalCost = 0
  let sawCost = false

  for (const p of points) {
    const volume = num(p.volume)
    const cost = num(p.cost)
    if (typeof p.cost === 'number') sawCost = true
    totalVolume += volume
    totalCost += cost
    const type = (p.pricing_type ?? '').toUpperCase()
    if (type === 'FREE_ENTRY_POINT') {
      freeFromAds += volume
    } else if (type === 'FREE_CUSTOMER_SERVICE') {
      if ((p.pricing_category ?? '').toUpperCase() === 'SERVICE') freeServiceUsed += volume
    } else {
      const b = bucket(p.pricing_category?.toUpperCase())
      charged[b].volume += volume
      charged[b].cost += cost
    }
  }

  const round = (n: number) => Math.round(n * 100) / 100
  for (const k of Object.keys(charged) as Array<keyof typeof charged>) {
    charged[k].cost = round(charged[k].cost)
  }
  return {
    currency,
    totalCost: round(totalCost),
    charged,
    freeServiceUsed,
    freeFromAds,
    totalVolume,
    costUnavailable: !sawCost && totalVolume > 0,
  }
}

/** Start of the current calendar month in India time (UTC+5:30), as unix seconds. */
export function monthStartIst(now = new Date()): number {
  const IST_MS = 330 * 60 * 1000
  const ist = new Date(now.getTime() + IST_MS)
  const startIstAsUtc = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1)
  return Math.floor((startIstAsUtc - IST_MS) / 1000)
}

export class PricingAnalyticsError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
    this.name = 'PricingAnalyticsError'
  }
}

/** Fetch this month's pricing analytics for one WABA from Meta. */
export async function fetchMonthPricing(args: {
  wabaId: string
  accessToken: string
  now?: Date
}): Promise<MetaCostSummary> {
  const now = args.now ?? new Date()
  const start = monthStartIst(now)
  const end = Math.floor(now.getTime() / 1000)
  const field =
    `pricing_analytics.start(${start}).end(${end}).granularity(MONTHLY)` +
    `.dimensions(PRICING_CATEGORY,PRICING_TYPE)`
  const url = `${META_GRAPH}/${encodeURIComponent(args.wabaId)}?fields=currency,${field}`
  const res = await fetch(url, { headers: { Authorization: `Bearer ${args.accessToken}` }, cache: 'no-store' })
  let body: Record<string, unknown> = {}
  try {
    body = (await res.json()) as Record<string, unknown>
  } catch {
    // ignore
  }
  if (!res.ok) {
    const err = (body.error ?? {}) as Record<string, unknown>
    throw new PricingAnalyticsError(
      typeof err.message === 'string' ? err.message : `Meta pricing analytics failed (${res.status})`,
      res.status,
    )
  }
  const pa = (body.pricing_analytics ?? {}) as { data?: Array<{ data_points?: PricingDataPoint[] }> }
  const points = (pa.data ?? []).flatMap((d) => d.data_points ?? [])
  const currency = typeof body.currency === 'string' ? body.currency : null
  return summarizePricing(points, currency)
}

/** Figures shown on the demo account's dashboard (clearly labelled as sample). */
export function sampleMetaCost(): MetaCostSummary {
  return summarizePricing(
    [
      { pricing_category: 'MARKETING', pricing_type: 'REGULAR', volume: 420, cost: 362.5 },
      { pricing_category: 'UTILITY', pricing_type: 'REGULAR', volume: 310, cost: 35.65 },
      { pricing_category: 'AUTHENTICATION', pricing_type: 'REGULAR', volume: 40, cost: 4.6 },
      { pricing_category: 'SERVICE', pricing_type: 'FREE_CUSTOMER_SERVICE', volume: 860 },
      { pricing_category: 'SERVICE', pricing_type: 'FREE_ENTRY_POINT', volume: 95 },
      { pricing_category: 'MARKETING', pricing_type: 'FREE_ENTRY_POINT', volume: 18 },
    ],
    'INR',
  )
}
