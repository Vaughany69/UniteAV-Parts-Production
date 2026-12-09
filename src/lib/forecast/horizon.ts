/**
 * The forecast horizon is the current Sydney month plus the next five.
 * Sydney, not the server's UTC clock: on the morning of the 1st the UTC date
 * is still the previous month, and a forecast for "this month" would land wrong.
 */

export const BUSINESS_TIME_ZONE = "Australia/Sydney";

/** Current month and the five after it. */
export const HORIZON_MONTHS = 6;

export interface YearMonth {
  year: number;
  /** 1–12. */
  month: number;
}

export function currentMonth(now: Date, timeZone = BUSINESS_TIME_ZONE): YearMonth {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "numeric",
  }).formatToParts(now);
  const year = Number(parts.find((p) => p.type === "year")?.value);
  const month = Number(parts.find((p) => p.type === "month")?.value);
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    throw new Error("Could not resolve the Sydney calendar month.");
  }
  return { year, month };
}

export function addMonths(ym: YearMonth, offset: number): YearMonth {
  const index = ym.year * 12 + (ym.month - 1) + offset;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

export function monthIndex(ym: YearMonth): number {
  return ym.year * 12 + (ym.month - 1);
}

export function sameMonth(a: YearMonth, b: YearMonth): boolean {
  return a.year === b.year && a.month === b.month;
}

export function horizonMonths(now: Date): YearMonth[] {
  const start = currentMonth(now);
  return Array.from({ length: HORIZON_MONTHS }, (_, i) => addMonths(start, i));
}

export function isInHorizon(ym: YearMonth, now: Date): boolean {
  const start = monthIndex(currentMonth(now));
  const index = monthIndex(ym);
  return index >= start && index < start + HORIZON_MONTHS;
}

export function monthKey(ym: YearMonth): string {
  return `${ym.year}-${String(ym.month).padStart(2, "0")}`;
}

export function parseMonthKey(raw: string): YearMonth | null {
  const match = /^(\d{4})-(\d{2})$/.exec(raw.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (!Number.isInteger(year) || month < 1 || month > 12) return null;
  return { year, month };
}

export function monthLabel(ym: YearMonth, style: "long" | "short" = "long"): string {
  return new Intl.DateTimeFormat("en-AU", {
    month: style,
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(ym.year, ym.month - 1, 1)));
}

/** Horizon months, plus `current` when it sits outside so an old forecast can still be saved. */
export function monthChoices(now: Date, current?: YearMonth): { value: string; label: string; outside: boolean }[] {
  const horizon = horizonMonths(now);
  const choices = horizon.map((ym) => ({
    value: monthKey(ym),
    label: monthLabel(ym),
    outside: false,
  }));
  if (current && !horizon.some((ym) => sameMonth(ym, current))) {
    choices.unshift({
      value: monthKey(current),
      label: `${monthLabel(current)} (outside the horizon)`,
      outside: true,
    });
  }
  return choices;
}
