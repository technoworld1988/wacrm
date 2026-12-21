"use client";

import { useState } from "react";
import { HONEYPOT_FIELD, STARTED_FIELD } from "@/lib/web-forms/input";

// The visitor-facing form. Plain, light and readable on any client site.
// Texts come from the client's form settings (they can write them in
// any language); field labels default to simple English.

const ERRORS: Record<string, string> = {
  missing_contact: "Please enter your WhatsApp number or email.",
  bad_email: "Please check your email address.",
  empty: "Please fill in the form.",
  limited: "Too many enquiries just now. Please try again in a few minutes.",
  not_found: "This form is no longer available.",
  failed: "Something went wrong. Please try again.",
};

export function EnquiryForm(props: {
  formKey: string;
  color: string;
  title: string;
  intro: string | null;
  buttonLabel: string;
  successMessage: string;
  askEmail: boolean;
  askMessage: boolean;
  messageLabel: string;
  initiallySent: boolean;
  initialError: string | null;
}) {
  const [started] = useState(() => Date.now());
  const [sent, setSent] = useState(props.initiallySent);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(props.initialError ? (ERRORS[props.initialError] ?? ERRORS.failed) : null);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const fd = new FormData(e.currentTarget);
    const body: Record<string, string> = {};
    for (const [k, v] of fd.entries()) if (typeof v === "string") body[k] = v;
    body[STARTED_FIELD] = String(started);
    try {
      body.page_url = document.referrer || window.location.href;
    } catch {
      /* ignore */
    }
    try {
      const res = await fetch(`/api/forms/${props.formKey}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const j = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (res.ok && j.ok) setSent(true);
      else setError(ERRORS[j.error ?? "failed"] ?? ERRORS.failed);
    } catch {
      setError(ERRORS.failed);
    } finally {
      setBusy(false);
    }
  }

  if (sent) {
    return (
      <div className="py-6 text-center" role="status">
        <div
          className="mx-auto mb-3 flex size-12 items-center justify-center rounded-full text-2xl text-white"
          style={{ backgroundColor: props.color }}
          aria-hidden
        >
          ✓
        </div>
        <p className="text-base text-slate-800">{props.successMessage}</p>
      </div>
    );
  }

  const input =
    "mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-[15px] text-slate-900 outline-none focus:border-slate-500 focus:ring-2 focus:ring-slate-200";

  return (
    <form onSubmit={onSubmit} className="space-y-4" noValidate={false}>
      <div>
        <h1 className="text-xl font-semibold text-slate-900">{props.title}</h1>
        {props.intro && <p className="mt-1 text-sm text-slate-600">{props.intro}</p>}
      </div>
      <label className="block text-sm font-medium text-slate-700">
        Name
        <input name="name" required maxLength={120} autoComplete="name" className={input} />
      </label>
      <label className="block text-sm font-medium text-slate-700">
        WhatsApp number
        <input
          name="phone"
          type="tel"
          required={!props.askEmail}
          inputMode="tel"
          maxLength={20}
          autoComplete="tel"
          placeholder="98300 12345"
          className={input}
        />
      </label>
      {props.askEmail && (
        <label className="block text-sm font-medium text-slate-700">
          Email <span className="font-normal text-slate-400">(optional)</span>
          <input name="email" type="email" maxLength={254} autoComplete="email" className={input} />
        </label>
      )}
      {props.askMessage && (
        <label className="block text-sm font-medium text-slate-700">
          {props.messageLabel}
          <textarea name="message" rows={3} maxLength={2000} className={input} />
        </label>
      )}
      {/* Bots fill this; people never see it. */}
      <div aria-hidden className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
        <label>
          Leave empty
          <input name={HONEYPOT_FIELD} tabIndex={-1} autoComplete="off" />
        </label>
      </div>
      {error && (
        <p className="text-sm text-red-600" role="alert">
          {error}
        </p>
      )}
      <button
        type="submit"
        disabled={busy}
        className="w-full rounded-lg px-4 py-2.5 text-[15px] font-semibold text-white disabled:opacity-60"
        style={{ backgroundColor: props.color }}
      >
        {busy ? "Sending…" : props.buttonLabel}
      </button>
    </form>
  );
}
