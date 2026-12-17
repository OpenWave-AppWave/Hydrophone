import { describe, expect, it } from "vitest";
import { pickLocale, requestLocale } from "./locale";

describe("pickLocale", () => {
  it("prefers the member setting over cookie and browser", () => {
    expect(pickLocale("en", "pl", "pl-PL")).toBe("en");
  });

  it("uses the cookie when the member has no setting", () => {
    expect(pickLocale(null, "pl", "en-US")).toBe("pl");
  });

  it("honours Accept-Language quality values, not only order", () => {
    expect(pickLocale(null, undefined, "en;q=0.5, pl-PL;q=0.9")).toBe("pl");
  });

  it("ignores unsupported values and falls back to English", () => {
    expect(pickLocale("de", "fr", "de-DE, fr;q=0.8")).toBe("en");
    expect(pickLocale(undefined, undefined, undefined)).toBe("en");
  });
});

describe("requestLocale", () => {
  it("reads the language cookie, then Accept-Language, without a member setting", () => {
    expect(requestLocale(new Headers({ cookie: "a=1; NEXT_LOCALE=pl; b=2", "accept-language": "en-US" }))).toBe("pl");
    expect(requestLocale(new Headers({ "accept-language": "pl-PL,en;q=0.5" }))).toBe("pl");
    expect(requestLocale(new Headers({ cookie: "XNEXT_LOCALE=pl" }))).toBe("en");
    expect(requestLocale(undefined)).toBe("en");
  });
});
