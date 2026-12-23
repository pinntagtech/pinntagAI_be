// ─────────────────────────────────────────────────────────────────────────────
//  draft.ts — model output → response draft
//
//  Cheap, lossless tidying only (tag casing, empty strings, a schedule whose
//  `type` disagrees with its lists), plus turning the days the model heard
//  into dates. Business rules — title length, date
//  window, % cap — stay in the backend, whose warnings measure our quality.
//
//  One exception: a spoken event minimum ("the minimum value is 20 dollars")
//  is also read from the text here, so the amount reaches participationCost
//  even when the model writes it into the copy instead.
// ─────────────────────────────────────────────────────────────────────────────

import { addDays, DAY_REFS, DayRef, extractSaidDates, firstOnOrAfter, resolveDay, weekdayOf } from "./calendar.js";
import { ContentType, Outlet, VoiceContentRequest, Weekday } from "./request.js";
import { ModelOutput } from "./schema.js";

// Every field of every content type, so fields that don't apply go out as null.
const EMPTY_DRAFT = {
  title: null,
  description: null,
  discountType: null,
  discountValue: null,
  isFree: null,
  participationCost: null,
  bookingUrl: null,
  dayPart: null,
  tags: [] as string[],
  terms: null,
  outletIds: [] as string[],
  schedule: { type: null, fixed: null, recurring: null },
};

type Draft = Record<string, any>;

const VALUE_DISCOUNT_TYPES = new Set(["% Off", "$ Off"]);

function blankToNull(v: unknown): unknown {
  return typeof v === "string" && v.trim() === "" ? null : typeof v === "string" ? v.trim() : v;
}

/** "$10", "20%", "10.00" → "10", "20", "10"; anything else unchanged. */
function numberString(v: unknown): string | null {
  const s = blankToNull(v);
  if (typeof s !== "string") return null;
  const m = s.replace(/[$%\s]/g, "").match(/^\d+(\.\d+)?$/);
  return m ? String(Number(m[0])) : s;
}

// ── Minimum cost ─────────────────────────────────────────────────────────────

const MIN_WORD = "(?:minimum|m[ií]nim[oa])";
const COST_NOUN = "(?:value|cost|spend|purchase|order|amount|price|charge|valor|costo|coste|consumo|gasto|compra|precio|monto|cantidad)";
const CURRENCY = "(?:dollars?|bucks?|usd|d[oó]lar(?:es)?|pesos?)";
const NUM = "(\\d[\\d,]*(?:\\.\\d{1,2})?)";
const GAP = "[^\\d$.!?]{0,50}?"; // Stops at any other number, so "minimum age 21, $5 entry" doesn't match.

// A bare number counts only next to a cost word; "minimum age is 21" and
// "minimum of 4 guests" must not become prices.
const MINIMUM_PATTERNS = [
  `${MIN_WORD}${GAP}\\$\\s*${NUM}`,
  `${MIN_WORD}${GAP}${NUM}\\s*${CURRENCY}`,
  `${COST_NOUN}\\s+${MIN_WORD}${GAP}${NUM}`,
  `${MIN_WORD}\\s+(?:\\p{L}+\\s+)?${COST_NOUN}${GAP}${NUM}`,
  `\\$\\s*${NUM}[\\s-]*${MIN_WORD}`,
  `${NUM}[\\s-]*${CURRENCY}\\s+${MIN_WORD}`,
].map((p) => new RegExp(p, "iu"));

/** The minimum amount stated in the merchant text, as a number string. */
export function extractMinimumCost(text: string): string | null {
  for (const pattern of MINIMUM_PATTERNS) {
    const amount = text.match(pattern)?.[1]?.replaceAll(",", "");
    if (amount && Number(amount) > 0) return numberString(amount);
  }
  return null;
}

