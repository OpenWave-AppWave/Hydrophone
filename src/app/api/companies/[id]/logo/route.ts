import { z } from "zod";
import { memberForRead, unauthorized } from "@/lib/api-auth";
import { withoutQueryValues } from "@/lib/db";
import { logoFile } from "@/lib/logo/store";

/** 018: a company's logo for `<img>`. A stranger's file: next.config.ts gives every /api answer a policy under which nothing in it runs. */
export async function GET(request: Request, { params }: RouteContext<"/api/companies/[id]/logo">) {
  if (!(await memberForRead(request))) return unauthorized();
  const id = z.uuid().safeParse((await params).id);
  const logo = id.success ? await withoutQueryValues(logoFile(id.data)) : null;
  if (!logo) return Response.json({ ok: false, error: "not_found" }, { status: 404 });
  // Another image has another address (`v`).
  const current = new URL(request.url).searchParams.get("v") === logo.hash;
  return new Response(new Uint8Array(logo.image), { headers: { "Content-Type": logo.type, "X-Content-Type-Options": "nosniff", "Cache-Control": current ? "private, max-age=31536000, immutable" : "no-store" } });
}
