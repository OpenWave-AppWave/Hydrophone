import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { Suspense } from "react";
import { SkeletonTable } from "@/components/skeleton";
import { EmptyState } from "@/components/empty-state";
import { Pager } from "@/components/list-search";
import { PageHeader } from "@/components/page-header";
import { SteadyList } from "@/components/steady-list";
import { TaskCheckbox } from "@/components/task-checkbox";
import { TaskForm } from "@/components/task-form";
import { TaskDue, taskRecord } from "@/components/task-list";
import { buttonVariants } from "@/components/ui/button";
import { ListView } from "@/components/views/list-view";
import { ViewTable } from "@/components/views/view-table";
import { listParams } from "@/lib/crm-input";
import { activeFields } from "@/lib/custom-fields";
import { withoutQueryValues } from "@/lib/db";
import { requireMember } from "@/lib/session";
import { listTasks } from "@/lib/tasks";
import { activeMembers } from "@/lib/team";
import { clearHref } from "@/lib/views/config";
import { resolveView, viewList } from "@/lib/views/resolve";
import { warsawToday } from "@/lib/warsaw";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("tasks"))("title") };
}

type Params = Awaited<PageProps<"/tasks">["searchParams"]>;

/**
 * The built-in view is my open tasks by due date; old `?assignee=`, `?status=`, `?due=` links are redirected to filters
 * by the proxy (FR-013). The add form renders at once; the view and its list stream in their own boundary, so a slow list never
 * replaces the form (and what is being typed in it) once the page is interactive.
 */
export default async function TasksPage({ searchParams }: PageProps<"/tasks">) {
  const { user } = await requireMember();
  const params = await searchParams;
  const [members, fields, t] = await Promise.all([activeMembers(), activeFields("task"), getTranslations()]);

  return (
    <div className="group/live grid w-full max-w-work min-w-0 gap-6">
      <PageHeader title={t("tasks.title")} description={t("pageHeader.tasks")} />
      <section aria-labelledby="add-task-title" className="surface-panel grid gap-3 rounded-lg p-5">
        <h2 id="add-task-title" className="text-base font-medium">
          {t("tasks.add")}
        </h2>
        <TaskForm
          taskId={null}
          initial={{ title: "", dueDate: null, dueTime: null, assigneeId: user.id, personId: null, companyId: null, dealId: null }}
          members={members}
          custom={{ fields, values: {} }}
        />
      </section>
      <Suspense fallback={<SkeletonTable rows={8} cols={4} />}>
        <TaskView params={params} userId={user.id} />
      </Suspense>
    </div>
  );
}

async function TaskView({ params, userId }: { params: Params; userId: string }) {
  const { page } = listParams(params);
  const today = warsawToday(new Date());
  const view = await withoutQueryValues(resolveView("task", params, userId));
  const [result, t] = await Promise.all([viewList("task", view, { userId, today }, (c) => listTasks({ page, ...c })), getTranslations()]);
  const filtered = Boolean(view.base) || view.modified;
  return (
    <>
      <ListView entity="task" path="/tasks" view={view} userId={userId} />
      <section aria-labelledby="tasks-count" className="surface-panel grid min-w-0 gap-3 rounded-lg p-5 transition-opacity duration-120 group-has-[[data-pending]]/live:opacity-60">
        <h2 id="tasks-count" tabIndex={-1} aria-live="polite" className="text-sm font-medium text-text-secondary tabular-nums">
          {t("tasks.count", { count: result.total })}
        </h2>
        {result.total === 0 ? (
          <EmptyState
            compact
            headingLevel={3}
            title={filtered ? t("tasks.noResults") : t("tasks.empty")}
            description={filtered ? undefined : t("tasks.emptyBody")}
            action={
              filtered && (
                <Link href={clearHref("/tasks", view.query)} className={buttonVariants({ variant: "secondary", className: "max-md:h-11" })}>
                  {t("tasks.clear")}
                </Link>
              )
            }
          />
        ) : (
          <SteadyList>
            <ViewTable
              entity="task"
              path="/tasks"
              query={view.query}
              fields={view.fields}
              columns={view.effective.columns}
              sort={view.effective.sort}
              baseSort={view.baseConfig.sort}
              rows={result.rows}
              name={(r) => (
                <div className="flex min-w-0 items-center gap-2">
                  <TaskCheckbox id={r.id} title={r.title} done={Boolean(r.doneAt)} />
                  <Link href={`/tasks/${r.id}`} className="block min-w-0 truncate font-medium underline-offset-4 hover:underline max-md:py-3">
                    {r.title}
                  </Link>
                </div>
              )}
              cells={{
                dueDate: (r) => <TaskDue task={r} today={today} />,
                assigneeId: (r) => r.assigneeName ?? t("tasks.unassigned"),
                record: (r) => {
                  const linked = taskRecord(r);
                  return (
                    linked && (
                      <Link href={linked.href} className="underline-offset-4 hover:text-foreground hover:underline">
                        {linked.name}
                      </Link>
                    )
                  );
                },
              }}
              edit={{ type: "task", countId: "tasks-count", extra: (r, unit) => (unit === "record" ? { currentLabel: taskRecord(r)?.name } : unit === "assigneeId" ? { currentLabel: r.assigneeName ?? undefined } : {}) }}
            />
          </SteadyList>
        )}
        <Pager path="/tasks" params={view.query} page={result.page} pages={result.pages} />
      </section>
    </>
  );
}