/** Removes sentences that state `amount` as money; blank results become null. */
function dropAmountSentences(copy: unknown, amount: string): unknown {
  if (typeof copy !== "string") return copy;
  const value = amount.includes(".") ? `${amount.replace(".", "\\.")}0?` : `${amount}(?:\\.00)?`;
  const stated = new RegExp(`\\$\\s*${value}(?!\\d)|(?<![\\d.])${value}\\s*${CURRENCY}`, "i");
  const kept = copy.split(/(?<=[.!?])\s+/).filter((sentence) => !stated.test(sentence));
  return blankToNull(kept.join(" "));
}

// ── Clock times in the copy ──────────────────────────────────────────────────
// The app shows the schedule next to the copy, so a time there only repeats it,
// and the model tends to copy its 24-hour schedule values ("from 17:00 to 21:00").

const CLOCK = "(?<![\\d$.,:])\\d{1,2}(?::[0-5]\\d)?";
const MERIDIEM = "(?:\\s*(?:[ap]\\.?\\s?m\\b\\.?|o'?clock\\b|de\\s+la\\s+(?:ma[ñn]ana|tarde|noche)\\b))";
const TIME = `(?:las\\s+)?${CLOCK}${MERIDIEM}?`;
const TIME_PHRASES = [
  // "from 17:00 to 21:00", "5-9 pm", "de 5 a 8 de la tarde", "desde las 5 hasta las 9 pm"
  `(?:\\b(?:from|between|desde|de|entre)\\s+)?${TIME}\\s*(?:to|and|until|till|through|-|–|—|a|hasta|y)\\s*${TIME}`,
  // "at 6 PM", "until 21:00", "a las 6 de la tarde"
  `(?:\\b(?:at|until|till|by|from|after|before|starting|a|hasta|desde|despu[eé]s\\s+de)\\s+)?${TIME}`,
].map((p) => new RegExp(p, "giu"));
// Only drop a match that is surely a time; "20 to 30% off" has neither a colon nor am/pm.
const SURELY_TIME = /\d:[0-5]\d|\d\s*[ap]\.?\s?m\b|o'?clock|de\s+la\s+(?:ma[ñn]ana|tarde|noche)/iu;

/** Removes clock times and their prepositions; blank results become null. */
export function dropClockTimes(copy: unknown): unknown {
  if (typeof copy !== "string") return copy;
  let out = copy;
  for (const pattern of TIME_PHRASES) {
    out = out.replace(pattern, (m: string, offset: number, all: string) => {
      if (!SURELY_TIME.test(m)) return m;
      // "8 p.m." may also end the sentence; keep that full stop.
      const ends = /^\s*(?:$|[\p{Lu}¿¡])/u.test(all.slice(offset + m.length));
      return m.endsWith(".") && ends ? "." : "";
    });
  }
  if (out === copy) return copy;
  out = out
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s+([,.!?;:])/g, "$1")
    .replace(/,([.!?])/g, "$1")
    .replace(/^[\s,;:]+/, "");
  return blankToNull(out);
}

