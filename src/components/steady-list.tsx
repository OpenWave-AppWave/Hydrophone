"use client";

import { type ComponentProps, useEffect, useRef } from "react";

const SETTLE_MS = 700;
/** About as far as a hand moves between two clicks of the same button. */
const SAME_SPOT_PX = 24;

/**
 * Around a list whose rows leave when their button was pressed. The next row then slides under the pointer, so for a moment
 * after a row left, or moved, a click in the same spot as the one before does nothing: a second click must not decide about
 * somebody else. A click elsewhere in the list is meant, and works at once.
 */
export function SteadyList(props: Omit<ComponentProps<"div">, "ref" | "onClickCapture">) {
  const list = useRef<HTMLDivElement>(null);
  const moved = useRef(-Infinity);
  // The click before: its spot, and the box of its label.
  const last = useRef<{ x: number; y: number; box: Element | null }>({ x: -Infinity, y: -Infinity, box: null });
  useEffect(() => {
    if (!list.current) return;
    const watch = new MutationObserver((changes) => {
      if (changes.some((change) => [...change.removedNodes].some((node) => node instanceof Element && (node.matches("li, tr") || node.querySelector("li, tr"))))) moved.current = performance.now();
    });
    watch.observe(list.current, { childList: true, subtree: true });
    // A press elsewhere in between (Undo in a message): the next one here is meant, also in the same spot. On `window`, so
    // that it runs before React, which also brings a click in a row's dialog here.
    const elsewhere = (event: MouseEvent) => {
      if (event.target instanceof Node && !list.current?.contains(event.target)) last.current = { x: -Infinity, y: -Infinity, box: null };
    };
    window.addEventListener("click", elsewhere, true);
    return () => {
      watch.disconnect();
      window.removeEventListener("click", elsewhere, true);
    };
  }, []);
  return (
    <div
      {...props}
      ref={list}
      onClickCapture={(event) => {
        // From the keyboard: the focus left with the row, so this one was chosen.
        if (event.detail === 0) return;
        // A label passes its click on to its own box, on the very same spot: one press, already let through.
        if (event.target === last.current.box && event.clientX === last.current.x && event.clientY === last.current.y) return;
        // Sorting moves the rows, not the headers.
        if (event.target instanceof Element && event.target.closest("thead")) return;
        const { clientX: x, clientY: y } = event;
        const sameSpot = Math.hypot(x - last.current.x, y - last.current.y) <= SAME_SPOT_PX;
        last.current = { x, y, box: (event.target instanceof Element && event.target.closest("label")?.control) || null };
        if (!sameSpot || performance.now() - moved.current > SETTLE_MS) return;
        // Held back, so nothing is passed on from it.
        last.current.box = null;
        event.preventDefault();
        event.stopPropagation();
      }}
    />
  );
}
