// Fill a template's {{…}} words for an order or cart. Pure (tested).

import type { StoreItem } from './types'

export interface StoreVars {
  name: string | null
  order?: string | null
  total: number | null
  currency: string | null
  items: StoreItem[]
  status?: string | null
  tracking?: string | null
  trackingUrl?: string | null
  link?: string | null
  store: string
}

export function money(total: number | null, currency: string | null): string {
  if (total === null) return ''
  try {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: currency || 'INR',
      maximumFractionDigits: Number.isInteger(total) ? 0 : 2,
      minimumFractionDigits: Number.isInteger(total) ? 0 : 2,
    }).format(total)
  } catch {
    return `${currency ?? ''} ${total}`.trim()
  }
}

/** "2 x Blue Saree, 1 x Ring and 3 more" — short enough for a template. */
export function itemsText(items: StoreItem[], max = 3): string {
  const shown = items.slice(0, max).map((i) => `${i.quantity} x ${i.name.slice(0, 60)}`)
  const more = items.length - shown.length
  return shown.join(', ') + (more > 0 ? ` and ${more} more` : '')
}

export function renderStoreVariable(tpl: string, v: StoreVars): string {
  const name = v.name?.trim() || 'there'
  const map: Record<string, string> = {
    name,
    first_name: name.split(/\s+/)[0],
    order: v.order ?? '',
    total: money(v.total, v.currency),
    items: itemsText(v.items),
    status: v.status ?? '',
    tracking: v.tracking ?? '',
    tracking_url: v.trackingUrl ?? '',
    link: v.link ?? '',
    store: v.store,
  }
  const out = tpl
    .replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (whole, key: string) => map[key.toLowerCase()] ?? whole)
    // Meta rejects newlines, tabs, 4+ spaces and empty parameters.
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 900)
  return out || '-'
}
