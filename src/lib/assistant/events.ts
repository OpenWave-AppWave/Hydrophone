import { z } from "zod";

/**
 * 014 (FR-003, FR-013, FR-014): the turn events between the server and the panel, one schema for the server, the
 * browser and 015's realtime engine. Cards are built on the server from tool data and rendered by fixed components;
 * every link is an internal path built from ids and fixed route maps (SR-005). Strings ≤ 300, lists ≤ 10.
 */
export const END_REASONS = ["goodbye", "tap", "silence", "limit", "hidden", "error", "idle", "offline"] as const;
export type EndReason = (typeof END_REASONS)[number];

/** One `/` then a path: no `//`, no scheme, no backslash, no whitespace (SR-005). */
export const isInternalPath = (href: string) => href.length <= 2_000 && /^\/(?![/\\])[^\s:\\]*$/.test(href);

const text = z.string().max(300);
const key = z.string().regex(/^[a-zA-Z_]{1,40}$/);
const link = z.strictObject({ href: z.string().refine(isInternalPath), label: text });
export type Link = z.infer<typeof link>;
const list = <T extends z.ZodType>(item: T) => z.array(item).max(10);
const total = z.strictObject({ currency: z.string().max(3), amountMinor: z.number() });
const row = z.strictObject({ field: key, value: text });
const changeRow = z.strictObject({ record: text, field: key, before: text.nullable(), after: text.nullable() });

export const pendingView = z.strictObject({
  id: z.uuid(),
  kind: key,
  rows: z.array(changeRow).max(30),
  readback: z.string().max(2_000),
  requiresTap: z.boolean(),
  expiresAt: z.number(),
});
export type PendingView = z.infer<typeof pendingView>;

export const assistantCard = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("records"), items: list(link.extend({ type: key, detail: text.optional() })) }),
  z.strictObject({
    kind: z.literal("deals"),
    count: z.number().int(),
    totals: list(total),
    items: list(link.extend({ stage: text, amountMinor: z.number().nullable(), currency: z.string().max(3), expectedClose: z.string().max(10).nullable() })),
    more: link.optional(),
  }),
  z.strictObject({ kind: z.literal("tasks"), count: z.number().int(), items: list(link.extend({ due: z.string().max(10).nullable(), time: z.string().max(8).nullable(), about: text.nullable() })), more: link.optional() }),
  z.strictObject({ kind: z.literal("details"), record: link, rows: z.array(row).max(20) }),
  z.strictObject({ kind: z.literal("timeline"), record: link, items: list(z.strictObject({ at: z.string().max(40), author: text, kind: key, text })) }),
  z.strictObject({ kind: z.literal("insight"), record: link, status: key, at: z.string().max(40).nullable(), summary: list(text), nextSteps: list(text), risks: list(text) }),
  z.strictObject({ kind: z.literal("brief"), record: link.optional(), rows: z.array(row).max(20), sections: z.array(z.strictObject({ key, count: z.number().int(), items: list(link.extend({ detail: text.optional() })) })).max(8) }),
  z.strictObject({ kind: z.literal("navigation"), link }),
  z.strictObject({ kind: z.literal("choice"), reason: key, items: z.array(link).max(20) }),
  z.strictObject({ kind: z.literal("applied"), pendingId: z.uuid(), rows: z.array(changeRow).max(30), undo: z.string().max(4_000), undoUntil: z.number() }),
  z.strictObject({ kind: z.literal("cancelled"), pendingId: z.uuid(), reason: key }),
  z.strictObject({ kind: z.literal("notice"), code: key }),
]);
export type AssistantCard = z.infer<typeof assistantCard>;

export const assistantEvent = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("tool"), name: key, kind: z.enum(["read", "navigate", "propose"]) }),
  z.strictObject({ type: z.literal("card"), card: assistantCard }),
  z.strictObject({ type: z.literal("navigate"), href: z.string().refine(isInternalPath), label: text }),
  z.strictObject({ type: z.literal("pending"), pending: pendingView }),
  z.strictObject({ type: z.literal("say"), seq: z.number().int().min(0).max(200), text: z.string().max(1_000), readback: z.boolean(), speak: z.boolean() }),
  z.strictObject({ type: z.literal("done"), turnsLeft: z.number().int(), ended: z.enum(END_REASONS).optional() }),
  z.strictObject({ type: z.literal("error"), code: key }),
]);
export type AssistantEvent = z.infer<typeof assistantEvent>;

const DAY = /^(\d{4}-\d{2}-\d{2})(?: (\d{2}:\d{2}))?$/;
const AMOUNT = /^(\d+\.\d{2}) ([A-Z]{3})$/;

/** A change row's value for people: dates ("2026-12-24 10:00") and amounts ("24000.00 PLN") in the locale's words. */
export function formatValue(value: string, locale: string) {
  const day = DAY.exec(value);
  if (day) {
    const date = new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${day[1]}T12:00:00Z`));
    return day[2] ? `${date}, ${day[2]}` : date;
  }
  const amount = AMOUNT.exec(value);
  if (amount) return new Intl.NumberFormat(locale, { style: "currency", currency: amount[2] }).format(Number(amount[1]));
  return value;
}
