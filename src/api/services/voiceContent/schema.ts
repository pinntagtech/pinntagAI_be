// ─────────────────────────────────────────────────────────────────────────────
//  schema.ts — per-request output schemas for the voice-content draft
//
//  Two views of the same shape, built from the same request:
//    • a JSON schema for OpenAI Structured Outputs (strict: true), so the
//      model cannot emit an outlet id, discount type, day part or weekly
//      schedule we would have to throw away;
//    • a zod schema that re-parses the model output before we trust it.
//
//  Strict mode requires every property to be listed in `required`, so unknown
//  values are nulls, never omitted keys. Content types plug in through
//  CONTENT_TYPE_FIELDS; adding one means a new entry here and in prompt.ts.
// ─────────────────────────────────────────────────────────────────────────────

import { z } from "zod";
import { DAY_REFS } from "./calendar.js";
import { ContentType, DAY_PARTS, VoiceContentRequest, WEEKDAYS } from "./request.js";

export type JsonSchema = Record<string, unknown>;

export const DRAFT_STATUSES = ["ok", "no_content", "not_relevant"] as const;
export const LANGUAGES = ["en", "es"] as const;

// ── Helpers ──────────────────────────────────────────────────────────────────

const obj = (properties: Record<string, JsonSchema>): JsonSchema => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});

const nullable = (schema: JsonSchema): JsonSchema => ({ anyOf: [schema, { type: "null" }] });

const str = (description?: string): JsonSchema =>
  description ? { type: "string", description } : { type: "string" };

const strOrNull = (description?: string): JsonSchema =>
  description ? { type: ["string", "null"], description } : { type: ["string", "null"] };

/** Enum of `values` plus null; collapses to null-only when nothing is allowed. */
const enumOrNull = (values: readonly string[]): JsonSchema =>
  values.length ? { type: ["string", "null"], enum: [...values, null] } : { type: "null" };

const zEnumOrNull = (values: readonly string[]) =>
  values.length ? z.enum(values as [string, ...string[]]).nullable() : z.null();

const TIME_DESC = "24-hour HH:mm, wall-clock time at the outlet";

// ── Fields shared by every content type ──────────────────────────────────────

// The model names the day it heard; draft.ts turns it into a date (calendar.ts).
// A date only comes back when the merchant said one ("December 24").
const DAY_DESC = 'The day as said: "today", "tomorrow" or a weekday code; null when a calendar date was said';
const NEXT_WEEK_DESC = 'true only when the day is said to be next week ("next week", "la próxima semana")';
const SAID_DATE_DESC = "YYYY-MM-DD, only for a calendar date said in the text, else null";

function scheduleJson(): JsonSchema {
  const fixedEntry = obj({
    day: { ...enumOrNull(DAY_REFS), description: DAY_DESC },
    nextWeek: { type: "boolean", description: NEXT_WEEK_DESC },
    date: strOrNull(SAID_DATE_DESC),
    start: str(TIME_DESC),
    end: str(TIME_DESC),
  });
  const weekDay = obj({
    day: { type: "string", enum: [...WEEKDAYS] },
    start: str(TIME_DESC),
    end: str(TIME_DESC),
  });
  const recurring = obj({
    startDay: { ...enumOrNull(DAY_REFS), description: "Only when a start day is said; null starts at the first matching day" },
    startNextWeek: { type: "boolean", description: NEXT_WEEK_DESC },
    startDate: strOrNull(SAID_DATE_DESC),
    endDate: strOrNull(SAID_DATE_DESC),
    weekDays: { type: "array", items: weekDay },
  });
  // Weekly wording is always "recurring"; without the plan, draft.ts turns it
  // into the matching dates in the window.
  return obj({
    type: enumOrNull(["fixed", "recurring"]),
    fixed: nullable({ type: "array", items: fixedEntry }),
    recurring: nullable(recurring),
  });
}

