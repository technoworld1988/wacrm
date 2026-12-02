'use client'

import { useEffect, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { useFormatter, useTranslations } from 'next-intl'

import { buttonVariants } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { useCan } from '@/hooks/use-can'
import type { MetaCostSummary } from '@/lib/whatsapp/pricing-analytics'
import { Skeleton } from './skeleton'

type Payload =
  | {
      available: true
      sample: boolean
      summary: MetaCostSummary
      freeServiceAllowance: number
      billingUrl: string
    }
  | { available: false }

/**
 * "WhatsApp charges this month" — Meta's own approximate figures for the
 * account's WhatsApp messages. Owners/admins only; hidden when the
 * account isn't connected or Meta doesn't answer.
 */
export function MetaCostCard() {
  const t = useTranslations('Dashboard.overview.metaCost')
  const format = useFormatter()
  const canSee = useCan('edit-settings')
  const [data, setData] = useState<Payload | null>(null)

  useEffect(() => {
    if (!canSee) return
    let alive = true
    fetch('/api/whatsapp/meta-cost')
      .then((r) => (r.ok ? r.json() : { available: false }))
      .then((j: Payload) => alive && setData(j))
      .catch(() => alive && setData({ available: false }))
    return () => {
      alive = false
    }
  }, [canSee])

  if (!canSee || (data && !data.available)) return null

  const money = (n: number, currency: string | null) =>
    currency
      ? format.number(n, { style: 'currency', currency, maximumFractionDigits: 2 })
      : format.number(n, { maximumFractionDigits: 2 })
  const count = (n: number) => format.number(n)

  return (
    <Card className="h-full">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {t('title')}
          {data?.available && data.sample ? (
            <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
              {t('sample')}
            </span>
          ) : null}
        </CardTitle>
        <CardDescription>{t('description')}</CardDescription>
        {data?.available ? (
          <CardAction>
            <a
              href={data.billingUrl}
              target="_blank"
              rel="noreferrer"
              className={buttonVariants({ variant: 'ghost', size: 'sm' })}
            >
              {t('billing')} <ExternalLink className="ml-1 size-3" aria-hidden />
            </a>
          </CardAction>
        ) : null}
      </CardHeader>
      <CardContent>
        {!data || !data.available ? (
          <Skeleton className="h-44 w-full" />
        ) : (
          <MetaCostBody
            s={data.summary}
            allowance={data.freeServiceAllowance}
            money={money}
            count={count}
            t={t}
          />
        )}
      </CardContent>
    </Card>
  )
}

function MetaCostBody({
  s,
  allowance,
  money,
  count,
  t,
}: {
  s: MetaCostSummary
  allowance: number
  money: (n: number, c: string | null) => string
  count: (n: number) => string
  t: ReturnType<typeof useTranslations>
}) {
  const rows: Array<{ key: string; label: string; volume: number; cost: number }> = [
    { key: 'marketing', label: t('marketing'), ...s.charged.marketing },
    { key: 'utility', label: t('utility'), ...s.charged.utility },
    { key: 'authentication', label: t('authentication'), ...s.charged.authentication },
    { key: 'service', label: t('service'), ...s.charged.service },
  ].filter((r) => r.volume > 0 || r.key === 'marketing' || r.key === 'utility')
  const used = Math.min(s.freeServiceUsed, allowance)
  const pct = allowance > 0 ? Math.round((used / allowance) * 100) : 0

  return (
    <div className="space-y-4">
      <div>
        <p className="text-3xl font-semibold tracking-tight text-foreground">
          {s.costUnavailable ? '—' : money(s.totalCost, s.currency)}
        </p>
        <p className="text-xs text-muted-foreground">
          {s.costUnavailable ? t('costUnavailable') : t('approx', { count: count(s.totalVolume) })}
        </p>
      </div>

      <ul className="divide-y divide-border text-sm">
        {rows.map((r) => (
          <li key={r.key} className="flex items-center justify-between gap-3 py-1.5">
            <span className="text-foreground">{r.label}</span>
            <span className="text-muted-foreground">
              {t('messages', { count: count(r.volume) })}
              {!s.costUnavailable ? <span className="ml-2 font-medium text-foreground">{money(r.cost, s.currency)}</span> : null}
            </span>
          </li>
        ))}
      </ul>

      <div className="space-y-1">
        <div className="flex items-center justify-between text-xs">
          <span className="text-foreground">{t('freeReplies')}</span>
          <span className="text-muted-foreground">
            {count(used)} / {count(allowance)}
          </span>
        </div>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
          <div
            className={pct >= 90 ? 'h-full bg-status-warning' : 'h-full bg-primary'}
            style={{ width: `${pct}%` }}
          />
        </div>
        <p className="text-[11px] text-muted-foreground">{t('freeRepliesHint')}</p>
      </div>

      {s.freeFromAds > 0 ? (
        <p className="rounded-md bg-muted px-3 py-2 text-xs text-foreground">
          {t('freeFromAds', { count: count(s.freeFromAds) })}
        </p>
      ) : null}

      <p className="text-[11px] text-muted-foreground">{t('footnote')}</p>
    </div>
  )
}
