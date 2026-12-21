import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { z } from "zod";
import { PageHeader } from "@/components/page-header";
import { TaskForm } from "@/components/task-form";
import { taskRecord } from "@/components/task-list";
import { activeFields, customFormValues } from "@/lib/custom-fields";
import { withoutQueryValues } from "@/lib/db";
import { requireMember } from "@/lib/session";
import { getTask } from "@/lib/tasks";
import { activeMembers } from "@/lib/team";

// One lookup per request for the title and the page; a malformed id is simply not found.
const load = cache(async (id: string) => (z.uuid().safeParse(id).success ? withoutQueryValues(getTask(id)) : null));

export async function generateMetadata({ params }: PageProps<"/tasks/[id]/edit">): Promise<Metadata> {
  await requireMember();
  const found = await load((await params).id);
  return { title: found?.title ?? (await getTranslations("tasks"))("title") };
}

/** 016 (FR-004): the whole task form, the second path next to the task page's inline fields. */
export default async function EditTaskPage({ params }: PageProps<"/tasks/[id]/edit">) {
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
      />
      <section aria-label={t("editTitle")} className="surface-panel grid gap-4 rounded-lg p-5">
        <TaskForm taskId={found.id} initial={found} members={options} done={`/tasks/${found.id}`} custom={{ fields, values: custom }} />
      </section>
    </div>
  );
}
