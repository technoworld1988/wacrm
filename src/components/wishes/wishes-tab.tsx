"use client";

// Follow-ups → Wishes: birthday & anniversary greetings sent automatically
// on the day (India time), plus who is due today and in the next 7 days.

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { AlertTriangle, CalendarHeart, Cake, Check, Gift, Heart, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useCan } from "@/hooks/use-can";
import { countPlaceholders } from "@/lib/followups/schedule";
import { WISH_KINDS, istNow, monthDaysForToday, parseMonthDay, upcomingMonthDays, type WishKind } from "@/lib/wishes/schedule";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { sendJson } from "@/components/followups/shared";

interface Tpl {
  name: string;
  language: string | null;
  category: string;
  body_text: string;
}

interface SettingsRow {
  enabled: boolean;
  send_hour: number;
  birthday_template_name: string | null;
  birthday_template_language: string;
  birthday_variables: string[];
  anniversary_template_name: string | null;
  anniversary_template_language: string;
  anniversary_variables: string[];
}

interface ContactRow {
  id: string;
  name: string | null;
  phone: string | null;
  birthday: string | null;
  anniversary: string | null;
  conversations?: { id: string }[];
}

interface LogRow {
  id: string;
  contact_id: string;
  kind: WishKind;
  status: "sending" | "sent" | "failed";
  error: string | null;
  created_at: string;
  contact?: { name: string | null; phone: string | null } | null;
}

const TOKENS = ["{{first_name}}", "{{name}}"];
const HOURS = [7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19];

