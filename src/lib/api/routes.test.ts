import { globSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { api, routes } from "./routes";

/** Every field a key without `pii:read` still gets, as `a.b`: a new field fails here until somebody decides. */
function fields(schema: z.ZodType, prefix = ""): string[] {
  const inner = schema instanceof z.ZodNullable || schema instanceof z.ZodOptional ? (schema.unwrap() as z.ZodType) : schema instanceof z.ZodArray ? (schema.element as z.ZodType) : null;
  if (inner) return fields(inner, prefix);
  if (!(schema instanceof z.ZodObject)) return [prefix.slice(1)];
  return Object.entries(schema.shape).flatMap(([key, value]) => fields(value as z.ZodType, `${prefix}.${key}`));
}
const visible = (path: string) => fields(routes.find((r) => r.method === "GET" && r.path === path)!.withoutPii).map((f) => f.replace(/^items\./, "")).filter((f) => f !== "nextCursor").sort();
const BASE = ["createdAt", "id", "updatedAt", "version"];

describe("/api/v1", () => {
  it("leaves people's data and free text out for a key without pii:read", () => {
    const expected = {
      people: [...BASE, "companyId"],
      companies: [...BASE, "city", "krs", "legalForm", "name", "pkd", "registryCheckedAt", "vatStatus", "website"],
      deals: [...BASE, "amountMinor", "closedAt", "companyId", "currency", "expectedClose", "ownerId", "personId", "pipelineId", "stageId", "state"],
      tasks: [...BASE, "assigneeId", "companyId", "dealId", "doneAt", "dueDate", "dueTime", "personId", "title"],
    };
    for (const [name, list] of Object.entries(expected)) for (const path of [`/${name}`, `/${name}/{id}`]) expect(visible(path), path).toEqual([...list].sort());
    for (const name of ["people", "companies", "deals"]) expect(visible(`/${name}/{id}/timeline`)).toEqual(["at", "authorId", "external", "fromStageId", "id", "kind", "origin.kind", "origin.name", "textTruncated", "toStageId"]);
    expect(visible("/members")).toEqual(["active", "id"]);
  });

  it("describes every route and offers no delete", async () => {
    const response = await api.handle(new Request("https://crm.example/api/v1/openapi.json"));
    const { paths } = (await response.json()) as { paths: Record<string, Record<string, { parameters: { name: string; schema: object }[]; description: string }>> };
    expect(Object.entries(paths).flatMap(([path, methods]) => Object.keys(methods).map((m) => `${m.toUpperCase()} ${path}`)).sort()).toEqual(routes.map((r) => `${r.method} ${r.path}`).sort());
    expect(new Set(routes.map((r) => r.method))).toEqual(new Set(["GET", "POST", "PATCH"]));
    expect(routes.every((r) => r.scope === (r.method === "GET" ? "read" : "write"))).toBe(true);
    expect(paths["/people"].get.parameters.find((p) => p.name === "limit")!.schema).toMatchObject({ type: "integer", minimum: 1, maximum: 100 });
  });

  // SR-016: no way from here to deletes, settings, members, keys, paid AI, research or recordings. Everything these
  // folders take from the app is listed by name.
  it("reaches only the listed functions of the app", () => {
    const ALLOWED: Record<string, string[]> = {
      "@/db/schema": ["accountEvent", "apiKey", "appConnection", "company", "CONNECTED_APPS", "connectionCode", "customField", "deal", "dealStageChange", "externalRef", "note", "NOTE_KINDS", "oauthGrant", "oceanInbox", "oceanOutbox", "oceanProposal", "ORIGIN_KINDS", "person", "piiToken", "piiTokenRef", "pipelineStage", "RECEIVED_KINDS", "session", "task", "user", "VAT_STATUSES", "voiceChange"],
      "@/lib/db": ["db", "withoutQueryValues"],
      "@/lib/team": ["actorIsActive", "isUniqueViolation", "stillSignedIn"],
      // The assistants members signed in: only whose token it is, never ending or making one.
      "@/lib/oauth-grants": ["authenticateGrant", "oauthPossible", "origin"],
      // Other apps are reached only at public addresses.
      "@/lib/net-guard": ["resolvePublicHost"],
      // Fingerprint keys, and the tokens' own values (AAD `pii_token:…`), never another stored secret.
      "@/lib/secrets": ["decryptSecret", "derivedKeys", "encryptSecret"],
      "@/lib/rate-limit": ["allow", "clientIp", "secondsLeft"],
      "@/lib/origin": ["originOf"],
      "@/lib/crm-constants": ["CURRENCIES", "CUSTOM_ENTITIES", "CUSTOM_TYPES", "MAX_AMOUNT_MINOR", "MAX_FIELDS", "STAGE_KINDS"],
      "@/lib/crm-input": ["companyInput", "dealInput", "email", "fullName", "MAX", "nip", "noteInput", "personInput", "taskInput"],
      "@/lib/custom-fields": ["activeFields", "checkCustom", "customFormValues"],
      "@/lib/extraction/context": ["changedFields", "currentValues", "duplicates", "matching"],
      "@/lib/extraction/schema": ["FIELDS", "TARGET_TYPE"],
      // Only from proposals.ts, after a member confirmed.
      "@/lib/extraction/apply": ["applyOne"],
      "@/lib/companies": ["createCompany", "nipTaken", "updateCompany"],
      "@/lib/people": ["createPerson", "nameSql", "staysWithout", "updatePerson"],
      "@/lib/crm-read": ["dealFacts", "dealRows", "insightOf", "lastNote", "linkedRecord", "openCounts", "personFacts", "TASK_WINDOWS", "taskFacts", "taskRows"],
      "@/lib/deals": ["createDeal", "updateDeal"],
      "@/lib/tasks": ["completeTask", "createTask", "updateTask"],
      "@/lib/notes": ["addNote"],
      "@/lib/received": ["saveReceived"],
      // Files of recordings another app sent: fetched, checked and, when that fails, removed.
      "@/lib/recordings": ["adoptPart", "audioSize", "deleteAudio", "freeBytes", "openPart", "partDigest"],
      "@/lib/audio": ["sniffMedia"],
      "@/lib/warsaw": ["warsawMidnight", "warsawToday"],
      "@/lib/pipelines": ["activePipelines", "defaultStage", "lockStage"],
    };
    const OWN = /^(\.\.?\/|@\/lib\/(ocean|connect|api)\/|zod$|drizzle-orm|node:crypto$)/;
    const files = globSync(["src/lib/api/*.ts", "src/lib/connect/*.ts", "src/app/api/v1/**/*.ts", "src/app/api/mcp/*.ts"]).filter((f) => !f.endsWith(".test.ts"));
    expect(files.length).toBeGreaterThan(4);
    const unexpected: string[] = [];
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      if (/\bimport\s*\(|\brequire\s*\(|\bexport\b[^;]*?\bfrom\s*"/.test(source)) unexpected.push(`${file}: use a plain import`);
      for (const [, typeOnly, names, from] of source.matchAll(/^import\s+(type\s+)?([^;]*?)\s+from\s+"([^"]+)";/gm)) {
        if (typeOnly || OWN.test(from)) continue;
        const taken = /^\{([^}]*)\}$/.exec(names)?.[1].split(",").map((n) => n.trim()).filter((n) => n && !n.startsWith("type ")) ?? [names];
        for (const name of taken) if (!ALLOWED[from]?.includes(name.split(" as ")[0])) unexpected.push(`${file}: ${name} from ${from}`);
      }
    }
    expect(unexpected).toEqual([]);
  });
});
