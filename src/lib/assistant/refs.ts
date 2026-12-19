import { z } from "zod";

/**
 * 014 (FR-015, SR-003): conversation refs. Every record a tool shows the model gets a short ref (`P1`, `C2`, `D3`,
 * `T4`, `N5`, stages `S`, pipelines `L`, views `V`); the model names records only by these, never by id, and a ref
 * resolves only to a record this conversation already showed (or the page record). At most 500, oldest dropped.
 */
export const REF_TYPES = { person: "P", company: "C", deal: "D", task: "T", note: "N", stage: "S", pipeline: "L", view: "V" } as const;
export type RefType = keyof typeof REF_TYPES;
export type RefEntry = { type: RefType; id: string; label: string };
export const REF_PATTERN = /^[PCDTNSLV]\d{1,3}$/;
export const MAX_REFS = 500;

export type Refs = { byRef: Map<string, RefEntry>; byKey: Map<string, string>; next: number };

export const newRefs = (): Refs => ({ byRef: new Map(), byKey: new Map(), next: 0 });

/** The record's ref, the same one each time it comes back (label refreshed). */
export function refOf(refs: Refs, type: RefType, id: string, label: string) {
  const key = `${type}:${id}`;
  const known = refs.byKey.get(key);
  if (known) {
    refs.byRef.set(known, { type, id, label });
    return known;
  }
  // Numbers run up to 999 per conversation; past that (or 500 held) the oldest refs go.
  refs.next = refs.next >= 999 ? 1 : refs.next + 1;
  const ref = `${REF_TYPES[type]}${refs.next}`;
  const replaced = refs.byRef.get(ref);
  if (replaced) refs.byKey.delete(`${replaced.type}:${replaced.id}`);
  refs.byRef.delete(ref);
  while (refs.byRef.size >= MAX_REFS) {
    const [oldest, entry] = refs.byRef.entries().next().value!;
    refs.byRef.delete(oldest);
    refs.byKey.delete(`${entry.type}:${entry.id}`);
  }
  refs.byRef.set(ref, { type, id, label });
  refs.byKey.set(key, ref);
  return ref;
}

/** The entry of a ref of one of `types`, or null (unknown, dropped or of another type). */
export function resolve(refs: Refs, ref: string, types: readonly RefType[]) {
  const entry = REF_PATTERN.test(ref) ? refs.byRef.get(ref) : undefined;
  return entry && types.includes(entry.type) ? entry : null;
}

/** A ref argument as the tools' schemas take it (SR-003). */
export const refArg = z.string().regex(REF_PATTERN).describe("A ref from an earlier tool result, e.g. P1, C2, D3.");
