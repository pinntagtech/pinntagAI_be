// ─────────────────────────────────────────────────────────────────────────────
//  calendar.ts — day references → outlet-local dates
//
//  The model returns the day it heard ("sat", "today", next week's "fri"), not
//  a date: picking dates from a calendar was where it drifted ("this Saturday"
//  saved as Thursday). Code resolves the day from the outlet's local date, which
//  the backend computed in the outlet's time zone.
// ─────────────────────────────────────────────────────────────────────────────

import { Weekday, WEEKDAYS } from "./request.js";

export const RELATIVE_DAYS = ["today", "tomorrow"] as const;
export const DAY_REFS = [...RELATIVE_DAYS, ...WEEKDAYS] as const;
export type DayRef = (typeof DAY_REFS)[number];

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function isIsoDate(v: unknown): v is string {
  if (typeof v !== "string" || !ISO_DATE.test(v)) return false;
  const [y, m, d] = v.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

export function addDays(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export function weekdayOf(isoDate: string): Weekday {
  const [y, m, d] = isoDate.split("-").map(Number);
  return WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}

/** The first date on or after `from` that falls on one of `days`. */
export function firstOnOrAfter(from: string, days: readonly Weekday[]): string | null {
  if (!days.length) return null;
  for (let i = 0; i < 7; i++) {
    const date = addDays(from, i);
    if (days.includes(weekdayOf(date))) return date;
  }
  return null;
}

/**
 * A spoken day as a date, counted from the outlet's `today`. A weekday is the
 * coming one (today if today is that day); `nextWeek` moves it a week later.
 */
export function resolveDay(today: string, day: DayRef, nextWeek = false): string {
  const base =
    day === "today" ? today : day === "tomorrow" ? addDays(today, 1) : (firstOnOrAfter(today, [day]) as string);
  return nextWeek ? addDays(base, 7) : base;
}
