import { z } from "zod";
import { defineTool, hrefFor, type ToolCtx, type ToolResult } from "@/lib/assistant/define";
import { isInternalPath } from "@/lib/assistant/events";
import { refArg, refOf, resolve } from "@/lib/assistant/refs";
import { unknownRef } from "@/lib/assistant/reads";
import { withoutQueryValues } from "@/lib/db";
import { PAGE_HREF } from "@/lib/live/intent";
import { activePipelines } from "@/lib/pipelines";
import { encodeFilters, type Filter, LIST_PATH, listHref, type ViewEntity } from "@/lib/views/config";
import { listViews } from "@/lib/views/store";

/**
 * 014 (FR-016, SR-005): the navigation tools. Every href is built here from fixed route maps and ids that exist and
 * are visible to the member: saved views by name among `listViews(entity, member)`, pipelines and stages among the
 * active ones, filters through `encodeFilters`/`listHref` (009). Names that match nothing or several things give a
 * choice card instead of a guess.
 */
export const PAGES = { ...PAGE_HREF, settings_fields: "/settings/fields", settings_pipelines: "/settings/pipelines" } as const;
type Page = keyof typeof PAGES;
const LISTS = { people: "person", companies: "company", deals: "deal", tasks: "task" } as const satisfies Record<string, ViewEntity>;

/** Exact (case-insensitive) first, then a unique prefix; `several` when more than one matches. */
export function pick<T extends { name: string }>(items: T[], name: string): { found: T[] } {
  const wanted = name.trim().toLocaleLowerCase("pl");
  const exact = items.filter((i) => i.name.toLocaleLowerCase("pl") === wanted);
  if (exact.length) return { found: exact };
  return { found: items.filter((i) => i.name.toLocaleLowerCase("pl").startsWith(wanted)) };
}

function navigate(href: string, label: string): ToolResult {
  if (!isInternalPath(href)) return { data: { error: "invalid_href" } };
  return { data: { opened: label }, href, label, card: { kind: "navigation", link: { href, label: label.slice(0, 300) } } };
}

const choice = (reason: string, items: { href: string; label: string }[], data: Record<string, unknown>): ToolResult => ({ data, card: { kind: "choice", reason, items: items.slice(0, 20) } });

const listParams = z.strictObject({
  list: z.enum(["people", "companies", "deals", "tasks"]),
  search: z.string().max(100).optional().describe("Text search in the list."),
  view: z.string().max(60).optional().describe("A saved view's name as the member said it."),
  pipeline: z.string().max(60).optional().describe("Deals only: a pipeline's name."),
  layout: z.enum(["board", "list"]).optional().describe("Deals only."),
  stage: z.string().max(60).optional().describe("Deals only: a stage's name."),
  owner: z.enum(["me"]).optional().describe("Only the member's own deals (owner) or tasks (assignee)."),
});

async function openList(ctx: ToolCtx, args: z.output<typeof listParams>): Promise<ToolResult> {
  const entity = LISTS[args.list];
  const path = LIST_PATH[entity];
  const change: Record<string, string> = {};
  const filters: Filter[] = [];
  if (args.view) {
    const views = await withoutQueryValues(listViews(entity, ctx.memberId));
    const { found } = pick(views, args.view);
    const links = views.map((v) => ({ href: listHref(path, {}, { view: v.id }), label: v.name }));
    if (found.length !== 1) return choice(found.length ? "ambiguous_view" : "unknown_view", found.length ? links.filter((l) => found.some((f) => f.name === l.label)) : links, { error: found.length ? "ambiguous_view" : "unknown_view", views: views.slice(0, 20).map((v) => ({ ref: refOf(ctx.refs, "view", v.id, v.name), name: v.name })) });
    refOf(ctx.refs, "view", found[0].id, found[0].name);
    change.view = found[0].id;
  }
  if (entity === "deal" && (args.pipeline || args.stage)) {
    const pipelines = await withoutQueryValues(activePipelines());
    let scope = pipelines;
    if (args.pipeline) {
      const { found } = pick(pipelines, args.pipeline);
      if (found.length !== 1)
        return choice(found.length ? "ambiguous_pipeline" : "unknown_pipeline", (found.length ? found : pipelines).map((p) => ({ href: listHref(path, {}, { pipeline: p.id }), label: p.name })), { error: found.length ? "ambiguous_pipeline" : "unknown_pipeline", pipelines: pipelines.map((p) => p.name) });
      refOf(ctx.refs, "pipeline", found[0].id, found[0].name);
      change.pipeline = found[0].id;
      scope = found;
    }
    if (args.stage) {
      const stages = scope.flatMap((p) => p.stages.map((s) => ({ ...s, pipelineName: p.name })));
      const { found } = pick(stages, args.stage);
      // The same stage name in several pipelines is one filter; different names are a choice.
      if (!found.length || new Set(found.map((s) => s.name)).size > 1)
        return choice(found.length ? "ambiguous_stage" : "unknown_stage", (found.length ? found : stages).map((s) => ({ href: listHref(path, {}, { layout: "list", f: encodeFilters([{ field: "stageId", op: "any_of", value: [s.id] }]) }), label: `${s.name} (${s.pipelineName})` })), {
          error: found.length ? "ambiguous_stage" : "unknown_stage",
          stages: [...new Set(stages.map((s) => s.name))].slice(0, 30),
        });
      for (const s of found) refOf(ctx.refs, "stage", s.id, s.name);
      filters.push({ field: "stageId", op: "any_of", value: found.map((s) => s.id) });
    }
  }
  if (args.owner === "me" && (entity === "deal" || entity === "task")) filters.push({ field: entity === "deal" ? "ownerId" : "assigneeId", op: "any_of", value: ["me"] });
  if (filters.length) change.f = encodeFilters(filters);
  if (args.search?.trim()) change.q = args.search.trim();
  // Filters show on the list; the board keeps them too, but the list is what was asked for.
  if (entity === "deal" && (args.layout || filters.length)) change.layout = args.layout ?? "list";
  return navigate(listHref(path, {}, change), args.view ?? args.pipeline ?? args.list);
}

export const NAV_TOOLS = [
  defineTool({
    name: "open_record",
    kind: "navigate",
    description: "Open the page of a person, company, deal or task by ref.",
    params: z.strictObject({ ref: refArg }),
    async run(ctx, { ref }) {
      const entry = resolve(ctx.refs, ref, ["person", "company", "deal", "task"]);
      return entry ? navigate(hrefFor(entry), entry.label) : unknownRef;
    },
  }),
  defineTool({
    name: "open_page",
    kind: "navigate",
    description: "Open one of the app's fixed pages.",
    params: z.strictObject({ page: z.enum(Object.keys(PAGES) as [Page, ...Page[]]) }),
    async run(_ctx, { page }) {
      return navigate(PAGES[page as Page], page);
    },
  }),
  defineTool({
    name: "open_list",
    kind: "navigate",
    description: "Open a list (people, companies, deals, tasks), optionally with a saved view, a pipeline, a stage filter, the member's own records, a search or the deals layout.",
    params: listParams,
    run: openList,
  }),
];
