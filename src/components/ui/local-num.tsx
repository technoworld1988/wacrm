'use client'

import { useIntlTag } from '@/hooks/use-intl-tag'
import { fmtNumber } from '@/lib/i18n/format'

/** A count or percentage in the person's language digits (Bengali → ১২). */
export function LocalNum({ value, percent = false }: { value: number; percent?: boolean }) {
  const tag = useIntlTag()
  return <>{percent ? fmtNumber(value / 100, tag, { style: 'percent' }) : fmtNumber(value, tag)}</>
}
