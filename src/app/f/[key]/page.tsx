import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import { PUBLIC_KEY_RE } from "@/lib/web-forms/input";
import { EnquiryForm } from "./enquiry-form";

// Public website enquiry form (migration 074). Shared as a link or
// embedded in a client's site with an <iframe> (framing is allowed for
// /f/* only — see next.config.ts). Found only by its random key.

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Enquiry",
  robots: { index: false, follow: false },
};

const HEX = /^#[0-9a-f]{6}$/i;

export default async function WebFormPage({
  params,
  searchParams,
}: {
  params: Promise<{ key: string }>;
  searchParams: Promise<{ sent?: string; error?: string; embed?: string }>;
}) {
  const { key } = await params;
  const sp = await searchParams;
  if (!PUBLIC_KEY_RE.test(key)) notFound();
  const db = supabaseAdmin();
  const { data: form } = await db
    .from("web_forms")
    .select("account_id, enabled, title, intro, button_label, success_message, ask_email, ask_message, message_label")
    .eq("public_key", key)
    .maybeSingle();
  if (!form || !form.enabled) notFound();
  const { data: account } = await db
    .from("accounts")
    .select("name, brand_name, brand_primary, white_label")
    .eq("id", form.account_id)
    .maybeSingle();

  const business = (account?.white_label ? (account?.brand_name as string | null) : null) || (account?.name as string) || "";
  const color = HEX.test(String(account?.brand_primary ?? "")) ? (account!.brand_primary as string) : "#1f6feb";
  const embedded = sp.embed === "1";

  return (
    <main
      className={embedded ? "min-h-screen bg-white p-3" : "flex min-h-screen items-start justify-center bg-slate-50 px-4 py-10"}
      style={{ colorScheme: "light" }}
    >
      <div className={embedded ? "w-full" : "w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"}>
        <EnquiryForm
          formKey={key}
          color={color}
          title={(form.title as string | null) || `Contact ${business}`.trim()}
          intro={(form.intro as string | null) ?? null}
          buttonLabel={(form.button_label as string | null) || "Send"}
          successMessage={(form.success_message as string | null) || "Thank you! We'll get back to you on WhatsApp shortly."}
          askEmail={form.ask_email !== false}
          askMessage={form.ask_message !== false}
          messageLabel={(form.message_label as string | null) || "Your message"}
          initiallySent={sp.sent === "1"}
          initialError={typeof sp.error === "string" ? sp.error : null}
        />
        {!embedded && <p className="mt-6 text-center text-xs text-slate-400">{business}</p>}
      </div>
    </main>
  );
}
