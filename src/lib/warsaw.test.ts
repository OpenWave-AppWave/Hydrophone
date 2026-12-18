import { describe, expect, it } from "vitest";
import { addDays, warsawHour, warsawMidnight, warsawToday } from "@/lib/warsaw";

describe("Warsaw calendar days", () => {
  it("a late UTC evening is already the next day in Warsaw", () => {
    expect(warsawToday(new Date("2026-12-17T23:30:00Z"))).toBe("2026-12-18");
    expect(warsawToday(new Date("2026-12-17T22:59:59Z"))).toBe("2026-12-17");
    expect(warsawToday(new Date("2026-07-01T21:59:59Z"))).toBe("2026-07-01");
    expect(warsawToday(new Date("2026-07-01T22:00:00Z"))).toBe("2026-07-02");
  });

  it("the hour follows summer and winter time", () => {
    // Spring forward: 2026-03-29 02:00 CET becomes 03:00 CEST at 01:00 UTC.
    expect(warsawHour(new Date("2026-03-29T00:59:00Z"))).toBe(1);
    expect(warsawHour(new Date("2026-03-29T01:00:00Z"))).toBe(3);
    expect(warsawHour(new Date("2026-03-29T05:00:00Z"))).toBe(7);
    // Fall back: 2026-10-25 03:00 CEST becomes 02:00 CET at 01:00 UTC.
    expect(warsawHour(new Date("2026-10-25T05:59:00Z"))).toBe(6);
    expect(warsawHour(new Date("2026-10-25T06:00:00Z"))).toBe(7);
    expect(warsawHour(new Date("2026-12-17T00:00:00Z"))).toBe(1);
  });

  it("finds the instant a Warsaw day starts in winter, in summer and on DST days", () => {
    expect(warsawMidnight("2026-12-18").toISOString()).toBe("2026-12-17T23:00:00.000Z");
    expect(warsawMidnight("2026-07-01").toISOString()).toBe("2026-06-30T22:00:00.000Z");
    expect(warsawMidnight("2026-03-29").toISOString()).toBe("2026-03-28T23:00:00.000Z");
    expect(warsawMidnight("2026-10-25").toISOString()).toBe("2026-10-24T22:00:00.000Z");
  });

  it("adds days across DST, month and year ends", () => {
    expect(addDays("2026-03-28", 1)).toBe("2026-03-29");
    expect(addDays("2026-03-29", 1)).toBe("2026-03-30");
    expect(addDays("2026-10-25", 7)).toBe("2026-11-01");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2027-01-01", -1)).toBe("2026-12-31");
  });
});
