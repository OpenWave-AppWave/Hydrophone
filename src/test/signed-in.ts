import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { account, session } from "@/db/schema";
import { db } from "@/lib/db";
import type { Proven } from "@/lib/team";

/** A member with a session of an hour who just gave their password, as an action sees them. */
export async function signedIn(id: string): Promise<Proven> {
  const sessionId = randomUUID();
  await db.insert(session).values({ id: sessionId, token: randomUUID(), userId: id, expiresAt: new Date(Date.now() + 3_600_000), updatedAt: new Date() });
  const [own] = await db.select({ hash: account.password }).from(account).where(and(eq(account.userId, id), eq(account.providerId, "credential")));
  return { id, sessionId, hash: own?.hash ?? "" };
}
