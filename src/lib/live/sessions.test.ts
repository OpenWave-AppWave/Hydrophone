import { describe, expect, it, vi } from "vitest";
import { chargeSeconds, checkRun, forget, heldSessions, IDLE_MS, MAX_SESSIONS, newState, remember, runLive, sessionFor } from "@/lib/live/sessions";

// No language model: a run takes its slot, then ends without a provider call.
vi.mock("@/lib/ai/settings", () => ({ aiConfig: async () => ({ llm: { key: null } }) }));

const parent = { personId: null, companyId: null, dealId: null };

describe("live session store", () => {
  it("serves a session only to its own member, and drops it after 30 minutes without activity", () => {
    const now = 1_000_000_000;
    remember(newState("s-idle", "m1", parent, 600, now), now);
    const later = now + 20 * 60_000;
    remember(newState("s-owner", "m1", parent, 600, later), later);
    expect(sessionFor("s-owner", "m2", later + 1000)).toBeNull();
    expect(sessionFor("s-owner", "m1", later + 1000)?.id).toBe("s-owner");
    // "s-idle" is swept once it has been idle for 30 minutes.
    expect(sessionFor("s-owner", "m1", now + IDLE_MS + 1)?.id).toBe("s-owner");
    expect(heldSessions()).toBe(1);
    expect(sessionFor("s-idle", "m1", now + IDLE_MS + 1)).toBeNull();
    forget("s-owner");
  });

  it("refuses a session older than the token lifetime plus its cap", () => {
    const now = 2_000_000_000;
    const s = newState("s-old", "m1", parent, 60, now);
    remember(s, now);
    // Kept active, but 15 min + 60 s after the mint it is over.
    for (let t = now; t < now + 16 * 60_000; t += 10 * 60_000) sessionFor("s-old", "m1", t);
    expect(sessionFor("s-old", "m1", now + 16 * 60_000 + 1)).toBeNull();
    forget("s-old");
  });

  it("holds at most 200 sessions and drops the least recently active one first", () => {
    const now = 3_000_000_000;
    for (let i = 0; i < MAX_SESSIONS; i++) remember(newState(`cap-${i}`, "m", parent, 600, now), now);
    sessionFor("cap-0", "m", now + 1);
    remember(newState("cap-new", "m", parent, 600, now + 2), now + 2);
    expect(heldSessions()).toBe(MAX_SESSIONS);
    expect(sessionFor("cap-0", "m", now + 3)).not.toBeNull();
    expect(sessionFor("cap-1", "m", now + 3)).toBeNull();
    expect(sessionFor("cap-new", "m", now + 3)).not.toBeNull();
  });
});

describe("checkRun (FR-010)", () => {
  it("allows one run at a time, 10 s apart, at most 20", () => {
    const s = newState("b", "m", parent, 600, 0);
    expect(checkRun(s, 1)).toBeNull();
    s.lastRunAt = 1_000;
    s.runs = 1;
    expect(checkRun(s, 10_999)).toBe("too_soon");
    expect(checkRun(s, 11_000)).toBeNull();
    s.inFlight = Promise.resolve();
    expect(checkRun(s, 50_000)).toBe("in_flight");
    s.inFlight = null;
    s.runs = 20;
    expect(checkRun(s, 500_000)).toBe("too_many");
  });
});

describe("runLive (FR-010)", () => {
  it("takes the run slot before its first await, so a parallel request is refused as in flight", async () => {
    const s = newState("parallel", "m", parent, 600, Date.now());
    // Two requests arriving together: the route checks the bounds, then starts the run without awaiting in between.
    const first = checkRun(s) ?? runLive(s, "Dzień dobry.");
    const second = checkRun(s) ?? runLive(s, "Dzień dobry.");
    expect(second).toBe("in_flight");
    expect(s.runs).toBe(1);
    await expect(first).resolves.toEqual({ llm: false });
    expect(s.inFlight).toBeNull();
    expect(checkRun(s)).toBe("too_soon");
  });
});

describe("chargeSeconds (FR-019)", () => {
  const startedAt = new Date("2026-12-18T10:00:00Z");
  it("clamps the reported seconds to the reservation and the time since the mint", () => {
    const now = new Date("2026-12-18T10:01:00Z");
    expect(chargeSeconds({ reserved: 600, startedAt, now, reported: 42.2, measured: null })).toBe(43);
    expect(chargeSeconds({ reserved: 600, startedAt, now, reported: 5_000, measured: null })).toBe(60);
    expect(chargeSeconds({ reserved: 30, startedAt, now, reported: 50, measured: null })).toBe(30);
    expect(chargeSeconds({ reserved: 600, startedAt, now, reported: -5, measured: null })).toBe(0);
  });

  it("prefers the relay's measured seconds", () => {
    const now = new Date("2026-12-18T10:05:00Z");
    expect(chargeSeconds({ reserved: 600, startedAt, now, reported: 3, measured: 120 })).toBe(120);
    expect(chargeSeconds({ reserved: 60, startedAt, now, reported: 3, measured: 120 })).toBe(60);
  });
});