export function WishesTab() {
  const t = useTranslations("Wishes");
  const format = useFormatter();
  const router = useRouter();
  const { accountId } = useAuth();
  const canEdit = useCan("edit-settings");
  const [loading, setLoading] = useState(true);
  const [setupPending, setSetupPending] = useState(false);
  const [settings, setSettings] = useState<SettingsRow | null>(null);
  const [contacts, setContacts] = useState<ContactRow[]>([]);
  const [log, setLog] = useState<LogRow[]>([]);
  const [failed, setFailed] = useState<LogRow[]>([]);
  const [version, setVersion] = useState(0);
  const [now, setNow] = useState<Date | null>(null);
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    const supabase = createClient();
    const at = new Date();
    const week = upcomingMonthDays(at, 7);
    const year = istNow(at).year;
    const sel = "id, name, phone, birthday, anniversary, conversations(id)";
    Promise.all([
      supabase.from("wish_settings").select("*").eq("account_id", accountId).maybeSingle(),
      supabase.from("contacts").select(sel).eq("account_id", accountId).in("birthday", [...week, "02-29"]).limit(300),
      supabase.from("contacts").select(sel).eq("account_id", accountId).in("anniversary", [...week, "02-29"]).limit(300),
      supabase.from("wish_log").select("id, contact_id, kind, status, error, created_at").eq("account_id", accountId).eq("year", year).limit(1000),
      supabase
        .from("wish_log")
        .select("id, contact_id, kind, status, error, created_at, contact:contacts(name, phone)")
        .eq("account_id", accountId)
        .eq("status", "failed")
        .gte("created_at", new Date(at.getTime() - 30 * 86_400_000).toISOString())
        .order("created_at", { ascending: false })
        .limit(30),
    ]).then(([s, bd, an, lg, fl]) => {
      if (cancelled) return;
      // The database update for wishes hasn't been applied on this server yet.
      if (s.error || bd.error) {
        setSetupPending(true);
        setLoading(false);
        return;
      }
      const byId = new Map<string, ContactRow>();
      for (const c of [...((bd.data ?? []) as ContactRow[]), ...((an.data ?? []) as ContactRow[])]) byId.set(c.id, c);
      setSettings((s.data as SettingsRow | null) ?? null);
      setContacts([...byId.values()]);
      setLog((lg.data ?? []) as LogRow[]);
      setFailed((fl.data ?? []) as unknown as LogRow[]);
      setNow(at);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [accountId, version]);

  const days = useMemo(() => (now ? upcomingMonthDays(now, 7) : []), [now]);
  const todayKeys = useMemo(() => (now ? monthDaysForToday(now) : []), [now]);

  // One entry per contact + kind whose date falls in the next 7 days.
  const entries = useMemo(() => {
    const out: { contact: ContactRow; kind: WishKind; offset: number }[] = [];
    for (const c of contacts) {
      for (const kind of WISH_KINDS) {
        const md = c[kind];
        if (!md) continue;
        const offset = todayKeys.includes(md) ? 0 : days.indexOf(md);
        if (offset >= 0) out.push({ contact: c, kind, offset });
      }
    }
    return out.sort((a, b) => a.offset - b.offset || (a.contact.name ?? "").localeCompare(b.contact.name ?? ""));
  }, [contacts, days, todayKeys]);

  const today = entries.filter((e) => e.offset === 0);
  const upcoming = entries.filter((e) => e.offset > 0);
  const logFor = (contactId: string, kind: WishKind) => log.find((l) => l.contact_id === contactId && l.kind === kind);
  const label = (c?: { name: string | null; phone: string | null } | null) => c?.name || c?.phone || "—";
  const chatHref = (c: ContactRow) => (c.conversations?.[0]?.id ? `/inbox?c=${c.conversations[0].id}` : null);

  if (loading) {
    return (
      <div className="flex justify-center py-16">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (setupPending) {
    return (
      <div className="rounded-xl border border-dashed border-border p-8 text-center">
        <CalendarHeart className="mx-auto h-8 w-8 text-muted-foreground" />
        <p className="mt-2 font-medium text-foreground">{t("pendingTitle")}</p>
        <p className="mt-1 text-sm text-muted-foreground">{t("pendingHint")}</p>
      </div>
    );
  }

  const active = Boolean(settings?.enabled && (settings.birthday_template_name || settings.anniversary_template_name));
  const sendHour = settings?.send_hour ?? 9;

  return (
    <div className="space-y-4">
      {!active && (
        <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-foreground">{t("offBanner")}</p>
      )}

      <section className="rounded-xl border border-border bg-card">
        <h2 className="flex items-center gap-2 border-b border-border px-4 py-3 text-sm font-semibold text-foreground">
          <Gift className="h-4 w-4 text-primary" />
          {t("todayTitle")}
          <span className="text-muted-foreground">({today.length})</span>
        </h2>
        {today.length === 0 ? (
          <p className="px-4 py-4 text-sm text-muted-foreground">{t("todayEmpty")}</p>
        ) : (
          <ul className="divide-y divide-border">
            {today.map(({ contact, kind }) => {
              const l = logFor(contact.id, kind);
              const href = chatHref(contact);
              return (
                <li key={`${contact.id}-${kind}`} className="flex flex-wrap items-center gap-3 px-4 py-3">
                  <KindIcon kind={kind} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-foreground">{label(contact)}</p>
                    <p className={cn("text-xs", l?.status === "failed" ? "text-red-500" : "text-muted-foreground")}>
                      {t(kind)} ·{" "}
                      {l?.status === "sent"
                        ? t("statusSent")
                        : l?.status === "failed"
                          ? t("statusFailed", { error: l.error ?? "" })
                          : l?.status === "sending"
                            ? t("statusSending")
                            : active
                              ? t("statusWillSend", { time: format.dateTime(new Date(Date.UTC(2000, 0, 1, sendHour - 5, 30)), { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" }) })
                              : t("statusOff")}
                    </p>
                  </div>
                  {l?.status === "sent" && <Check className="h-4 w-4 text-emerald-500" aria-hidden />}
                  {href && (
                    <Button size="sm" variant="outline" className="h-8 shrink-0" onClick={() => router.push(href)}>
                      {t("openChat")}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="rounded-xl border border-border bg-card">
        <h2 className="flex items-center gap-2 border-b border-border px-4 py-3 text-sm font-semibold text-foreground">
          <CalendarHeart className="h-4 w-4 text-primary" />
          {t("upcomingTitle")}
          <span className="text-muted-foreground">({upcoming.length})</span>
        </h2>
        {upcoming.length === 0 ? (
          <p className="px-4 py-4 text-sm text-muted-foreground">{t("upcomingEmpty")}</p>
        ) : (
          <ul className="divide-y divide-border">
            {upcoming.map(({ contact, kind, offset }) => (
              <li key={`${contact.id}-${kind}`} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <KindIcon kind={kind} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-foreground">{label(contact)}</p>
                  <p className="text-xs text-muted-foreground">
                    {t(kind)} · <MonthDay md={contact[kind]} /> · {t("inDays", { count: offset })}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {failed.length > 0 && (
        <section className="rounded-xl border border-border bg-card">
          <h2 className="flex items-center gap-2 border-b border-border px-4 py-3 text-sm font-semibold text-foreground">
            <AlertTriangle className="h-4 w-4 text-red-500" />
            {t("failedTitle")}
            <span className="text-muted-foreground">({failed.length})</span>
          </h2>
          <ul className="divide-y divide-border">
            {failed.map((l) => (
              <li key={l.id} className="px-4 py-3">
                <p className="truncate text-sm font-medium text-foreground">{label(l.contact)}</p>
                <p className="line-clamp-2 text-xs text-red-500">
                  {t(l.kind)} · {l.error ?? ""}
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}

      <WishSettings initial={settings} canEdit={canEdit} onSaved={reload} />
    </div>
  );
}

function KindIcon({ kind }: { kind: WishKind }) {
  const Icon = kind === "birthday" ? Cake : Heart;
  return (
    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
      <Icon className="h-4 w-4" aria-hidden />
    </span>
  );
}

/** "25 Dec" in the person's language. */
export function MonthDay({ md }: { md: string | null }) {
  const p = parseMonthDay(md);
  const format = useFormatter();
  if (!p) return <>—</>;
  return <>{format.dateTime(new Date(Date.UTC(2000, p.month - 1, p.day, 12)), { day: "numeric", month: "short", timeZone: "UTC" })}</>;
}

function WishSettings({ initial, canEdit, onSaved }: { initial: SettingsRow | null; canEdit: boolean; onSaved: () => void }) {
  const t = useTranslations("Wishes");
  const format = useFormatter();
  const [templates, setTemplates] = useState<Tpl[] | null>(null);
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [hour, setHour] = useState(initial?.send_hour ?? 9);
  const [picks, setPicks] = useState<Record<WishKind, { key: string; vars: string[] }>>({
    birthday: {
      key: initial?.birthday_template_name ? `${initial.birthday_template_name}|${initial.birthday_template_language}` : "",
      vars: initial?.birthday_variables ?? [],
    },
    anniversary: {
      key: initial?.anniversary_template_name ? `${initial.anniversary_template_name}|${initial.anniversary_template_language}` : "",
      vars: initial?.anniversary_variables ?? [],
    },
  });
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    createClient()
      .from("message_templates")
      .select("name, language, category, body_text")
      .eq("status", "APPROVED")
      .order("name")
      .then(({ data }) => setTemplates((data ?? []) as Tpl[]));
  }, []);

  const byKey = useMemo(() => new Map((templates ?? []).map((x) => [`${x.name}|${x.language ?? "en_US"}`, x])), [templates]);

  const pick = (kind: WishKind, key: string) => {
    const n = countPlaceholders(byKey.get(key)?.body_text);
    setPicks((p) => ({ ...p, [kind]: { key, vars: Array.from({ length: n }, (_, i) => p[kind].vars[i] ?? (i === 0 ? "{{first_name}}" : "")) } }));
  };
  const setVar = (kind: WishKind, i: number, value: string) =>
    setPicks((p) => ({ ...p, [kind]: { ...p[kind], vars: p[kind].vars.map((x, j) => (j === i ? value : x)) } }));

  const save = async () => {
    setSaving(true);
    const part = (kind: WishKind) => {
      const [name, language] = picks[kind].key ? picks[kind].key.split("|") : [null, "en_US"];
      return { [`${kind}_template_name`]: name, [`${kind}_template_language`]: language, [`${kind}_variables`]: picks[kind].vars };
    };
    const res = await sendJson("/api/wishes/settings", "PUT", { enabled, send_hour: hour, ...part("birthday"), ...part("anniversary") });
    setSaving(false);
    if (!res.ok) return toast.error(res.error ?? t("genericError"));
    toast.success(t("saved"));
    onSaved();
  };

  return (
    <section className="space-y-4 rounded-xl border border-border bg-card p-4">
      <div>
        <p className="font-medium text-foreground">{t("settingsTitle")}</p>
        <p className="mt-1 text-sm text-muted-foreground">{t("settingsHint")}</p>
      </div>
      {templates === null ? (
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      ) : (
        <>
          <label className="flex items-center gap-3 text-sm">
            <Switch checked={enabled} onCheckedChange={setEnabled} disabled={!canEdit} />
            {t("enabled")}
          </label>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span>{t("sendAt")}</span>
            <select
              value={hour}
              disabled={!canEdit}
              onChange={(e) => setHour(Number(e.target.value))}
              className="h-9 rounded-lg border border-border bg-background px-2 text-sm"
            >
              {HOURS.map((h) => (
                <option key={h} value={h}>
                  {format.dateTime(new Date(Date.UTC(2000, 0, 1, h - 5, 30)), { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" })}
                </option>
              ))}
            </select>
          </div>
          {WISH_KINDS.map((kind) => {
            const tpl = picks[kind].key ? byKey.get(picks[kind].key) : undefined;
            return (
              <div key={kind} className="space-y-2 rounded-lg border border-border p-3">
                <Label className="flex items-center gap-2">
                  <KindIcon kind={kind} />
                  {kind === "birthday" ? t("birthdayTemplate") : t("anniversaryTemplate")}
                </Label>
                <select
                  value={picks[kind].key}
                  disabled={!canEdit}
                  onChange={(e) => pick(kind, e.target.value)}
                  className="h-9 w-full rounded-lg border border-border bg-background px-2 text-sm"
                >
                  <option value="">{t("noTemplate")}</option>
                  {templates.map((o) => (
                    <option key={`${o.name}|${o.language}`} value={`${o.name}|${o.language ?? "en_US"}`}>
                      {o.name} ({o.language ?? "en_US"} · {o.category})
                    </option>
                  ))}
                </select>
                {tpl && <p className="whitespace-pre-wrap rounded-md bg-muted p-2 text-xs text-muted-foreground">{tpl.body_text}</p>}
                {picks[kind].vars.map((v, i) => (
                  <div key={i} className="space-y-1">
                    <Label className="text-xs">{t("variableLabel", { n: i + 1 })}</Label>
                    <Input value={v} disabled={!canEdit} maxLength={200} onChange={(e) => setVar(kind, i, e.target.value)} />
                    {canEdit && (
                      <div className="flex flex-wrap gap-1">
                        {TOKENS.map((tok) => (
                          <button
                            key={tok}
                            type="button"
                            onClick={() => setVar(kind, i, tok)}
                            className="rounded-full bg-muted px-2 py-0.5 font-mono text-[11px] text-muted-foreground hover:text-foreground"
                          >
                            {tok}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            );
          })}
          {templates.length === 0 && <p className="text-xs text-muted-foreground">{t("noApprovedTemplates")}</p>}
          <p className="text-xs text-muted-foreground">{t("costHint")}</p>
          <p className="text-xs text-muted-foreground">{t("datesHint")}</p>
          {canEdit && (
            <Button onClick={save} disabled={saving}>
              {saving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
              {t("save")}
            </Button>
          )}
        </>
      )}
    </section>
  );
}
