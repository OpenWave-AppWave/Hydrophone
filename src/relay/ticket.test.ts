import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { ticketSchema } from "@/relay/protocol";
import { consumeTicket, hashTicket } from "@/relay/ticket";

describe("relay tickets", () => {
  it("are 32 random bytes as 43 base64url characters", () => {
    const ticket = randomBytes(32).toString("base64url");
    expect(ticket).toHaveLength(43);
    expect(ticketSchema.safeParse(ticket).success).toBe(true);
    for (const bad of ["", "a".repeat(42), "a".repeat(44), `${"a".repeat(42)}=`, `${"a".repeat(42)}/`, `${"a".repeat(42)} `]) expect(ticketSchema.safeParse(bad).success, bad).toBe(false);
  });

  it("are stored only as a deterministic SHA-256 that differs from the ticket", () => {
    const ticket = randomBytes(32).toString("base64url");
    expect(hashTicket(ticket)).toBe(hashTicket(ticket));
    expect(hashTicket(ticket)).not.toBe(ticket);
    expect(hashTicket(ticket)).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("refuses malformed tickets before any query", async () => {
    const update = vi.spyOn(db, "update");
    expect(await consumeTicket("not a ticket")).toBeNull();
    expect(await consumeTicket(`${"a".repeat(43)}'; drop table live_session; --`)).toBeNull();
    expect(update).not.toHaveBeenCalled();
    update.mockRestore();
  });
});
