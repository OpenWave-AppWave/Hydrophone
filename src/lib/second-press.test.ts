import type { MouseEvent } from "react";
import { expect, it } from "vitest";
import { isSecondPress, pressOf } from "./second-press";

const press = (clientX: number, timeStamp: number, detail = 1) => ({ clientX, clientY: 0, timeStamp, detail }) as MouseEvent;

it("is a second press only soon after the first, on the same spot, by the same hand", () => {
  const first = pressOf(press(100, 1_000));
  expect(isSecondPress(null, press(100, 1_100))).toBe(false);
  expect(isSecondPress(first, press(120, 1_400, 2))).toBe(true);
  expect(isSecondPress(first, press(100, 1_600))).toBe(false);
  expect(isSecondPress(first, press(130, 1_100))).toBe(false);
  expect(isSecondPress(first, press(0, 1_100, 0))).toBe(false);
  expect(isSecondPress(pressOf(press(0, 1_000, 0)), press(0, 1_100, 0))).toBe(true);
  // Made before the control appeared, handled after it.
  expect(isSecondPress({ ...first, at: 1_300 }, press(100, 1_250))).toBe(true);
});
