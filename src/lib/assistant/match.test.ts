import { describe, expect, it } from "vitest";
import { matchConfirmation, matchGoodbye, normalise } from "@/lib/assistant/match";

describe("normalise", () => {
  it("lower-cases, drops punctuation, diacritics (ł too) and apostrophes", () => {
    expect(normalise("  Zgadza się!  ")).toBe("zgadza sie");
    expect(normalise("Dziękuję, Łukasz…")).toBe("dziekuje lukasz");
    expect(normalise("Don't")).toBe("dont");
  });
});

describe("matchConfirmation (FR-020)", () => {
  const pl = (text: string) => matchConfirmation(text, "pl");
  const en = (text: string) => matchConfirmation(text, "en");

  it("every Polish phrase, with fillers, punctuation and diacritics", () => {
    for (const yes of ["tak", "Tak, tak.", "potwierdzam", "tak potwierdzam", "Zatwierdzam!", "zgadza się", "Zgadza sie", "zapisz", "tak, zapisz", "No tak.", "Dobra, potwierdzam", "OK, tak, proszę"]) expect(pl(yes), yes).toBe("yes");
    for (const no of ["nie", "Nie, nie.", "anuluj", "nie zapisuj", "rezygnuję", "dobra, anuluj"]) expect(pl(no), no).toBe("no");
    for (const undo of ["cofnij", "Cofnij to."]) expect(pl(undo), undo).toBe("undo");
  });

  it("every English phrase", () => {
    for (const yes of ["Yes", "confirm", "yes, confirm", "correct", "save it", "Yes, save it please"]) expect(en(yes), yes).toBe("yes");
    for (const no of ["no", "cancel", "Don't", "do not save"]) expect(en(no), no).toBe("no");
    for (const undo of ["undo", "Undo that."]) expect(en(undo), undo).toBe("undo");
  });

  it("anything else is a normal turn", () => {
    for (const text of ["tak, ale na piątek", "nie wiem", "dzięki, a co mam jutro", "taki", "potwierdzam że nie", "tak jest dobrze", "", "...", "yes"]) expect(pl(text), text).toBeNull();
    expect(en("tak")).toBeNull();
  });
});

describe("matchGoodbye (FR-008)", () => {
  it("the whole utterance is a goodbye phrase", () => {
    for (const text of ["dzięki", "Dziękuję.", "to wszystko", "Dzięki, to wszystko!", "na razie", "koniec", "do widzenia", "wystarczy", "No dobra, to wszystko"]) expect(matchGoodbye(text, "pl"), text).toBe(true);
    for (const text of ["thanks", "Thank you", "that's all", "bye", "Goodbye!", "that's it"]) expect(matchGoodbye(text, "en"), text).toBe(true);
  });
  it("a question with thanks is not a goodbye", () => {
    for (const text of ["dzięki, a co mam jutro?", "to wszystko na dziś?", "koniec tygodnia", "", "ok"]) expect(matchGoodbye(text, "pl"), text).toBe(false);
  });
});
