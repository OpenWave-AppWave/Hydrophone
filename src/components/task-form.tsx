"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { type TaskFormState, saveTaskAction } from "@/app/(app)/tasks/actions";
import { CustomFields } from "@/components/custom-fields";
import { DateField } from "@/components/date-field";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import type { CustomFieldDef } from "@/lib/crm-constants";
import { MAX } from "@/lib/crm-input";
import { Select } from "@/components/ui/select";

export type TaskValues = { title: string; dueDate: string | null; dueTime: string | null; assigneeId: string | null; personId: string | null; companyId: string | null; dealId: string | null; updatedAt?: Date };

/**
 * Adds a task (`taskId` null: the form clears for the next one) or saves one (then back to `done`). The linked record
 * travels in hidden fields: a record page links its tasks to itself. `custom`: the custom fields with their form values;
 * quick-add forms without it leave custom values alone.
 */
export function TaskForm({
  taskId,
  initial,
  members,
  done,
  custom,
}: {
  taskId: string | null;
  initial: TaskValues;
  members: { id: string; name: string }[];
  done?: string;
  custom?: { fields: CustomFieldDef[]; values: Record<string, string> };
}) {
  const t = useTranslations();
  const toast = useToast();
  const router = useRouter();
  const [state, setState] = useState<TaskFormState>({});
  const [pending, startTransition] = useTransition();
  const error = (field: string) => (state.errors?.[field] && t(`errors.${state.errors[field]}`, { max: MAX.task })) || undefined;
  const assigneeError = error("assigneeId");
  return (
    <form
      method="post"
      noValidate
      // Sized by its panel, not the window: the home page puts it in a narrow column.
      className="@container grid gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const data = new FormData(form);
        startTransition(async () => {
          const result = await saveTaskAction(taskId, data);
          setState(result);
          if (result.errors) document.getElementById(`task-${Object.keys(result.errors)[0]}`)?.focus();
          if (!result.ok) return;
          toast({ title: t(taskId ? "tasks.saved" : "tasks.added") });
          if (done) router.push(done);
          else {
            form.reset();
            document.getElementById("task-title")?.focus();
          }
        });
      }}
    >
      {/* As it was loaded: saving refuses if someone changed the record meanwhile. */}
      <input type="hidden" name="version" value={initial.updatedAt?.toISOString() ?? ""} />
      {(["personId", "companyId", "dealId"] as const).map((key) => (
        <input key={key} type="hidden" name={key} value={initial[key] ?? ""} />
      ))}
      <Field id="task-title" name="title" label={t("tasks.fields.title")} defaultValue={initial.title} maxLength={MAX.task} required autoComplete="off" error={error("title")} className="max-md:h-11" />
      <div className="grid grid-cols-2 gap-3 @lg:grid-cols-[10rem_7.5rem_minmax(0,14rem)]">
        <DateField id="task-dueDate" name="dueDate" label={t("tasks.fields.dueDate")} defaultValue={initial.dueDate ?? ""} error={error("dueDate") || undefined} />
        <DateField id="task-dueTime" name="dueTime" mode="time" label={t("tasks.fields.dueTime")} defaultValue={initial.dueTime?.slice(0, 5) ?? ""} error={error("dueTime") || undefined} />
        <div className="col-span-2 grid content-start gap-1.5 @lg:col-span-1">
          <Label htmlFor="task-assigneeId">{t("tasks.fields.assignee")}</Label>
          <Select
            id="task-assigneeId"
            name="assigneeId"
            defaultValue={initial.assigneeId ?? ""}
            invalid={Boolean(assigneeError)}
            aria-describedby={assigneeError ? "task-assigneeId-error" : undefined}
            options={[{ value: "", label: t("tasks.unassigned") }, ...members.map((m) => ({ value: m.id, label: m.name }))]}
            className="w-full max-md:h-11"
          />
          {assigneeError && (
            <p id="task-assigneeId-error" className="text-xs text-destructive">
              {assigneeError}
            </p>
          )}
        </div>
      </div>
      {custom && (
        <>
          <input type="hidden" name="customFields" value="1" />
          <CustomFields prefix="task" fields={custom.fields} values={custom.values} errors={state.errors} />
        </>
      )}
      {state.error && <FormMessage error={t(`errors.${state.error}`)} />}
      <Button type="submit" pending={pending} className="justify-self-start max-md:h-11">
        {taskId ? t("tasks.save") : pending ? t("tasks.adding") : t("tasks.add")}
      </Button>
    </form>
  );
}
