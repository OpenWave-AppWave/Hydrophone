import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { SteadyList } from "@/components/steady-list";
import { TaskForm } from "@/components/task-form";
import { TaskList } from "@/components/task-list";
import { buttonVariants } from "@/components/ui/button";
import { withoutQueryValues } from "@/lib/db";
import { requireMember } from "@/lib/session";
import { smtpStatus } from "@/lib/system-mail";
import { myAgenda } from "@/lib/tasks";
import { activeMembers } from "@/lib/team";
import { warsawToday } from "@/lib/warsaw";

/** The member's agenda: overdue, today and the next 7 days, with a quick add. */
export default async function HomePage() {
  const { user } = await requireMember();
  const now = new Date();
  const today = warsawToday(now);
  const [agenda, members, mail, t] = await Promise.all([withoutQueryValues(myAgenda(user.id, today)), activeMembers(), smtpStatus(), getTranslations("dashboard")]);
  // Every reset link goes through this server, so the team sees when it stops and, for a week, when it was changed.
  const mailStopped = mail?.trusted === false;
  const mailIsNew = mail && now.getTime() - mail.updatedAt.getTime() < 7 * 86_400_000;
  const groups = [
    { key: "overdue", rows: agenda.overdue },
    { key: "today", rows: agenda.today },
    { key: "next", rows: agenda.next },
  ] as const;
  const nothingToday = agenda.overdue.length + agenda.today.length === 0;
  return (
    <div className="grid w-full max-w-work grid-cols-1 gap-6">
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          <Link href="/tasks" className={buttonVariants({ variant: "secondary", className: "max-md:h-11" })}>
            {t("allTasks")}
          </Link>
        }
      />
      {(mailStopped || mailIsNew) && (
        <p className="flex items-baseline gap-2 text-sm">
          <span aria-hidden className={`size-1.5 shrink-0 -translate-y-0.5 ${mailStopped ? "bg-warning" : "bg-text-secondary"}`} />
          <Link href="/integrations#mail" className="min-w-0 underline-offset-4 [overflow-wrap:anywhere] hover:underline max-md:py-3">
            {mailStopped ? t("mail.unconfirmed") : t("mail.changed", { host: mail.host, name: mail.updatedBy ?? "—" })}
          </Link>
        </p>
      )}
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <SteadyList className="grid grid-cols-1 gap-4">
          {nothingToday && <EmptyState compact headingLevel={2} title={t("nothingTitle")} description={t("nothingBody")} className="surface-panel rounded-lg" />}
          {groups.map(
            ({ key, rows }) =>
              rows.length > 0 && (
                <section key={key} aria-labelledby={`agenda-${key}`} className="surface-panel grid grid-cols-1 gap-2 rounded-lg p-5">
                  <h2 id={`agenda-${key}`} className={key === "overdue" ? "flex items-baseline gap-2 text-base font-medium text-warning" : "flex items-baseline gap-2 text-base font-medium"}>
                    {t(key)}
                    <span className="text-sm font-normal text-text-secondary tabular-nums">{rows.length}</span>
                  </h2>
                  <TaskList rows={rows} today={today} />
                </section>
              ),
          )}
        </SteadyList>
        <section aria-labelledby="quick-add-title" className="surface-panel grid gap-3 rounded-lg p-5">
          <h2 id="quick-add-title" className="text-base font-medium">
            {t("quickAdd")}
          </h2>
          <TaskForm taskId={null} initial={{ title: "", dueDate: today, dueTime: null, assigneeId: user.id, personId: null, companyId: null, dealId: null }} members={members} />
        </section>
      </div>
    </div>
  );
}
