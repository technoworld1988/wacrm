import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { LanguageSwitcher } from "@/components/language-switcher";
import { createClient } from "@/lib/supabase/server";
import { DEMO_VISITOR_EMAIL } from "@/lib/demo/provision";
import { SUPPORT_WHATSAPP } from "@/lib/brand/contact";

// Public landing for the live demo — the page ads link to. One button
// signs the visitor into a read-only sample account (see
// /api/demo/start); nothing they do can reach a real customer.

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("DemoPage");
  return { title: t("metaTitle"), description: t("metaDescription") };
}

const TRY = ["Inbox", "FollowUps", "Pipelines", "Broadcasts", "Automations"] as const;

export default async function DemoPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  const t = await getTranslations("DemoPage");
  const errorText = error === "busy" ? t("errorBusy") : error === "failed" ? t("errorFailed") : null;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const isVisitor = user?.email === DEMO_VISITOR_EMAIL;
  const signedInElsewhere = Boolean(user) && !isVisitor;
  const whatsapp = `${SUPPORT_WHATSAPP}?text=${encodeURIComponent(t("whatsappText"))}`;

  return (
    <div className="min-h-screen bg-[#F1F2FA] text-[#1B1655]">
      <header className="brand-aurora-bg">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-4 px-4 py-4">
          <span className="inline-flex rounded-lg bg-white p-1">
            {/* eslint-disable-next-line @next/next/no-img-element -- static brand asset */}
            <img src="/brand/technoworld-logo.webp" alt="TECHNO WORLD" className="h-10 w-auto rounded-md" />
          </span>
          <div className="flex items-center gap-3">
            <LanguageSwitcher className="hidden sm:inline-flex" />
            <span className="text-sm font-semibold text-[#F0CF86]">WCRM</span>
          </div>
        </div>
      </header>
      <div className="brand-bar" />

      <main className="mx-auto max-w-3xl px-4 py-8 sm:py-12">
        <LanguageSwitcher className="mb-5 sm:hidden" />
        <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">{t("title")}</h1>
        <p className="mt-3 max-w-2xl text-base text-[#55577F]">
          {t.rich("intro", { strong: (c) => <strong>{c}</strong> })}
        </p>

        {errorText && (
          <p className="mt-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{errorText}</p>
        )}

        <div className="mt-6 flex flex-wrap items-center gap-3">
          {isVisitor ? (
            <Link
              href="/dashboard"
              className="rounded-xl bg-[#3E6FD6] px-6 py-3 text-base font-semibold text-white shadow-sm hover:bg-[#2C69A7]"
            >
              {t("continue")}
            </Link>
          ) : (
            <form action="/api/demo/start" method="post">
              <button
                type="submit"
                className="rounded-xl bg-[#3E6FD6] px-6 py-3 text-base font-semibold text-white shadow-sm hover:bg-[#2C69A7]"
              >
                {t("open")}
              </button>
            </form>
          )}
          <a
            href={whatsapp}
            target="_blank"
            rel="noopener noreferrer"
            className="rounded-xl border border-[#1B1655]/15 bg-white px-6 py-3 text-base font-semibold hover:border-[#1B1655]/40"
          >
            {t("whatsapp")}
          </a>
        </div>
        {signedInElsewhere && (
          <p className="mt-3 text-sm text-[#55577F]">
            {t("signedInElsewhere", { email: user?.email ?? "" })}
          </p>
        )}

        <h2 className="mt-10 text-lg font-semibold">{t("whatToTry")}</h2>
        <ul className="mt-3 grid gap-3 sm:grid-cols-2">
          {TRY.map((key) => (
            <li key={key} className="rounded-2xl border border-[#1B1655]/10 bg-white p-4 shadow-sm">
              <p className="font-semibold">{t(`try${key}Title`)}</p>
              <p className="mt-1 text-sm text-[#55577F]">{t(`try${key}Text`)}</p>
            </li>
          ))}
        </ul>

        <p className="mt-10 text-xs text-[#55577F]">
          {t("footer")} ·{" "}
          <Link href="/privacy" className="underline">
            {t("privacy")}
          </Link>{" "}
          ·{" "}
          <Link href="/terms" className="underline">
            {t("terms")}
          </Link>
        </p>
      </main>
    </div>
  );
}
