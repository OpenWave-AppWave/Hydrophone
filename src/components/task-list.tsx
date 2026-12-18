import { cn } from "cn";
import { TriangleAlert } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { TaskCheckbox } from "@/components/task-checkbox";
import { fullName } from "@/lib/crm-input";
import type { TaskRow } from "@/lib/tasks";

/** A task's record as a link target and name, or null when it has none. */
export function taskRecord(r: TaskRow) {
  if (r.dealId) return { href: `/deals/${r.dealId}`, name: r.dealTitle ?? "" };
  if (r.personId) return { href: `/people/${r.personId}`, name: fullName({ firstName: r.personFirstName ?? "", lastName: r.personLastName }) };
  if (r.companyId) return { href: `/companies/${r.companyId}`, name: r.companyName ?? "" };
  return null;
}

/** The due day (and time); overdue reads in the warning tone with an icon and the word, so colour is not the only cue. */
export async function TaskDue({ task, today }: { task: Pick<TaskRow, "dueDate" | "dueTime" | "doneAt">; today: string }) {
  const [t, format] = await Promise.all([getTranslations("tasks"), getFormatter()]);
  if (!task.dueDate) return <span className="text-muted-foreground">{t("noDue")}</span>;
  const overdue = !task.doneAt && task.dueDate < today;
  const day = task.dueDate === today ? t("dueToday") : format.dateTime(new Date(`${task.dueDate}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
  return (
    <span className={cn("inline-flex items-center gap-1 tabular-nums", overdue ? "font-medium text-warning" : "text-text-secondary")}>
      {overdue && <TriangleAlert aria-hidden="true" className="size-3.5 shrink-0" />}
      {overdue && <span>{t("overdue")} ·</span>}
      <time dateTime={task.dueTime ? `${task.dueDate}T${task.dueTime.slice(0, 5)}` : task.dueDate}>
        {day}
        {task.dueTime && ` ${task.dueTime.slice(0, 5)}`}
      </time>
    </span>
  );
}

/** A compact list of tasks with checkboxes (home agenda, record pages). `record`: show each task's linked record. */
export function TaskList({ rows, today, record = true }: { rows: TaskRow[]; today: string; record?: boolean }) {
  return (
    <ul className="grid grid-cols-1 gap-1">
      {rows.map((r) => {
        const linked = record && taskRecord(r);
        return (
          <li key={r.id} className="flex min-h-10 items-start gap-3 rounded-md px-2 py-1.5 transition-colors duration-120 hover:bg-accent/70 max-md:min-h-11">
            <TaskCheckbox id={r.id} title={r.title} done={Boolean(r.doneAt)} />
            <div className="grid min-w-0 flex-1 grid-cols-1 gap-0.5">
              <Link href={`/tasks/${r.id}`} className="text-sm font-medium [overflow-wrap:anywhere] underline-offset-4 hover:underline">
                {r.title}
              </Link>
              <span className="flex flex-wrap items-center gap-x-2 text-xs">
                <TaskDue task={r} today={today} />
                {linked && (
                  <Link href={linked.href} className="max-w-64 min-w-0 truncate text-brand-ink underline-offset-4 hover:underline">
                    {linked.name}
                  </Link>
                )}
              </span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
