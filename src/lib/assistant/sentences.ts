/**
 * 014 (FR-024): an answer split into sentences for speech, one TTS request each. Breaks after `.`, `!`, `?` or `…`
 * followed by whitespace (not after common abbreviations), and at line breaks; pieces under 20 characters join the next,
 * pieces over 250 are cut at the last comma or space. Speech is capped per turn (600 characters, 900 for briefs): the
 * rest stays on screen only (`speak: false`).
 */
export const MIN_SENTENCE = 20;
export const MAX_SENTENCE = 250;
export const SPEECH_CAP = 600;
export const BRIEF_CAP = 900;

const ABBREVIATIONS = /(?:^|\s)(?:np|ul|itd|itp|tj|tzn|dr|mgr|inż|godz|tel|nr|ok|al|pl|św|m\.in|e\.g|i\.e|mr|mrs|ms|dr|vs|etc)\.$/i;

function pieces(text: string) {
  const out: string[] = [];
  let start = 0;
  for (const match of text.matchAll(/[.!?…]+|\n/g)) {
    const end = match.index + match[0].length;
    // Asked here, not in the pattern: thousands of dots would be tried from each one.
    if (match[0] !== "\n" && !/\s/.test(text[end] ?? "")) continue;
    // Only the last word: the longest abbreviation has 5 characters.
    if (match[0] === "." && ABBREVIATIONS.test(text.slice(Math.max(start, end - 10), end))) continue;
    out.push(text.slice(start, end).trim());
    start = end;
  }
  out.push(text.slice(start).trim());
  return out.filter(Boolean);
}

function cut(piece: string) {
  const out: string[] = [];
  let rest = piece;
  while (rest.length > MAX_SENTENCE) {
    const head = rest.slice(0, MAX_SENTENCE);
    const at = Math.max(head.lastIndexOf(", ") + 1, head.lastIndexOf(" "));
    const end = at > 0 ? at : MAX_SENTENCE;
    out.push(rest.slice(0, end).trim());
    rest = rest.slice(end).trim();
  }
  if (rest) out.push(rest);
  return out;
}

export function split(text: string): string[] {
  const merged: string[] = [];
  let carry = "";
  for (const piece of pieces(text.replace(/\s+/g, (gap) => (gap.includes("\n") ? "\n" : " ")).trim())) {
    carry = carry ? `${carry} ${piece}` : piece;
    if (carry.length >= MIN_SENTENCE) {
      merged.push(carry);
      carry = "";
    }
  }
  if (carry) {
    if (merged.length && carry.length < MIN_SENTENCE) merged[merged.length - 1] += ` ${carry}`;
    else merged.push(carry);
  }
  return merged.flatMap(cut);
}

/** The sentences with `speak` true while the turn's spoken total stays within `cap`. */
export function sentences(text: string, cap = SPEECH_CAP) {
  let spoken = 0;
  let open = true;
  return split(text).map((sentence) => {
    open = open && spoken + sentence.length <= cap;
    if (open) spoken += sentence.length;
    return { text: sentence, speak: open };
  });
}
