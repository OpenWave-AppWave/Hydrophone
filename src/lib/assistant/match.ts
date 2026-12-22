/**
 * 014 (FR-008, FR-020, SR-007): the deterministic matchers for confirmations, cancellations, undo and goodbyes. Pure,
 * the same on the client and the server: lower case, no punctuation or diacritics, filler words removed, then the whole
 * remainder must equal one phrase. Anything else is a normal turn.
 */
// Relative, as in realtime.ts: drizzle-kit reads this file through the schema.
import { normalized } from "../ocean/normalized";

type Locale = "pl" | "en";
type Answer = "yes" | "no" | "undo";

/** Lower case, letters and digits only (apostrophes dropped: "don't" → "dont"), no diacritics, single spaces. */
export function normalise(text: string) {
  return normalized(text.toLowerCase().replace(/ł/g, "l"), "NFD")
    .replace(/\p{M}/gu, "")
    .replace(/['’]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const FILLERS: Record<Locale, Set<string>> = { pl: new Set(["no", "dobra", "ok", "okej", "prosze", "to"]), en: new Set(["ok", "okay", "please", "so"]) };
const strip = (text: string, locale: Locale) =>
  normalise(text)
    .split(" ")
    .filter((w) => w && !FILLERS[locale].has(w))
    .join(" ");
const phrases = (locale: Locale, list: string[]) => new Set(list.map((p) => strip(p, locale)));

const ANSWERS: Record<Locale, Record<Answer, Set<string>>> = {
  pl: {
    yes: phrases("pl", ["tak", "tak tak", "potwierdzam", "tak potwierdzam", "zatwierdzam", "zgadza się", "zapisz", "tak zapisz"]),
    no: phrases("pl", ["nie", "nie nie", "anuluj", "nie zapisuj", "rezygnuję"]),
    undo: phrases("pl", ["cofnij", "cofnij to"]),
  },
  en: {
    yes: phrases("en", ["yes", "confirm", "yes confirm", "correct", "save it", "yes save it"]),
    no: phrases("en", ["no", "cancel", "don't", "do not save"]),
    undo: phrases("en", ["undo", "undo that"]),
  },
};
const GOODBYES: Record<Locale, Set<string>> = {
  pl: phrases("pl", ["dzięki", "dziękuję", "to wszystko", "dzięki to wszystko", "na razie", "koniec", "do widzenia", "wystarczy"]),
  en: phrases("en", ["thanks", "thank you", "that's all", "bye", "goodbye", "that's it"]),
};

const localeOf = (locale: string): Locale => (locale === "en" ? "en" : "pl");

export function matchConfirmation(text: string, locale: string): Answer | null {
  const rest = strip(text, localeOf(locale));
  if (!rest) return null;
  const answers = ANSWERS[localeOf(locale)];
  return (Object.keys(answers) as Answer[]).find((a) => answers[a].has(rest)) ?? null;
}

export function matchGoodbye(text: string, locale: string) {
  const rest = strip(text, localeOf(locale));
  return Boolean(rest) && GOODBYES[localeOf(locale)].has(rest);
}
