"use client";

// Day + month picker for birthdays / anniversaries. Value is "MM-DD" or null.
// No year: clients can save a birthday without asking someone's age.

import { useFormatter, useTranslations } from "next-intl";
import { X } from "lucide-react";
import { isValidMonthDay, parseMonthDay, toMonthDay } from "@/lib/wishes/schedule";

export function MonthDayPicker({
  value,
  onChange,
  disabled,
  label,
}: {
  value: string | null;
  onChange: (next: string | null) => void;
  disabled?: boolean;
  label: string;
}) {
  const t = useTranslations("Wishes");
  const format = useFormatter();
  const parsed = parseMonthDay(value);
  const day = parsed?.day ?? 0;
  const month = parsed?.month ?? 0;

  const update = (d: number, m: number) => {
    if (!d || !m) return onChange(null);
    // Keep a valid pair (e.g. 31 → 30 when switching to April).
    let dd = d;
    while (dd > 1 && !isValidMonthDay(m, dd)) dd--;
    onChange(toMonthDay(m, dd));
  };

  const cls = "h-8 rounded-md border border-border bg-muted px-1.5 text-sm text-foreground disabled:opacity-60";
  return (
    <div className="flex items-center gap-1.5" role="group" aria-label={label}>
      <select
        aria-label={t("day")}
        value={day || ""}
        disabled={disabled}
        onChange={(e) => update(Number(e.target.value), month || 1)}
        className={cls}
      >
        <option value="">{t("day")}</option>
        {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
          <option key={d} value={d}>
            {format.number(d)}
          </option>
        ))}
      </select>
      <select
        aria-label={t("month")}
        value={month || ""}
        disabled={disabled}
        onChange={(e) => update(day || 1, Number(e.target.value))}
        className={`${cls} min-w-0 flex-1`}
      >
        <option value="">{t("month")}</option>
        {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
          <option key={m} value={m}>
            {format.dateTime(new Date(Date.UTC(2000, m - 1, 1, 12)), { month: "long", timeZone: "UTC" })}
          </option>
        ))}
      </select>
      {value && !disabled && (
        <button
          type="button"
          onClick={() => onChange(null)}
          aria-label={t("clearDate")}
          className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}
