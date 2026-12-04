'use client'

import { useCallback } from 'react'
import { useTranslations } from 'next-intl'
import { splitDuration } from '@/lib/dashboard/overview'
import { useIntlTag } from '@/hooks/use-intl-tag'
import { fmtNumber } from '@/lib/i18n/format'

export function useFormatDuration() {
  const t = useTranslations('Dashboard.overview.duration')
  const tag = useIntlTag()
  return useCallback(
    (minutes: number) => {
      const parts = splitDuration(minutes)
      const unit = parts.unit
      // Pre-format so Bengali shows ১ দিন ২ ঘ., not 1 দিন 2 ঘ.
      const value = fmtNumber(parts.value, tag)
      const remainder = parts.remainder ? fmtNumber(parts.remainder, tag) : 0
      if (unit === 'seconds') return t('seconds', { value })
      if (unit === 'minutes') return t('minutes', { value })
      if (unit === 'hours') return remainder ? t('hours', { value, remainder }) : t('hoursOnly', { value })
      return remainder ? t('days', { value, remainder }) : t('daysOnly', { value })
    },
    [t, tag],
  )
}
