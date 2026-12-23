import { and, eq, sql } from "drizzle-orm";
import { note, voiceProposal } from "@/db/schema";
import { chatJson } from "@/lib/ai/chat";
import { AiError } from "@/lib/ai/providers";
import { aiConfig } from "@/lib/ai/settings";
import { aiFields } from "@/lib/custom-fields";
import { db } from "@/lib/db";
import { buildContext, currentValues, duplicates, recordsRemain } from "@/lib/extraction/context";
import { normalise } from "@/lib/extraction/normalise";
import { extractionMessages } from "@/lib/extraction/prompt";
import { answerSchema } from "@/lib/extraction/schema";
import { RETRYABLE } from "@/lib/voice-notes";

class RecordGone extends Error {}

/**
 * The worker's `extract` job (FR-001): the transcript with its CRM context to the configured LLM, the answer turned into
 * stored proposals. Nothing is written to people, companies, deals or tasks here. Safe to run twice: only a `pending`
 * note is worked on and the proposals are stored only while it still is. `canRetry`: a passing failure (timeout, 5xx)
 * throws so the queue tries once more instead of failing the note.
 */
export async function extractVoiceNote(id: string, canRetry = false): Promise<{ outcome: "proposed" | "none" | "failed" | "skipped"; cost?: number }> {
  const [row] = await db
    .select({ body: note.body, status: note.extractionStatus, createdAt: note.createdAt, recordedAt: note.recordedAt, personId: note.personId, companyId: note.companyId, dealId: note.dealId })
    .from(note)
    .where(and(eq(note.id, id), eq(note.kind, "voice"), eq(note.transcriptStatus, "done")));
  if (!row || row.status !== "pending") return { outcome: "skipped" };
  const pending = and(eq(note.id, id), eq(note.extractionStatus, "pending"));
  const { llm } = await aiConfig();
  if (!row.body?.trim() || !llm.key) {
    // No LLM configured: the note stays usable and can be assigned by hand; Re-run once a key is saved.
    await db.update(note).set({ extractionStatus: "none" }).where(pending);
    return { outcome: "none" };
  }
  let proposals;
  let cost: number;
  try {
    const [context, ai] = await Promise.all([buildContext(row.body, row), aiFields()]);
    const custom = Object.values(ai).some((fields) => fields.length);
    const stages = context.stages.map((s) => s.alias) as [string, ...string[]];
    const answer = await chatJson({ provider: "openrouter", key: llm.key }, llm.model, answerSchema(stages, ai), extractionMessages(row.body, context, row.recordedAt ?? row.createdAt, custom));
    cost = answer.cost;
    proposals = await normalise(answer.data, context, { current: (type, recordId) => currentValues(db, type, recordId), duplicates }, ai);
  } catch (error) {
    if (!(error instanceof AiError)) throw error;
    if (canRetry && RETRYABLE.test(error.code)) {
      // The queue tries once more; what this attempt cost is logged here, the job only sees the error.
      if (error.cost) console.log(`extract: ${error.code}, retrying, cost ${error.cost}`);
      throw error;
    }
    await db.update(note).set({ extractionStatus: "failed", extractionError: error.code }).where(pending);
    return { outcome: "failed", cost: error.cost };
  }
  const stored = await db.transaction(async (tx) => {
    const [claimed] = await tx
      .update(note)
      .set({ extractionStatus: proposals.length ? "proposed" : "none", extractionError: null, extractionVersion: sql`${note.extractionVersion} + 1` })
      .where(pending)
      .returning({ id: note.id });
    if (!claimed) return false;
    if (!(await recordsRemain(tx, proposals))) throw new RecordGone();
    await tx.delete(voiceProposal).where(eq(voiceProposal.noteId, id));
    if (proposals.length) await tx.insert(voiceProposal).values(proposals.map((p) => ({ ...p, noteId: id })));
    return true;
  }).catch((error: unknown) => {
    if (error instanceof RecordGone) return "again" as const;
    throw error;
  });
  if (stored === "again") {
    if (cost) console.log(`extract: a record was deleted meanwhile, reading again, cost ${cost}`);
    return extractVoiceNote(id, canRetry);
  }
  if (!stored) return { outcome: "skipped" };
  return { outcome: proposals.length ? "proposed" : "none", cost };
}
