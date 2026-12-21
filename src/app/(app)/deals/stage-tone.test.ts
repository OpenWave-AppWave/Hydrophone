import { describe, expect, it } from "vitest";
import { stageTone } from "./stage-tone";

describe("stageTone", () => {
  it("spreads open stages over stage1…stage5 and keeps Won on stage6", () => {
    expect([0, 1, 2, 3].map((i) => stageTone("open", i, 4))).toEqual(["stage1", "stage2", "stage4", "stage5"]);
    expect(stageTone("open", 0, 1)).toBe("stage1");
    expect(stageTone("won", 0, 4)).toBe("stage6");
    expect(stageTone("open", 29, 30)).toBe("stage5");
  });
});
