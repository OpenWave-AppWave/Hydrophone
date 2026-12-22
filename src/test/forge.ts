/**
 * A sealed token (`encryptSecret`) with one character of its signature changed, so that it always differs from the real
 * one. Not the last character: of the 16 bytes' base64 it carries two bits only, and many characters mean the same there.
 */
export const forged = (token: string) => `${token.slice(0, -2)}${token.at(-2) === "x" ? "y" : "x"}${token.slice(-1)}`;
