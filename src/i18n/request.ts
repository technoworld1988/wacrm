import { cookies } from 'next/headers';
import { getRequestConfig } from 'next-intl/server';
import { LOCALE_COOKIE, defaultLocale, isSupportedLocale } from '@/lib/i18n/locales';

export default getRequestConfig(async () => {
  // A person's own pick (Settings → Appearance → Language) wins; otherwise
  // the deployment default (NEXT_PUBLIC_APP_LOCALE), otherwise English.
  let locale: string = defaultLocale();
  try {
    const picked = (await cookies()).get(LOCALE_COOKIE)?.value;
    if (isSupportedLocale(picked)) locale = picked;
  } catch {
    // No request scope (e.g. build-time rendering) — keep the default.
  }

  let messages;
  try {
    messages = (await import(`../../messages/${locale}.json`)).default;
  } catch {
    // Fallback to English if the dictionary for the requested locale doesn't exist yet
    locale = 'en';
    messages = (await import(`../../messages/en.json`)).default;
  }

  return {
    // Pin the digit system for ICU numbers ({count}, plurals, dates in
    // messages): Safari would otherwise print 0-9 for Bengali.
    locale: locale === 'bn' ? 'bn-u-nu-beng' : locale,
    messages
  };
});
