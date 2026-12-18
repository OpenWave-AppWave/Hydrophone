"use server";

import { asc, ilike, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { company, deal, person, VIEW_ENTITIES } from "@/db/schema";
import { activeFields } from "@/lib/custom-fields";
import { withoutQueryValues } from "@/lib/db";
import { db } from "@/lib/db";
import { escapeLike } from "@/lib/like";
import { nameSql } from "@/lib/people";
import { requireMember } from "@/lib/session";
import { checkConfig, LIST_PATH, type ViewEntity, viewConfig } from "@/lib/views/config";
import { fieldCatalog } from "@/lib/views/fields";
import { createView, deleteView, getVisibleView, restoreView, setDefaultView, updateView } from "@/lib/views/store";

/** 009: saved views of the four lists. Configurations pass the shape schema and the strict catalog check (SR-001/002). */
const invalid = { ok: false, error: "view_invalid" } as const;
const entity = z.enum(VIEW_ENTITIES);
const name = z.string().trim().min(1).max(100);
const id = z.uuid();

async function checked(list: ViewEntity, config: unknown) {
  const shape = viewConfig.safeParse(config);
  if (!shape.success) return null;
  const result = checkConfig(shape.data, fieldCatalog(list, await activeFields(list)), "strict");
  return result.ok ? result.config : null;
}

async function run<T extends { ok: boolean }>(list: ViewEntity, work: Promise<T>) {
  const result = await withoutQueryValues(work);
  if (result.ok) revalidatePath(LIST_PATH[list]);
  return result;
}

const saveInput = z.object({ entity, name, shared: z.boolean(), config: z.unknown() });

/** Save as view / Save as new (US2). */
export async function saveViewAction(input: unknown) {
  const { user } = await requireMember();
  const parsed = saveInput.safeParse(input);
  if (!parsed.success) return invalid;
  const config = await checked(parsed.data.entity, parsed.data.config);
  if (!config) return invalid;
  return run(parsed.data.entity, createView(user.id, { ...parsed.data, config }));
}

const updateInput = z.object({ entity, id, updatedAt: z.iso.datetime(), name: name.optional(), shared: z.boolean().optional(), config: z.unknown().optional() });

/** Save (overwrite), Rename, Share with team / Make personal (US2, US3); refused when the view changed since `updatedAt`. */
export async function updateViewAction(input: unknown) {
  const { user } = await requireMember();
  const parsed = updateInput.safeParse(input);
  if (!parsed.success) return invalid;
  const { entity: list, id: viewId, updatedAt, config: raw, ...patch } = parsed.data;
  const config = raw === undefined ? undefined : await checked(list, raw);
  if (config === null) return invalid;
  const result = await run(list, updateView(user.id, list, viewId, new Date(updatedAt), { ...patch, ...(config && { config }) }));
  return result.ok ? { ok: true, updatedAt: result.updatedAt.toISOString() } as const : result;
}

/** Duplicate: the member's personal copy (any visible view, US3-2). Parts naming removed fields are left out. */
export async function duplicateViewAction(input: unknown) {
  const { user } = await requireMember();
  const parsed = z.object({ entity, id, name }).safeParse(input);
  if (!parsed.success) return invalid;
  const { entity: list, id: viewId } = parsed.data;
  const source = await withoutQueryValues(getVisibleView(user.id, list, viewId));
  const shape = source && viewConfig.safeParse(source.config);
  if (!shape?.success) return { ok: false, error: "view_not_found" } as const;
  const config = checkConfig(shape.data, fieldCatalog(list, await activeFields(list)), "lenient");
  if (!config.ok) return invalid;
  return run(list, createView(user.id, { entity: list, name: parsed.data.name, shared: false, config: config.config }));
}

export async function deleteViewAction(input: unknown) {
  const { user } = await requireMember();
  const parsed = z.object({ entity, id }).safeParse(input);
  if (!parsed.success) return { ok: false, error: "view_not_found" } as const;
  return run(parsed.data.entity, deleteView(user.id, parsed.data.entity, parsed.data.id));
}

/** Undo of a delete, from the token the delete returned (FR-014). */
export async function undoDeleteViewAction(token: unknown) {
  const { user } = await requireMember();
  const parsed = z.string().max(40_000).safeParse(token);
  if (!parsed.success) return { ok: false, error: "view_not_found" } as const;
  const result = await withoutQueryValues(restoreView(user.id, parsed.data));
  if (result.ok) revalidatePath(LIST_PATH[result.entity]);
  return result;
}

/** My default view of a list (US4); `id` null removes it. */
export async function setDefaultViewAction(input: unknown) {
  const { user } = await requireMember();
  const parsed = z.object({ entity, id: id.nullable() }).safeParse(input);
  if (!parsed.success) return { ok: false, error: "view_not_found" } as const;
  return run(parsed.data.entity, setDefaultView(user.id, parsed.data.entity, parsed.data.id));
}

const SEARCHABLE = {
  company: { table: company, id: company.id, label: company.name },
  person: { table: person, id: person.id, label: nameSql },
  deal: { table: deal, id: deal.id, label: deal.title },
};

/** Records for a filter's value list, by name (lists of thousands are searched, never sent whole). */
export async function searchRecordsAction(kind: unknown, q: unknown) {
  await requireMember();
  const parsed = z.tuple([z.enum(["company", "person", "deal"]), z.string().max(100)]).safeParse([kind, q]);
  if (!parsed.success) return [];
  const { table, id: key, label } = SEARCHABLE[parsed.data[0]];
  return withoutQueryValues(
    db
      .select({ id: key, label: sql<string>`${label}` })
      .from(table)
      .where(parsed.data[1].trim() ? ilike(label, escapeLike(parsed.data[1].trim())) : undefined)
      .orderBy(asc(sql`lower(${label})`), asc(key))
      .limit(20),
  );
}
