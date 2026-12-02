"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Languages } from "lucide-react";
import { useLocale } from "next-intl";

import { cn } from "@/lib/utils";
import { LOCALE_LABELS, SUPPORTED_LOCALES, baseLocale, rememberLocale } from "@/lib/i18n/locales";

/**
 * Compact language pills for pages shown before sign-in (login, sign-up,
 * password reset, demo). Same cookie as Settings → Appearance & language.
 */
export function LanguageSwitcher({ className }: { className?: string }) {
  const current = baseLocale(useLocale());
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  return (
    <div
      role="radiogroup"
      aria-label="Language / भाषा / ভাষা"
      aria-busy={pending}
      className={cn(
        "inline-flex items-center gap-1 rounded-full border border-white/20 bg-black/30 p-1 text-xs text-white backdrop-blur",
        className,
      )}
    >
      <Languages className="ml-1.5 size-3.5 opacity-80" aria-hidden />
      {SUPPORTED_LOCALES.map((locale) => {
        const active = locale === current;
        return (
          <button
            key={locale}
            type="button"
            role="radio"
            aria-checked={active}
            lang={locale}
            disabled={pending}
            onClick={() => {
              if (active) return;
              rememberLocale(locale);
              startTransition(() => router.refresh());
            }}
            className={cn(
              "rounded-full px-2.5 py-1 font-medium transition-colors disabled:opacity-60",
              active ? "bg-white text-[#1B1655]" : "hover:bg-white/15",
            )}
          >
            {LOCALE_LABELS[locale]}
          </button>
        );
      })}
    </div>
  );
}
