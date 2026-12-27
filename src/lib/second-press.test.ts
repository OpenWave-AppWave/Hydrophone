import type { MouseEvent } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { isSecondPress, pressOf } from "./second-press";

afterEach(() => vi.restoreAllMocks());

/** A press at `x`, handled at `now`; what the event itself says about the time never counts. */
const press = (x: number, now: number, { detail = 1, timeStamp = now } = {}) => {
  vi.spyOn(performance, "now").mockReturnValue(now);
  return { clientX: x, clientY: 0, detail, timeStamp } as MouseEvent;
};

it("is a second press only soon after the first, on the same spot, by the same hand", () => {
  const first = pressOf(press(100, 1_000));
  expect(isSecondPress(null, press(100, 1_100))).toBe(false);
  expect(isSecondPress(first, press(120, 1_400, { detail: 2 }))).toBe(true);
  expect(isSecondPress(first, press(100, 1_600))).toBe(false);
  expect(isSecondPress(first, press(130, 1_100))).toBe(false);
  expect(isSecondPress(first, press(0, 1_100, { detail: 0 }))).toBe(false);
  expect(isSecondPress(pressOf(press(0, 1_000, { detail: 0 })), press(0, 1_100, { detail: 0 }))).toBe(true);
});

it("lets Stop through after 0.6 s on the same spot, also when the clock of events runs an hour behind", () => {
  const behind = (now: number) => ({ timeStamp: now - 3_600_000 });
  const record = pressOf(press(100, 5_000_000, behind(5_000_000)));
  // The buttons swapped a moment later (`swapped` in the recorder).
  record.at = 5_000_200;
  expect(isSecondPress(record, press(100, 5_000_300, behind(5_000_300)))).toBe(true);
  expect(isSecondPress(record, press(100, 5_000_800, behind(5_000_800)))).toBe(false);
});
