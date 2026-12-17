/** A bound `ilike` pattern matching `text` anywhere; `\`, `%` and `_` in it match literally. */
export const escapeLike = (text: string) => `%${text.replace(/[\\%_]/g, "\\$&")}%`;
