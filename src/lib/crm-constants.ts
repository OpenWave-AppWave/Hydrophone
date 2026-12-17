// Dependency-free, so client components can import them without pulling in the database schema.

/** Fixed pipeline in board order; the last two close a deal. */
export const DEAL_STAGES = ["lead", "qualified", "proposal", "negotiation", "won", "lost"] as const;
export type Stage = (typeof DEAL_STAGES)[number];
export const CURRENCIES = ["PLN", "EUR", "USD"] as const;
/** One billion in major units (zł, €, $), stored in minor units. */
export const MAX_AMOUNT_MINOR = 100_000_000_000;
