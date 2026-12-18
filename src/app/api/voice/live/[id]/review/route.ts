import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { liveSession, note } from "@/db/schema";
import { memberForRead, unauthorized } from "@/lib/api-auth";
import { activeFieldsByEntity } from "@/lib/custom-fields";
import { db, withoutQueryValues } from "@/lib/db";
import { noteProposals, recordOptions } from "@/lib/extraction/read";
import { stageLabels } from "@/lib/pipelines";

/**
 * 011 (FR-011): the 006 review of the note a live session saved, for the live panel: the note's proposals with the
 * record pickers, custom fields and stages ProposalsPanel needs. Only the member's own session.
 */
export async function GET(request: Request, { params }: RouteContext<"/api/voice/live/[id]/review">) {
  const member = await memberForRead(request);
  if (!member) return unauthorized();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) return Response.json({ ok: false, error: "not_found" }, { status: 404 });
  const [row] = await withoutQueryValues(
    db
      .select({ noteId: note.id, version: note.extractionVersion, status: note.extractionStatus })
      .from(liveSession)
      .innerJoin(note, eq(note.id, liveSession.noteId))
      .where(and(eq(liveSession.id, id), eq(liveSession.memberId, member.id))),
  );
  if (!row) return Response.json({ ok: false, error: "not_found" }, { status: 404, headers: { "Cache-Control": "no-store" } });
  const reviewing = row.status === "proposed";
  const [proposals, options, customFields, stages] = reviewing
    ? await Promise.all([withoutQueryValues(noteProposals(row.noteId)), recordOptions(), activeFieldsByEntity(), stageLabels()])
    : [[], { person: [], company: [], deal: [] }, null, new Map()];
  return Response.json(
    {
      ok: true,
      ...row,
      proposals,
      options,
      customFields,
      stages: [...stages].map(([stageId, s]) => ({ id: stageId, name: s.name, kind: s.kind, pipelineId: s.pipelineId, pipelineName: s.pipelineName, archived: s.archived })),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
