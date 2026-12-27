import type { MouseEvent } from "react";

const DOUBLE_CLICK_MS = 600;
/** As in SteadyList: about as far as a hand moves between two clicks. */
const SAME_SPOT_PX = 24;

/** Where a control was pressed; `at` is when the one that took its place appeared (the press itself, if not known). */
export type Press = { x: number; y: number; keyboard: boolean; at: number };

/** Enter and Space click without a pointer. */
export const pressOf = (event: MouseEvent): Press => ({ x: event.clientX, y: event.clientY, keyboard: event.detail === 0, at: event.timeStamp });

/**
 * The second press of a double click, on a control that has only just taken the place (or the focus) of the one pressed
 * first. A press elsewhere is never one: whoever moved there meant it.
 */
export function isSecondPress(first: Press | null, event: MouseEvent) {
  const now = pressOf(event);
  return first !== null && now.keyboard === first.keyboard && now.at - first.at < DOUBLE_CLICK_MS && (now.keyboard || Math.hypot(now.x - first.x, now.y - first.y) <= SAME_SPOT_PX);
}
