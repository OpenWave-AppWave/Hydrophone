import { and, eq, inArray } from "drizzle-orm";
import { note, RECEIVED_KINDS } from "@/db/schema";
import { db } from "@/lib/db";
import { forgetSources } from "@/lib/insights/sources";
import { type Actor, memberOf, originOf } from "@/lib/origin";
import type { Subject } from "@/lib/queue";
import { deleteAudio } from "@/lib/recordings";
import type { Conn, Tx } from "@/lib/team";

type Common = { /** The deal it came with. Not a foreign key: the entry stays with the person when the deal goes. */ dealId: string; /** The sending app's member: display text only. */ sentBy: string | null; /** As the lead gave it: no company is made of it (FR-019). */ company?: string | null; /** An amount in a currency the app does not hold. */ amount?: string | null; /** Name and phone the lead gave, when the person with its address is called otherwise here. */ writer?: string | null };
export type ReceivedEmail = Common & { type: "email"; subject: string; from: string; receivedAt: string; /** False: the sender could be forged. */ verified: boolean; truncated: boolean };
export type ReceivedAdLead = Common & {
  type: "ad_lead";
  createdAt: string;
  platform: string | null;
  organic: boolean;
  form: string | null;
  campaign: string | null;
  adset: string | null;
  ad: string | null;
  answers: { question: string; answer: string }[];
};
/**
 * 017 (US9): a recording of a conversation: its words in `note.body` and `note.diarization`, its file fetched by the
 * worker. `declared`: the type the source names; the stored one is read from the bytes. `error`: a code (K36), or
 * `source_away` while it is still tried.
 */
export type ReceivedRecording = Pick<Common, "dealId" | "sentBy"> & {
  type: "recording";
  fileName: string;
  declared: string;
  sizeBytes: number;
  sha256: string;
  transcriptFile: { sizeBytes: number; sha256: string } | null;
  summary: { summary: string; agreements: string[]; nextSteps: string[] } | null;
  askedAt: string;
  /** When its fetching last began: the others get their turn first. */
  triedAt?: string;
  /** What it counts towards the day's limit: each time it was asked for. */
  dayBytes: number;
  state: "waiting" | "loading" | "ready" | "failed";
  error: string | null;
  /** FR-048: analyses may read it from then on. */
  aiAllowedAt?: string;
  aiAllowedById?: string;
  aiAllowedBy?: string;
};
/** 017: `note.received`: what a connected app sent with a person, from an event already checked against the contract. */
export type Received = ReceivedEmail | ReceivedAdLead | ReceivedRecording;

/**
 * Adds an entry a connected app sent to the person's timeline, and so to its deal's. `extra.body`: an email's text. Written by
 * strangers: shown as plain text and never read by AI (`AI_NOTE_KINDS`), but for a recording a member allows.
 */
export async function saveReceived(conn: Conn, actor: Exclude<Actor, string>, personId: string, received: Received, extra: Pick<typeof note.$inferInsert, "body" | "diarization" | "durationMs" | "recordedAt"> = {}) {
  const [row] = await conn
    .insert(note)
    .values({ kind: received.type, personId, received, ...extra, body: extra.body ?? "", authorId: memberOf(actor), ...originOf(actor) })
    .returning({ id: note.id });
  return row.id;
}

/** The files of an entry: a recording's own, or what is there of one still being fetched. */
export const filesOf = (row: { id: string; kind: string; path: string | null }) => (row.path ? [row.path] : row.kind === "recording" ? [`${row.id}.part`] : []);

/**
 * Final (no Undo): its link to the source stays as a marker, so sending it again does not bring it back. `purged`
 * collects the analyses that read it, for the caller to queue. `allowed`: asked under its lock; false leaves it.
 */
export async function deleteReceived(id: string, purged: Subject[] = [], allowed?: (tx: Tx) => Promise<boolean>) {
  const gone = await db.transaction(async (tx) => {
    const [row] = await tx.select({ id: note.id, kind: note.kind, path: note.audioPath }).from(note).where(and(eq(note.id, id), inArray(note.kind, RECEIVED_KINDS))).for("update");
    if (!row || (allowed && !(await allowed(tx)))) return null;
    await tx.delete(note).where(eq(note.id, id));
    purged.push(...(await forgetSources(tx, [id])));
    return row;
  });
  for (const file of gone ? filesOf(gone) : []) await deleteAudio(file);
  return gone !== null;
}
