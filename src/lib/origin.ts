import type { ORIGIN_KINDS } from "@/db/schema";

/** 017: where a change that no member made in the app came from; `name` is display text only and gives no rights. */
export type Origin = { kind: (typeof ORIGIN_KINDS)[number]; id: string; name: string };

/**
 * Who makes a change: a member's id, or an origin. `memberId` beside an origin is the member who confirmed an AI
 * client's proposal; keys and connected apps have none, and a key's creator is never named as the author.
 */
export type Actor = string | { memberId: string | null; origin: Origin };

export const memberOf = (actor: Actor) => (typeof actor === "string" ? actor : actor.memberId);

/** The origin columns of a history row or note; none for a member. */
export const originOf = (actor: Actor) => (typeof actor === "string" ? {} : { originKind: actor.origin.kind, originId: actor.origin.id, originName: actor.origin.name.slice(0, 200) });
