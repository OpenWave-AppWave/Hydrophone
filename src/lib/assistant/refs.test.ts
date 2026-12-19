import { describe, expect, it } from "vitest";
import { MAX_REFS, newRefs, refOf, resolve } from "@/lib/assistant/refs";

describe("conversation refs (FR-015, SR-003)", () => {
  it("assigns typed refs, reuses the same one for the same record and refreshes its label", () => {
    const refs = newRefs();
    expect(refOf(refs, "person", "p1", "Jan Nowak")).toBe("P1");
    expect(refOf(refs, "company", "c1", "Acme")).toBe("C2");
    expect(refOf(refs, "person", "p1", "Jan Nowak-Kowalski")).toBe("P1");
    expect(resolve(refs, "P1", ["person"])).toEqual({ type: "person", id: "p1", label: "Jan Nowak-Kowalski" });
    expect(refOf(refs, "stage", "s1", "Lead")).toBe("S3");
    expect(refOf(refs, "pipeline", "l1", "Sprzedaż")).toBe("L4");
    expect(refOf(refs, "view", "v1", "Gorące")).toBe("V5");
  });

  it("refuses unknown, malformed and wrong-type refs", () => {
    const refs = newRefs();
    refOf(refs, "deal", "d1", "Wdrożenie");
    expect(resolve(refs, "D1", ["person", "company"])).toBeNull();
    expect(resolve(refs, "D2", ["deal"])).toBeNull();
    expect(resolve(refs, "d1", ["deal"])).toBeNull();
    expect(resolve(refs, "D1 ", ["deal"])).toBeNull();
    expect(resolve(refs, "11111111-1111-4111-8111-111111111111", ["deal"])).toBeNull();
  });

  it("holds at most 500, dropping the oldest", () => {
    const refs = newRefs();
    for (let i = 0; i < MAX_REFS + 20; i++) refOf(refs, "task", `t${i}`, `Zadanie ${i}`);
    expect(refs.byRef.size).toBe(MAX_REFS);
    expect(refs.byKey.size).toBe(MAX_REFS);
    expect(resolve(refs, "T1", ["task"])).toBeNull();
    expect(resolve(refs, `T${MAX_REFS + 20}`, ["task"])?.id).toBe(`t${MAX_REFS + 19}`);
  });
});
