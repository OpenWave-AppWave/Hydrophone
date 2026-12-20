import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { z } from "zod";
import { changeGroups, changeRenderer } from "@/components/change-entries";
import { CrmField } from "@/components/crm-field";
import { DeleteRecord } from "@/components/delete-record";
import { EmptyState } from "@/components/empty-state";
import { InlineDetails, inlineKit } from "@/components/inline-details";
import { PageHeader } from "@/components/page-header";
import { TaskCheckbox } from "@/components/task-checkbox";
import { TaskDue, taskRecord } from "@/components/task-list";
import { buttonVariants } from "@/components/ui/button";
import { withoutQueryValues } from "@/lib/db";
import { voiceChangesFor } from "@/lib/extraction/read";
import { requireMember } from "@/lib/session";
import { getTask } from "@/lib/tasks";
import { warsawToday } from "@/lib/warsaw";
import { deleteTaskAction } from "../actions";

// One lookup per request for the title and the page; a malformed id is simply not found.
const load = cache(async (id: string) => (z.uuid().safeParse(id).success ? withoutQueryValues(getTask(id)) : null));

export async function generateMetadata({ params }: PageProps<"/tasks/[id]">): Promise<Metadata> {
  await requireMember();
  const found = await load((await params).id);
  return { title: found?.title ?? (await getTranslations("tasks"))("title") };
}

/** 016 (FR-004, FR-020): the task as a record page: inline fields, the done checkbox and its History. */
export default async function TaskPage({ params }: PageProps<"/tasks/[id]">) {
  await requireMember();
  const [found, t, format] = await Promise.all([load((await params).id), getTranslations(), getFormatter()]);
  if (!found) notFound();
  const [{ props }, changes] = await Promise.all([inlineKit("task"), withoutQueryValues(voiceChangesFor(found.id))]);
  const change = await changeRenderer("task", found.id, changes);
  const linked = taskRecord(found);
  const editHref = `/tasks/${found.id}/edit`;
  const now = new Date();
  return (
    <div className="grid max-w-2xl gap-6">
      <PageHeader
        title={
          <span className="[overflow-wrap:anywhere]">
            <CrmField key={`task:${found.id}:title`} {...props(found, "title", found.title, { editHref })!} />
          </span>
        }
        description={
          linked && (
            <Link href={linked.href} className="font-medium text-brand-ink underline-offset-4 hover:underline">
              {linked.name}
            </Link>
          )
        }
        actions={
          <>
            <DeleteRecord ns="tasks" name={found.title} action={deleteTaskAction.bind(null, found.id)} listHref="/tasks" />
            <Link href={editHref} className={buttonVariants({ variant: "secondary", className: "max-md:h-11" })}>
              {t("tasks.editTitle")}
            </Link>
          </>
        }
      />
      <InlineDetails
        type="task"
        row={found}
        title={t("tasks.details")}
        editHref={editHref}
        items={[
          { field: "due", display: <TaskDue task={found} today={warsawToday(now)} /> },
          { field: "assigneeId", display: found.assigneeName, extra: { currentLabel: found.assigneeName ?? undefined } },
          {
            field: "record",
            display: linked && (
              <Link href={linked.href} className="font-medium text-brand-ink underline-offset-4 hover:underline">
                {linked.name}
              </Link>
            ),
            extra: { currentLabel: linked?.name },
          },
        ]}
      >
        <div className="flex items-center gap-3 text-sm">
          <TaskCheckbox id={found.id} title={found.title} done={Boolean(found.doneAt)} />
          <span>{found.doneAt ? t("tasks.filters.done") : t("tasks.filters.open")}</span>
        </div>
      </InlineDetails>
      <section aria-labelledby="task-history-title" className="glass-dense grid gap-3 rounded-lg p-5">
        <h2 id="task-history-title" className="text-base font-semibold">
          {t("tasks.history")}
        </h2>
        {changes.length === 0 ? (
          <EmptyState compact headingLevel={3} title={t("tasks.historyEmpty")} />
        ) : (
          <ol className="grid gap-3">
            {changeGroups(changes).map((entry) => {
              const full = format.dateTime(entry.createdAt, { dateStyle: "medium", timeStyle: "short" });
              return change(
                entry,
                <time dateTime={entry.createdAt.toISOString()} title={full} className="text-xs text-muted-foreground tabular-nums">
                  {format.relativeTime(entry.createdAt, now)}
                </time>,
              );
            })}
          </ol>
        )}
      </section>
    </div>
  );
}
