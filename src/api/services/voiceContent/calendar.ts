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

// ── Calendar dates said in the text ──────────────────────────────────────────
// Read here, never by the model: "starting 28 December" came back as the
// first Friday instead. Numeric forms ("28/12") are skipped: day and month
// order differ between US English and Spanish.

const MONTHS: Record<string, number> = {
  january: 1, jan: 1, enero: 1,
  february: 2, feb: 2, febrero: 2,
  march: 3, mar: 3, marzo: 3,
  april: 4, apr: 4, abril: 4,
  may: 5, mayo: 5,
  june: 6, jun: 6, junio: 6,
  july: 7, jul: 7, julio: 7,
  august: 8, aug: 8, agosto: 8,
  september: 9, sept: 9, sep: 9, septiembre: 9, setiembre: 9,
  october: 10, oct: 10, octubre: 10,
  november: 11, nov: 11, noviembre: 11,
  december: 12, dec: 12, diciembre: 12,
};
const MONTH = `(${Object.keys(MONTHS).sort((a, b) => b.length - a.length).join("|")})\\.?`;
// Not part of an amount ("$28", "28.5", "1,028") or a longer number.
const DAY = "(?<![\\d$€.,])(\\d{1,2})(?:st|nd|rd|th)?";
const YEAR = "(?:,?\\s+(?:de\\s+|del\\s+)?(\\d{4}))?";

const DATE_FORMS: Array<{ re: RegExp; read: (m: RegExpExecArray) => [number | null, number, number | null] }> = [
  // "28 December", "28th of December", "28 de diciembre de 2027"
  { re: new RegExp(`\\b${DAY}\\s+(?:of\\s+|de\\s+)?${MONTH}(?![\\p{L}])${YEAR}`, "giu"), read: (m) => [MONTHS[m[2].toLowerCase()], +m[1], m[3] ? +m[3] : null] },
  // "December 28", "Dec. 28th, 2027"
  { re: new RegExp(`\\b${MONTH}\\s+${DAY}(?!\\d)${YEAR}`, "giu"), read: (m) => [MONTHS[m[1].toLowerCase()], +m[2], m[3] ? +m[3] : null] },
  // "the 28th", "el día 28": the next such day of a month
  { re: /\bthe\s+(\d{1,2})(?:st|nd|rd|th)\b|\bel\s+d[ií]a\s+(\d{1,2})\b/giu, read: (m) => [null, +(m[1] ?? m[2]), null] },
];

const START_BEFORE = /(?:starting|starts?|beginning|begins?|effective|as\s+of|from|a\s+partir\s+del?|desde|empezando|comenzando|inicia)\s+(?:on\s+)?(?:the\s+)?(?:el\s+)?$/iu;
const END_BEFORE = /(?:until|till|til|through|thru|to|ending|ends?|by|hasta|al|termina)\s+(?:on\s+)?(?:the\s+)?(?:el\s+)?$/iu;
const START_AFTER = /^\s*(?:onwards?|on\s+ward|en\s+adelante)\b/iu;

export type SaidDate = { date: string; role: "start" | "end" | null };

const iso = (y: number, m: number, d: number) =>
  `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

/** The first real date on or after `floor` for this day (and month, if said). */
function nextDate(floor: string, month: number | null, day: number): string | null {
  const [fy, fm] = floor.split("-").map(Number);
  for (let k = 0; k <= 12; k++) {
    const y = fy + Math.floor((fm - 1 + k) / 12);
    const m = ((fm - 1 + k) % 12) + 1;
    if (month !== null && m !== month) continue;
    const date = iso(y, m, day);
    if (isIsoDate(date) && date >= floor) return date;
  }
  return null;
}

/**
 * The calendar dates said in `text`, in order. Without a year, each is the
 * first such date on or after the one said before it (or `today`), so
 * "from 28 December to 2 January" runs into the new year.
 */
export function extractSaidDates(text: string, today: string): SaidDate[] {
  const found: Array<{ index: number; end: number; month: number | null; day: number; year: number | null }> = [];
  for (const form of DATE_FORMS) {
    for (const m of text.matchAll(form.re)) {
      const [month, day, year] = form.read(m);
      const index = m.index ?? 0;
      const end = index + m[0].length;
      if (!found.some((f) => index < f.end && f.index < end)) found.push({ index, end, month, day, year });
    }
  }

  const out: SaidDate[] = [];
  let floor = today;
  for (const f of found.sort((a, b) => a.index - b.index)) {
    const date =
      f.year !== null && f.month !== null
        ? isIsoDate(iso(f.year, f.month, f.day)) ? iso(f.year, f.month, f.day) : null
        : nextDate(floor, f.month, f.day);
    if (!date) continue;
    floor = date;
    const before = text.slice(Math.max(0, f.index - 40), f.index);
    const role = START_BEFORE.test(before) || START_AFTER.test(text.slice(f.end))
      ? "start"
      : END_BEFORE.test(before) ? "end" : null;
    out.push({ date, role });
  }
  return out;
}
