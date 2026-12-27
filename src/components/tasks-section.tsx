import { getTranslations } from "next-intl/server";
import { SteadyList } from "@/components/steady-list";
import { TaskForm } from "@/components/task-form";
import { TaskList } from "@/components/task-list";
import { withoutQueryValues } from "@/lib/db";
import { type TaskLink, tasksFor } from "@/lib/tasks";
import { activeMembers } from "@/lib/team";
import { warsawToday } from "@/lib/warsaw";

/** A person's, company's or deal's open tasks, with the form to add one linked to it (assigned to the member). */
export async function TasksSection({ link, memberId }: { link: TaskLink; memberId: string }) {
  const [rows, members, t] = await Promise.all([withoutQueryValues(tasksFor(link)), activeMembers(), getTranslations("tasks")]);
  const initial = { title: "", dueDate: null, dueTime: null, assigneeId: memberId, personId: null, companyId: null, dealId: null, ...link };
  return (
    <section aria-labelledby="tasks-title" className="surface-panel grid gap-3 rounded-lg p-5">
      <h2 id="tasks-title" className="flex items-baseline gap-2 text-base font-medium">
        {t("section")}
        <span className="text-sm font-normal text-text-secondary tabular-nums">{rows.length}</span>
      </h2>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("noTasks")}</p>
      ) : (
        <SteadyList>
          <TaskList rows={rows} today={warsawToday(new Date())} record={false} />
        </SteadyList>
      )}
      <TaskForm taskId={null} initial={initial} members={members} />
    </section>
  );
}
