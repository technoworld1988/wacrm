/**
 * App languages. Each person can pick one in Settings → Appearance; the
 * choice is kept in a cookie on that device. Without a choice the
 * deployment default (NEXT_PUBLIC_APP_LOCALE, else English) is used.
 *
 * Browser-safe: no server imports.
 */
/** Offered to people. (es/pt/ko catalogues still exist for the upstream
 *  project but are no longer offered in WCRM.) */
export const SUPPORTED_LOCALES = ['en', 'hi', 'bn'] as const
export type AppLocale = (typeof SUPPORTED_LOCALES)[number]

export const LOCALE_COOKIE = 'WCRM_LOCALE'

/** Names shown in the picker, each in its own language. */
export const LOCALE_LABELS: Record<AppLocale, string> = {
  en: 'English',
  hi: 'हिन्दी',
  bn: 'বাংলা',
}

export function isSupportedLocale(v: unknown): v is AppLocale {
  return typeof v === 'string' && (SUPPORTED_LOCALES as readonly string[]).includes(v)
}

/** 'bn-u-nu-beng' → 'bn' (the active locale carries a digit-system tag). */
export function baseLocale(locale: string): string {
  return locale.split('-')[0]
}

export function defaultLocale(): AppLocale {
  const env = process.env.NEXT_PUBLIC_APP_LOCALE
  return isSupportedLocale(env) ? env : 'en'
}

/** Browser only: remember this person's language choice on this device. */
export function rememberLocale(locale: AppLocale): void {
  document.cookie = `${LOCALE_COOKIE}=${locale}; path=/; max-age=31536000; samesite=lax`
}