function scheduleZod() {
  const fixedEntry = z
    .object({
      day: z.enum(DAY_REFS).nullable(),
      nextWeek: z.boolean(),
      date: z.string().nullable(),
      start: z.string(),
      end: z.string(),
    })
    .strict();
  const weekDay = z.object({ day: z.enum(WEEKDAYS), start: z.string(), end: z.string() }).strict();
  const recurring = z
    .object({
      startDay: z.enum(DAY_REFS).nullable(),
      startNextWeek: z.boolean(),
      startDate: z.string().nullable(),
      endDate: z.string().nullable(),
      weekDays: z.array(weekDay),
    })
    .strict();
  return z
    .object({
      type: zEnumOrNull(["fixed", "recurring"]),
      fixed: z.array(fixedEntry).nullable(),
      recurring: recurring.nullable(),
    })
    .strict();
}

function commonJson(req: VoiceContentRequest): Record<string, JsonSchema> {
  return {
    title: str("At most 80 characters"),
    description: str("2 to 4 sentences, 50 to 1000 characters"),
    tags: { type: "array", items: str() },
    terms: strOrNull(),
    dayPart: enumOrNull(req.business.isFoodAndDrink ? DAY_PARTS : []),
    outletIds: { type: "array", items: { type: "string", enum: req.outlets.map((o) => o.id) } },
    schedule: scheduleJson(),
  };
}

function commonZod(req: VoiceContentRequest) {
  const ids = req.outlets.map((o) => o.id) as [string, ...string[]];
  return {
    title: z.string(),
    description: z.string(),
    tags: z.array(z.string()),
    terms: z.string().nullable(),
    dayPart: zEnumOrNull(req.business.isFoodAndDrink ? DAY_PARTS : []),
    outletIds: z.array(z.enum(ids)),
    schedule: scheduleZod(),
  };
}

// ── Per content type ─────────────────────────────────────────────────────────

interface ContentTypeFields {
  json(req: VoiceContentRequest): Record<string, JsonSchema>;
  zod(req: VoiceContentRequest): z.ZodRawShape;
}

export const CONTENT_TYPE_FIELDS: Record<ContentType, ContentTypeFields> = {
  offer: {
    json: (req) => ({
      discountType: enumOrNull(req.allowedDiscountTypes),
      discountValue: strOrNull('Number only: "20" for 20% off, "10" for $10 off'),
      participationCost: strOrNull('Minimum spend to get the deal as a number, e.g. "20"'),
    }),
    zod: (req) => ({
      discountType: zEnumOrNull(req.allowedDiscountTypes),
      discountValue: z.string().nullable(),
      participationCost: z.string().nullable(),
    }),
  },
  business_event: {
    json: () => ({
      isFree: { type: ["boolean", "null"] },
      participationCost: strOrNull('Ticket price or minimum cost as a number, e.g. "25"'),
      bookingUrl: strOrNull("Full http(s) URL that appears in the text"),
    }),
    zod: () => ({
      isFree: z.boolean().nullable(),
      participationCost: z.string().nullable(),
      bookingUrl: z.string().nullable(),
    }),
  },
};

// ── Root schemas ─────────────────────────────────────────────────────────────

/** JSON schema for `response_format.json_schema.schema`. */
export function buildJsonSchema(req: VoiceContentRequest): JsonSchema {
  const draft = obj({ ...commonJson(req), ...CONTENT_TYPE_FIELDS[req.contentType].json(req) });
  return obj({
    status: { type: "string", enum: [...DRAFT_STATUSES] },
    language: { type: "string", enum: [...LANGUAGES] },
    draft: nullable(draft),
  });
}

export function buildZodSchema(req: VoiceContentRequest) {
  const draft = z.object({ ...commonZod(req), ...CONTENT_TYPE_FIELDS[req.contentType].zod(req) }).strict();
  return z
    .object({
      status: z.enum(DRAFT_STATUSES),
      language: z.enum(LANGUAGES),
      draft: draft.nullable(),
    })
    .strict()
    .refine((out) => out.status !== "ok" || out.draft !== null, {
      message: "status ok requires a draft",
      path: ["draft"],
    });
}

export type ModelOutput = {
  status: (typeof DRAFT_STATUSES)[number];
  language: (typeof LANGUAGES)[number];
  draft: Record<string, unknown> | null;
};
