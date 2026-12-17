import { describe, expect, it } from "vitest";
import { escapeLike } from "./like";

describe("escapeLike", () => {
  it("wraps text in wildcards", () => expect(escapeLike("nowak")).toBe("%nowak%"));
  it("escapes backslash, percent and underscore", () => expect(escapeLike("a\\b%c_d")).toBe("%a\\\\b\\%c\\_d%"));
});
