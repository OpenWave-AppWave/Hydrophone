import { describe, expect, it } from "vitest";
import { COMMIT_WAIT_MS, HOLD_MS, QUIET_MS, turnTracker } from "@/components/assistant/listen";

function setup() {
  let now = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  let next = 1;
  const clock = {
    set: (fn: () => void, ms: number) => {
      timers.set(next, { at: now + ms, fn });
      return next++;
    },
    clear: (id: number) => void timers.delete(id),
    now: () => now,
  };
  const advance = (ms: number) => {
    now += ms;
    for (const [id, t] of [...timers].sort((a, b) => a[1].at - b[1].at)) {
      if (t.at <= now && timers.has(id)) {
        timers.delete(id);
        t.fn();
      }
    }
  };
  const out = { turns: [] as string[], commits: 0, partials: [] as string[] };
  const tracker = turnTracker({ commit: () => out.commits++, turn: (t) => out.turns.push(t), partial: (t) => out.partials.push(t) }, clock);
  return { tracker, advance, out };
}

describe("end of turn (FR-005)", () => {
  it("(a) high turn probability and 600 ms quiet: a manual commit, its committed text ends the turn", () => {
    const { tracker, advance, out } = setup();
    tracker.event({ type: "partial", text: "Co mam dziś", turn: 0.9 });
    tracker.level(0.001);
    advance(QUIET_MS - 1);
    tracker.level(0.001);
    expect(out.commits).toBe(0);
    advance(1);
    tracker.level(0.001);
    expect(out.commits).toBe(1);
    tracker.event({ type: "committed", text: "Co mam dziś?" });
    expect(out.turns).toEqual(["Co mam dziś?"]);
  });

  it("(a) without the commit's answer within 1 s the turn goes with what was committed", () => {
    const { tracker, advance, out } = setup();
    tracker.event({ type: "partial", text: "Pokaż", turn: 0.4 });
    tracker.event({ type: "committed", text: "Pokaż" });
    // Turn probability 0.4: neither low nor high, the VAD commit ends the turn at once.
    expect(out.turns).toEqual(["Pokaż"]);
    tracker.event({ type: "partial", text: "A jutro", turn: 0.95 });
    tracker.level(0);
    advance(QUIET_MS);
    tracker.level(0);
    expect(out.commits).toBe(1);
    advance(COMMIT_WAIT_MS);
    expect(out.turns).toEqual(["Pokaż"]);
  });

  it("(b) a VAD commit after a low turn probability waits up to 1.2 s for more speech", () => {
    const { tracker, advance, out } = setup();
    tracker.event({ type: "partial", text: "Przesuń Acme do", turn: 0.1 });
    tracker.event({ type: "committed", text: "Przesuń Acme do" });
    advance(HOLD_MS - 100);
    expect(out.turns).toEqual([]);
    tracker.event({ type: "partial", text: "negocjacji", turn: 0.9 });
    tracker.event({ type: "committed", text: "negocjacji." });
    expect(out.turns).toEqual(["Przesuń Acme do negocjacji."]);
    tracker.event({ type: "partial", text: "Tak", turn: 0.2 });
    tracker.event({ type: "committed", text: "Tak" });
    advance(HOLD_MS);
    expect(out.turns.at(-1)).toBe("Tak");
  });

  it("(c) no turn probability: the VAD commit alone decides", () => {
    const { tracker, out } = setup();
    tracker.event({ type: "partial", text: "dzięki" });
    tracker.event({ type: "committed", text: "Dzięki." });
    expect(out.turns).toEqual(["Dzięki."]);
  });
});

describe("the microphone gate (FR-006)", () => {
  it("drops partials and commits while closed, and commits of speech that began before it reopened", () => {
    const { tracker, out } = setup();
    tracker.event({ type: "partial", text: "Co mam", turn: 0.5 });
    tracker.gate(true);
    tracker.event({ type: "partial", text: "Powiedz tak albo dotknij", turn: 0.9 });
    tracker.event({ type: "committed", text: "Powiedz tak albo dotknij Potwierdź." });
    tracker.gate(false);
    // A commit arriving after reopening, with no partial in the new epoch.
    tracker.event({ type: "committed", text: "Co mam dziś" });
    expect(out.turns).toEqual([]);
    expect(out.partials).toEqual(["Co mam"]);
    tracker.event({ type: "partial", text: "tak", turn: 0.9 });
    tracker.event({ type: "committed", text: "tak" });
    expect(out.turns).toEqual(["tak"]);
  });

  it("does not commit by itself while closed", () => {
    const { tracker, advance, out } = setup();
    tracker.event({ type: "partial", text: "Co", turn: 0.95 });
    tracker.gate(true);
    tracker.level(0);
    advance(QUIET_MS * 2);
    tracker.level(0);
    expect(out.commits).toBe(0);
  });
});

describe("a manual commit answered empty", () => {
  it("ends the turn with the partial words", () => {
    const { tracker, advance, out } = setup();
    tracker.event({ type: "partial", text: "Dzięki, to wszystko.", turn: 0.95 });
    tracker.level(0);
    advance(QUIET_MS);
    tracker.level(0);
    tracker.event({ type: "committed", text: "" });
    expect(out.turns).toEqual(["Dzięki, to wszystko."]);
  });
});
