'use client'

import { useLocale } from 'next-intl'
import { intlTag, type IntlTag } from '@/lib/i18n/format'

/** The Intl locale tag for the person's chosen app language. */
export function useIntlTag(): IntlTag {
  return intlTag(useLocale())
}
