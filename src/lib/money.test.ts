import { describe, expect, it } from "vitest";
import { amountInput, parseAmount } from "@/lib/money";

describe("parseAmount", () => {
  it("reads Polish and English decimals and spaced thousands as minor units", () => {
    expect(parseAmount("24 000,50")).toBe(2_400_050);
    expect(parseAmount("24000.50")).toBe(2_400_050);
    expect(parseAmount("24\u00a0000,5")).toBe(2_400_050);
    expect(parseAmount(" 7 ")).toBe(700);
    expect(parseAmount("0")).toBe(0);
    expect(parseAmount("0,01")).toBe(1);
  });

  it("treats empty as no amount", () => {
    expect(parseAmount("")).toBeNull();
    expect(parseAmount("   ")).toBeNull();
  });

  it("caps at one billion", () => {
    expect(parseAmount("1000000000")).toBe(100_000_000_000);
    expect(parseAmount("1000000000,01")).toBe("invalid");
    expect(parseAmount("99999999999")).toBe("invalid");
  });

  it("refuses negatives, a third decimal and garbage", () => {
    for (const bad of ["-5", "1,234", "1.5.0", "24,000.50", "1e5", "abc", ",5", "5,", "0x10", "١٢"]) expect(parseAmount(bad), bad).toBe("invalid");
  });

  it("round-trips through the edit form value", () => {
    for (const minor of [0, 1, 50, 2_400_050, 2_400_000, 100_000_000_000]) for (const sep of [".", ","]) expect(parseAmount(amountInput(minor, sep))).toBe(minor);
    expect(amountInput(2_400_050, ",")).toBe("24000,50");
    expect(amountInput(null)).toBe("");
  });
});
