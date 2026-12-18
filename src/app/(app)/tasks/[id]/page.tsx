import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { z } from "zod";
import { DeleteRecord } from "@/components/delete-record";
import { PageHeader } from "@/components/page-header";
import { TaskCheckbox } from "@/components/task-checkbox";
import { TaskForm } from "@/components/task-form";
import { taskRecord } from "@/components/task-list";
import { activeFields, customFormValues } from "@/lib/custom-fields";
import { withoutQueryValues } from "@/lib/db";
import { requireMember } from "@/lib/session";
import { getTask } from "@/lib/tasks";
import { activeMembers } from "@/lib/team";
import { deleteTaskAction } from "../actions";

// One lookup per request for the title and the page; a malformed id is simply not found.
const load = cache(async (id: string) => (z.uuid().safeParse(id).success ? withoutQueryValues(getTask(id)) : null));

export async function generateMetadata({ params }: PageProps<"/tasks/[id]">): Promise<Metadata> {
  await requireMember();
  const found = await load((await params).id);
  return { title: found?.title ?? (await getTranslations("tasks"))("title") };
}

export default async function TaskPage({ params }: PageProps<"/tasks/[id]">) {
  await requireMember();
  const [found, members, fields, locale, t] = await Promise.all([load((await params).id), activeMembers(), activeFields("task"), getLocale(), getTranslations("tasks")]);
  if (!found) notFound();
  const custom = customFormValues(fields, found.custom, locale === "pl" ? "," : ".");
  const linked = taskRecord(found);
  // A deactivated assignee stays selectable on their own task, so saving other changes keeps them.
  const options = found.assigneeId && !members.some((m) => m.id === found.assigneeId) ? [...members, { id: found.assigneeId, name: found.assigneeName ?? "" }] : members;
  return (
    <div className="grid max-w-2xl gap-6">
      <PageHeader
        title={t("editTitle")}
        description={
          linked && (
            <Link href={linked.href} className="font-medium text-brand-ink underline-offset-4 hover:underline">
              {linked.name}
            </Link>
          )
        }
        actions={<DeleteRecord ns="tasks" name={found.title} action={deleteTaskAction.bind(null, found.id)} listHref="/tasks" />}
      />
      <section aria-label={t("editTitle")} className="glass-dense grid gap-4 rounded-lg p-5">
        <div className="flex items-center gap-3 text-sm">
          <TaskCheckbox id={found.id} title={found.title} done={Boolean(found.doneAt)} />
          <span>{found.doneAt ? t("filters.done") : t("filters.open")}</span>
        </div>
        <TaskForm taskId={found.id} initial={found} members={options} done="/tasks" custom={{ fields, values: custom }} />
      </section>
    </div>
  );
}