function normalizeTags(tags: unknown, maxTags: number): string[] {
  if (!Array.isArray(tags)) return [];
  const seen = new Set<string>();
  for (const t of tags) {
    const tag = String(t).replace(/^#+/, "").trim().toLowerCase();
    if (tag) seen.add(tag);
  }
  return [...seen].slice(0, maxTags);
}

// ── Outlets named in the text ────────────────────────────────────────────────
// "at HQ" came back with a Flagship outlet as well. When the text names an
// outlet, the outlets with that name are the choice; the model's other picks
// stay only when the text also mentions their address. Misheard names
// ("mid town") and address-only mentions are left to the model.

const NAME_BEFORE = "(?:at|in|from|for|our|en|del?|la|el|nuestr[oa])\\s+(?:the\\s+|our\\s+)?";
const NAME_AFTER = "\\s+(?:location|branch|store|outlet|restaurant|shop|only|sucursal|local|tienda|solamente|nada\\s+m[aá]s)";
// Address words too common to tell outlets apart.
const COMMON_ADDRESS_WORDS = new Set([
  "street", "road", "drive", "avenue", "lane", "boulevard", "court", "place", "plaza", "highway", "suite", "floor",
  "north", "south", "east", "west", "northeast", "northwest", "southeast", "southwest", "downtown", "center", "centre",
]);

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const words = (s: string) => s.toLowerCase().match(/[\p{L}\d]+/gu) ?? [];

/** Outlets whose name the text uses as a place ("at HQ", "en Midtown", "our downtown location"). */
export function outletsNamedIn(text: string, outlets: Outlet[]): Outlet[] {
  return outlets.filter((o) => {
    if (o.name.length < 2) return false;
    const name = escapeRegExp(o.name).replace(/\s+/g, "\\s+");
    return new RegExp(
      `(?<![\\p{L}\\d])${NAME_BEFORE}${name}(?![\\p{L}\\d])|(?<![\\p{L}\\d])${name}${NAME_AFTER}(?![\\p{L}\\d])`,
      "iu",
    ).test(text);
  });
}

/** How many distinctive address words of the outlet the text uses. */
function addressScore(o: Outlet, said: Set<string>): number {
  const own = new Set(words(`${o.address} ${o.city}`).filter((w) => w.length >= 4 && !/^\d+$/.test(w) && !COMMON_ADDRESS_WORDS.has(w)));
  return [...own].filter((w) => said.has(w)).length;
}

function chooseOutlets(modelIds: string[], req: VoiceContentRequest): string[] {
  const named = outletsNamedIn(req.text, req.outlets);
  if (!named.length) return modelIds;
  const said = new Set(words(req.text));
  // Several outlets share the name: narrow by address words when the text has any.
  const best = Math.max(...named.map((o) => addressScore(o, said)));
  const chosen = new Set(named.filter((o) => addressScore(o, said) === best).map((o) => o.id));
  for (const id of modelIds) {
    const o = req.outlets.find((x) => x.id === id);
    if (o && !named.includes(o) && addressScore(o, said) > 0) chosen.add(id);
  }
  // Keep the model's order first: the first outlet sets the schedule's time zone.
  return [...modelIds.filter((id) => chosen.has(id)), ...[...chosen].filter((id) => !modelIds.includes(id))];
}

// ── Schedule ─────────────────────────────────────────────────────────────────

const NO_SCHEDULE = { type: null, fixed: null, recurring: null };

/**
 * Model schedule (days as heard) → response schedule (dates). `today` is the
 * local date of the outlet the schedule is read in. Single dates outside the
 * window and entries we cannot place are dropped rather than guessed; without
 * the weekly plan, a weekly schedule becomes its dates in the window.
 */
function resolveSchedule(s: any, today: string, req: VoiceContentRequest) {
  const said = extractSaidDates(req.text, today);
  const last = addDays(today, req.maxDaysAhead);
  const inWindow = (date: string) => date >= today && date <= last;
  const asFixed = (fixed: Array<{ date: string; start: unknown; end: unknown }>) => {
    const kept = fixed
      .filter((e) => inWindow(e.date))
      .sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
    return kept.length ? { type: "fixed", fixed: kept, recurring: null } : NO_SCHEDULE;
  };

  const fromDay = (day: unknown, nextWeek: unknown): string | null =>
    typeof day === "string" && (DAY_REFS as readonly string[]).includes(day)
      ? resolveDay(today, day as DayRef, nextWeek === true)
      : null;

  if (s?.type === "fixed" && Array.isArray(s.fixed)) {
    // Entries on "the date said" take the text's dates in order.
    const dates = said.map((d) => d.date);
    return asFixed(
      s.fixed
        .map((e: any) => ({
          date: e?.day === "date" ? dates.shift() ?? null : fromDay(e?.day, e?.nextWeek),
          start: e?.start,
          end: e?.end,
        }))
        .filter((e: any): e is { date: string; start: unknown; end: unknown } => e.date !== null),
    );
  }

  if (s?.type === "recurring" && s.recurring && s.recurring.weekDays?.length) {
    const r = s.recurring;
    const days = [...new Set(r.weekDays.map((w: any) => w.day))] as Weekday[];
    // A start said as a date is kept as said: the backend pulls a start past
    // the window back to its last day, so snapping "Mon 28 Dec" to Fri 1 Jan
    // could move it. A lone date with no "until" is a start ("every Friday, 28 December").
    const saidStart = said.find((d) => d.role === "start") ?? (said.length === 1 && said[0].role === null ? said[0] : undefined);
    const startDate = saidStart?.date ?? fromDay(r.startDay, r.startNextWeek) ?? firstOnOrAfter(today, days);
    if (!startDate) return NO_SCHEDULE;
    const saidEnd = said.find((d) => d.role === "end")?.date;
    const endDate = saidEnd && saidEnd >= startDate ? saidEnd : null;
    if (!req.recurringAllowed) {
      const fixed = [];
      for (let date = startDate; date <= (endDate ?? last) && date <= last; date = addDays(date, 1)) {
        for (const w of r.weekDays) if (w.day === weekdayOf(date)) fixed.push({ date, start: w.start, end: w.end });
      }
      return asFixed(fixed);
    }
    return { type: "recurring", fixed: null, recurring: { startDate, endDate, weekDays: r.weekDays } };
  }
  return NO_SCHEDULE;
}

/** The outlet whose local day the schedule is read in: the first one chosen. */
function scheduleToday(outletIds: string[], req: VoiceContentRequest): string {
  const chosen = req.outlets.find((o) => o.id === outletIds[0]) ?? req.outlets[0];
  return chosen.localDate;
}

export function normalizeDraft(raw: Draft, req: VoiceContentRequest): Draft {
  const d: Draft = { ...EMPTY_DRAFT, ...raw };

  d.title = dropClockTimes(blankToNull(d.title));
  d.description = dropClockTimes(blankToNull(d.description));
  d.terms = blankToNull(d.terms);
  d.tags = normalizeTags(d.tags, req.maxTags);
  d.outletIds = chooseOutlets([...new Set(d.outletIds as string[])], req);
  d.schedule = resolveSchedule(d.schedule, scheduleToday(d.outletIds, req), req);

  if (req.contentType === "offer") {
    d.discountValue = VALUE_DISCOUNT_TYPES.has(d.discountType) ? numberString(d.discountValue) : null;
    // A minimum is a condition of the deal, so it stays in terms and description too.
    d.participationCost = extractMinimumCost(req.text) ?? numberString(d.participationCost);
  }
  if (req.contentType === "business_event") {
    const minimum = extractMinimumCost(req.text);
    // The backend only reads participationCost when isFree is false.
    if (minimum) d.isFree = false;
    d.participationCost = d.isFree === true ? null : numberString(d.participationCost) ?? minimum;
    d.bookingUrl = blankToNull(d.bookingUrl);
    if (minimum && d.participationCost === minimum) {
      d.description = dropAmountSentences(d.description, minimum);
      d.terms = dropAmountSentences(d.terms, minimum);
    }
  }
  return d;
}

/** Field names the text did not supply, for logs and the backend. */
export function missingFields(d: Draft, req: VoiceContentRequest): string[] {
  const missing: string[] = [];
  const check = (field: string, isMissing: boolean) => isMissing && missing.push(field);

  check("title", !d.title);
  check("description", !d.description);
  check("tags", d.tags.length === 0);
  check("terms", d.terms === null);
  if (req.business.isFoodAndDrink) check("dayPart", d.dayPart === null);
  check("outletIds", d.outletIds.length === 0);
  check("schedule", d.schedule.type === null);

  const byType: Record<ContentType, () => void> = {
    offer: () => {
      check("discountType", d.discountType === null);
      if (VALUE_DISCOUNT_TYPES.has(d.discountType)) check("discountValue", d.discountValue === null);
    },
    business_event: () => {
      check("isFree", d.isFree === null);
      if (d.isFree !== true) check("participationCost", d.participationCost === null);
      check("bookingUrl", d.bookingUrl === null);
    },
  };
  byType[req.contentType]();
  return missing;
}

export function toDraft(out: ModelOutput, req: VoiceContentRequest) {
  const draft = normalizeDraft(out.draft ?? {}, req);
  return { draft, missing: missingFields(draft, req) };
}
