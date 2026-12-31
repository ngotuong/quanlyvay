import { z } from "zod";
import { normalizeVnd } from "../../lib/business/vnd.mjs";

const money = z.string().transform(normalizeVnd).pipe(z.string().regex(/^\d{1,19}$/))
  .refine(v => /^\d{1,19}$/.test(v) && BigInt(v) <= BigInt("9223372036854775807"));
const amount = money.refine(v => v !== "0");
const rate = z.string().trim().transform(v => v.replace(",", "."))
  .pipe(z.string().regex(/^(?:\d{1,2}(?:\.\d{1,10})?|100(?:\.0{1,10})?)$/));
const date = z.iso.date();
const base = { day: date, note: z.string().trim().max(500) };
const schedule = { actual: date.optional(), due: date.optional(), reminder: date.optional(), total: money.optional() };
const reversal = { ...base, target: z.uuid(), note: base.note.min(1) };
const input = z.discriminatedUnion("kind", [
  z.strictObject({ ...base, kind: z.literal("OPEN"), bank: z.uuid(), product: z.enum(["SHOPCASH", "MYCASH"]),
    nickname: z.string().trim().max(40).transform(s => s.replace(/\s+/gu, " ")).optional(), additional: z.literal("yes").optional(),
    amount, rate, basis: z.enum(["360", "365", "366"]), grace: z.string().regex(/^\d{1,3}$/).refine(v => +v <= 366) }),
  z.strictObject({ ...base, kind: z.enum(["DRAW", "REPAY"]), amount }),
  z.strictObject({ ...base, kind: z.literal("RATE"), rate }),
  z.strictObject({ ...base, kind: z.literal("CLOSE") }),
  z.strictObject({ ...base, kind: z.literal("CONFIG"), noticeDay: z.string().regex(/^([1-9]|[12]\d|3[01])$/) }),
  z.strictObject({ ...base, ...schedule, kind: z.literal("STATEMENT"), through: date,
    month: z.string().transform(v => v + "-01").pipe(date) }),
  z.strictObject({ ...base, ...schedule, kind: z.literal("SCHEDULE"), statement: z.uuid() }),
  z.strictObject({ ...base, kind: z.enum(["MONTH_END","REMAINDER","PAYMENT","AUTO_PAYMENT"]),
    amount, statement: z.uuid(), reference: z.string().trim().min(1).max(120) }),
  z.strictObject({ ...reversal, kind: z.literal("REVERSE") }),
  z.strictObject({ ...reversal, kind: z.literal("UNDO_LINE"), statement: z.uuid().optional() }),
]).refine(v => {
  if (v.kind === "OPEN" && v.additional) return !!v.nickname;
  if (v.kind !== "STATEMENT" && v.kind !== "SCHEDULE") return true;
  return (v.kind !== "STATEMENT" || v.through >= v.day) &&
    (!v.reminder || (!!v.due && v.reminder <= v.due)) && (!v.due || !v.actual || v.actual <= v.due);
});

export const command = z.strictObject({
  id: z.uuid(), facility: z.uuid().nullable(), version: z.string().regex(/^\d+(:\d+)?$/), input,
}).refine(v => (v.input.kind === "OPEN") === (v.facility === null));
export type Kind = z.infer<typeof input>["kind"];

export const transferCommand = z.strictObject({
  id: z.uuid(), loan: z.uuid(), facility: z.uuid(), day: date, undo: z.uuid().nullable(),
  confirmation: z.strictObject({
    version: z.string().regex(/^[0-9a-f]{64}$/), checked: z.literal(true),
  }).optional(),
});
