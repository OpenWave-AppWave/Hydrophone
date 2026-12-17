import { MAX_AMOUNT_MINOR } from "@/lib/crm-constants";

/**
 * "24 000,50" or "24000.50" → 2400050 minor units; empty → null; anything else (negative, over the limit, more than
 * two decimals, thousands separators other than spaces) → "invalid". Integers only, so sums never drift.
 */
export function parseAmount(input: string): number | null | "invalid" {
  const value = input.replace(/[\s\u00a0\u202f]/g, "");
  if (!value) return null;
  const match = /^(\d{1,10})(?:[.,](\d{1,2}))?$/.exec(value);
  if (!match) return "invalid";
  const minor = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return minor > MAX_AMOUNT_MINOR ? "invalid" : minor;
}

/** For edit forms, with the locale's decimal separator: 2400050 → "24000,50" (pl), 2400000 → "24000". */
export const amountInput = (minor: number | null, decimal = ".") =>
  minor === null ? "" : minor % 100 ? (minor / 100).toFixed(2).replace(".", decimal) : String(minor / 100);
