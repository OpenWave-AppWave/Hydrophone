import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { Pager } from "@/components/list-search";
import { LiveFilterForm } from "@/components/live-filter-form";
import { NativeSelect } from "@/components/native-select";
import { PageHeader } from "@/components/page-header";
import { TaskCheckbox } from "@/components/task-checkbox";
import { TaskForm } from "@/components/task-form";
import { TaskDue, taskRecord } from "@/components/task-list";
import { buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { listParams } from "@/lib/crm-input";
import { activeFields } from "@/lib/custom-fields";
import { withoutQueryValues } from "@/lib/db";
import { requireMember } from "@/lib/session";
import { DUE_WINDOWS, listTasks } from "@/lib/tasks";
import { activeMembers } from "@/lib/team";
import { warsawToday } from "@/lib/warsaw";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("tasks"))("title") };
}

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";

/** Mine and open by default; `?assignee=anyone`, `?status=done`, `?due=overdue|today|week`. */
export default async function TasksPage({ searchParams }: PageProps<"/tasks">) {
  const { user } = await requireMember();
  const params = await searchParams;
  const anyone = one(params.assignee) === "anyone";
  const done = one(params.status) === "done";
  const due = DUE_WINDOWS.find((d) => d !== "any" && d === one(params.due)) ?? "any";
  const { page } = listParams(params);
  const today = warsawToday(new Date());
  const [result, members, fields, t] = await Promise.all([
    withoutQueryValues(listTasks({ assigneeId: anyone ? undefined : user.id, done, due, today, page })),
    activeMembers(),
    activeFields("task"),
    getTranslations(),
  ]);
  const filtered = anyone || done || due !== "any";
  const filter = (name: string, label: string, value: string, options: [string, string][]) => (
    <div className="grid gap-1.5">
      <Label htmlFor={`tasks-${name}`}>{label}</Label>
      <NativeSelect id={`tasks-${name}`} name={name} defaultValue={value} className="w-40 max-md:h-11">
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </NativeSelect>
    </div>
  );

  return (
    <div className="group/live grid gap-6">
      <PageHeader title={t("tasks.title")} description={t("pageHeader.tasks")} />
      <section aria-labelledby="add-task-title" className="glass-dense grid gap-3 rounded-lg p-5">
        <h2 id="add-task-title" className="text-base font-semibold">
          {t("tasks.add")}
        </h2>
        <TaskForm
          taskId={null}
          initial={{ title: "", dueDate: null, dueTime: null, assigneeId: user.id, personId: null, companyId: null, dealId: null }}
          members={members}
          custom={{ fields, values: {} }}
        />
      </section>
      <LiveFilterForm aria-label={t("tasks.title")} className="flex flex-wrap items-end gap-3">
        {filter("assignee", t("tasks.filters.assignee"), anyone ? "anyone" : "", [
          ["", t("tasks.filters.me")],
          ["anyone", t("tasks.filters.anyone")],
        ])}
        {filter("status", t("tasks.filters.status"), done ? "done" : "", [
          ["", t("tasks.filters.open")],
          ["done", t("tasks.filters.done")],
        ])}
        {filter("due", t("tasks.filters.due"), due === "any" ? "" : due, [
          ["", t("tasks.filters.any")],
          ["overdue", t("tasks.filters.overdue")],
          ["today", t("tasks.filters.today")],
          ["week", t("tasks.filters.week")],
        ])}
      </LiveFilterForm>
      <section aria-labelledby="tasks-count" className="glass-dense grid gap-3 rounded-lg p-5 transition-opacity duration-120 group-has-[[data-pending]]/live:opacity-60">
        <h2 id="tasks-count" aria-live="polite" className="text-sm font-medium text-text-secondary tabular-nums">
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
                <Link href="/tasks" className={buttonVariants({ variant: "secondary", className: "max-md:h-11" })}>
                  {t("tasks.clear")}
                </Link>
              )
            }
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-10">
                  <span className="sr-only">{t("tasks.columns.done")}</span>
                </TableHead>
                <TableHead>{t("tasks.columns.title")}</TableHead>
                <TableHead className="max-sm:hidden">{t("tasks.columns.due")}</TableHead>
                <TableHead className="max-lg:hidden">{t("tasks.columns.assignee")}</TableHead>
                <TableHead className="max-md:hidden">{t("tasks.columns.record")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {result.rows.map((r) => {
                const linked = taskRecord(r);
                return (
                  <TableRow key={r.id}>
                    <TableCell className="pl-3">
                      <TaskCheckbox id={r.id} title={r.title} done={Boolean(r.doneAt)} />
                    </TableCell>
                    <TableCell className="max-w-44 sm:max-w-80">
                      <Link href={`/tasks/${r.id}`} className="block truncate font-medium underline-offset-4 hover:underline max-md:py-3">
                        {r.title}
                      </Link>
                      <div className="text-xs sm:hidden">
                        <TaskDue task={r} today={today} />
                      </div>
                    </TableCell>
                    <TableCell className="text-sm whitespace-nowrap max-sm:hidden">
                      <TaskDue task={r} today={today} />
                    </TableCell>
                    <TableCell className="max-w-40 truncate text-text-secondary max-lg:hidden">{r.assigneeName ?? t("tasks.unassigned")}</TableCell>
                    <TableCell className="max-w-48 truncate max-md:hidden">
                      {linked && (
                        <Link href={linked.href} className="text-text-secondary underline-offset-4 hover:text-foreground hover:underline">
                          {linked.name}
                        </Link>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
        <Pager path="/tasks" params={{ ...(anyone && { assignee: "anyone" }), ...(done && { status: "done" }), ...(due !== "any" && { due }) }} page={result.page} pages={result.pages} />
      </section>
    </div>
  );
}
