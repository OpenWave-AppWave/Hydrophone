import type { ProposalKind } from "@/lib/extraction/schema";

/**
 * 011 (FR-008): stable proposal keys during speech. The model answers with the key of an earlier proposal it updates or
 * null; a key is kept only when it exists among the previous proposals with the same kind and is not used twice in
 * the answer. Everything else gets the next `K<n>` (n never reused in a session); previous keys not in the answer are
 * withdrawn.
 */
export type Keyed = { key: string; kind: ProposalKind };

export function assignKeys<T extends { kind: ProposalKind }>(previous: Keyed[], next: (T & { answerKey: string | null })[], counter: number) {
  const known = new Map(previous.map((p) => [p.key, p.kind]));
  const used = new Set<string>();
  let n = counter;
  const proposals = next.map(({ answerKey, ...p }) => {
    const wanted = answerKey?.trim().toUpperCase() ?? "";
    const key = known.get(wanted) === p.kind && !used.has(wanted) ? wanted : `K${++n}`;
    used.add(key);
    return { ...(p as unknown as T), key };
  });
  return { proposals, counter: n, withdrawn: previous.filter((p) => !used.has(p.key)).map((p) => p.key) };
}
