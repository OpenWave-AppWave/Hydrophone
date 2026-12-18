"use client";

import { ArrowDown, ArrowUp, Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { Field } from "@/components/field";
import { NativeSelect } from "@/components/native-select";
import { useToast } from "@/components/toast";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { MAX } from "@/lib/crm-input";
import type { StageOption } from "@/lib/crm-constants";

type Result = { ok: boolean; error?: string };

/**
 * Add or rename a pipeline or stage: a small dialog with one name field. Errors (empty, too long, `name_taken`) show
 * under the field; success closes it with a toast.
 */
export function NameDialog({
  add,
  label,
  title,
  description,
  initial = "",
  submit,
  action,
  done,
}: {
  add?: boolean;
  label: string;
  title: string;
  description?: string;
  initial?: string;
  submit: string;
  action: (name: string) => Promise<Result>;
  /** The toast after saving, a `settings.pipelines` message given the saved name. */
  done: "created" | "renamed" | "stageAdded";
}) {
  const t = useTranslations();
  const toast = useToast();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const save = () =>
    startTransition(async () => {
      const result = await action(name);
      if (!result.ok) {
        setError(result.error ?? "generic");
        document.getElementById(`${id}-name`)?.focus();
        return;
      }
      setOpen(false);
      setName(initial);
      toast({ title: t(`settings.pipelines.${done}`, { name: name.trim() }) });
    });
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setName(initial);
        setError(null);
      }}
    >
      <AlertDialogTrigger asChild>
        {add ? (
          <Button type="button" className="max-md:h-11">
            <Plus aria-hidden="true" />
            {label}
          </Button>
        ) : (
          <Button type="button" variant="ghost" size="sm" className="max-md:h-11" aria-label={title}>
            {label}
          </Button>
        )}
      </AlertDialogTrigger>
      <AlertDialogContent>
        <form
          noValidate
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            // A closing dialog (its 200 ms exit animation) must not take a second submit of the old name.
            if (open) save();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{title}</AlertDialogTitle>
            {description && <AlertDialogDescription>{description}</AlertDialogDescription>}
          </AlertDialogHeader>
          <Field
            id={`${id}-name`}
            label={t("settings.pipelines.name")}
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={MAX.stageName}
            required
            autoComplete="off"
            error={error ? t(`errors.${error}`, { max: MAX.stageName }) : undefined}
            className="max-md:h-11"
          />
          <AlertDialogFooter>
            <AlertDialogCancel type="button" disabled={pending} className="max-md:h-11">
              {t("common.cancel")}
            </AlertDialogCancel>
            <Button type="submit" pending={pending} className="max-md:h-11">
              {submit}
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Move up / Move down (buttons, no drag: FR-016): sends the whole list in its new order. */
export function MoveButtons({ ids, index, name, action }: { ids: string[]; index: number; name: string; action: (ids: string[]) => Promise<Result> }) {
  const t = useTranslations();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const move = (by: -1 | 1) =>
    startTransition(async () => {
      const next = [...ids];
      [next[index], next[index + by]] = [next[index + by], next[index]];
      const result = await action(next);
      if (!result.ok) toast({ variant: "error", title: t(`errors.${result.error ?? "generic"}`) });
    });
  return (
    <>
      <Button type="button" variant="ghost" size="icon" className="max-md:size-11" disabled={index === 0 || pending} onClick={() => move(-1)} aria-label={t("settings.pipelines.moveUp", { name })}>
        <ArrowUp aria-hidden="true" />
      </Button>
      <Button type="button" variant="ghost" size="icon" className="max-md:size-11" disabled={index === ids.length - 1 || pending} onClick={() => move(1)} aria-label={t("settings.pipelines.moveDown", { name })}>
        <ArrowDown aria-hidden="true" />
      </Button>
    </>
  );
}

/**
 * A destructive step that may need a target for the deals it holds (FR-009, FR-010, FR-015): names how many deals
 * move, and enables the confirm button only once every required target is chosen.
 */
function MoveDialog({
  trigger,
  triggerLabel,
  title,
  body,
  help,
  confirm,
  disabledReason,
  needsTarget,
  ready,
  children,
  action,
  done,
}: {
  trigger: string;
  triggerLabel: string;
  title: string;
  body: string;
  help?: string;
  confirm: string;
  disabledReason?: string;
  needsTarget: boolean;
  ready: boolean;
  children?: React.ReactNode;
  action: () => Promise<Result>;
  done: string;
}) {
  const t = useTranslations();
  const toast = useToast();
  const router = useRouter();
  const id = useId();
  const [open, setOpen] = useState(false);
  // Deals arrived since the page loaded (`target_required`): ask for the target anyway, with fresh counts.
  const [stale, setStale] = useState(false);
  const required = needsTarget || stale;
  const [pending, startTransition] = useTransition();
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <span className="contents">
        <AlertDialogTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-destructive max-md:h-11"
            disabled={Boolean(disabledReason)}
            aria-label={triggerLabel}
            aria-describedby={disabledReason ? `${id}-why` : undefined}
          >
            {trigger}
          </Button>
        </AlertDialogTrigger>
        {disabledReason && (
          <span id={`${id}-why`} className="basis-full text-right text-xs text-muted-foreground">
            {disabledReason}
          </span>
        )}
      </span>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{body}</AlertDialogDescription>
        </AlertDialogHeader>
        {required && children}
        {required && help && <p className="text-xs text-muted-foreground">{help}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending} className="max-md:h-11">
            {t("common.cancel")}
          </AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            className="max-md:h-11"
            disabled={pending || (required && !ready)}
            onClick={(event) => {
              event.preventDefault();
              if (!open) return;
              startTransition(async () => {
                const result = await action();
                if (!result.ok) {
                  if (result.error === "target_required") {
                    setStale(true);
                    router.refresh();
                  }
                  return toast({ variant: "error", title: t(`errors.${result.error ?? "generic"}`) });
                }
                setOpen(false);
                toast({ title: done });
              });
            }}
          >
            {confirm}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function TargetSelect({ id, label, value, onChange, options }: { id: string; label: string; value: string; onChange: (value: string) => void; options: { id: string; name: string }[] }) {
  const t = useTranslations("settings.pipelines");
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <NativeSelect id={id} value={value} required onChange={(e) => onChange(e.target.value)} className="w-full max-md:h-11">
        <option value="">{t("choose")}</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </NativeSelect>
    </div>
  );
}

/** Delete an open stage; its deals move to a chosen active stage of the same pipeline (US5-1, US5-2). */
export function DeleteStageDialog({ stage, targets, action }: { stage: { name: string; deals: number }; targets: StageOption[]; action: (targetId: string) => Promise<Result> }) {
  const t = useTranslations("settings.pipelines");
  const id = useId();
  const [target, setTarget] = useState("");
  return (
    <MoveDialog
      trigger={t("delete")}
      triggerLabel={t("deleteNamed", { name: stage.name })}
      title={t("deleteTitle", { name: stage.name })}
      body={t("deleteBody", { count: stage.deals, name: stage.name })}
      help={t("deleteHelp")}
      confirm={t("deleteConfirm")}
      needsTarget={stage.deals > 0}
      ready={Boolean(target)}
      action={() => action(target)}
      done={t("deleted", { name: stage.name })}
    >
      <TargetSelect id={`${id}-target`} label={t("moveTo")} value={target} onChange={setTarget} options={targets} />
    </MoveDialog>
  );
}

/**
 * Archive a pipeline: its deals go to another active pipeline, open ones to a chosen open stage (US5-5). The only
 * active pipeline cannot be archived (`last_pipeline`).
 */
export function ArchivePipelineDialog({
  pipeline,
  targets,
  action,
}: {
  pipeline: { name: string; deals: number };
  targets: { id: string; name: string; stages: StageOption[] }[];
  action: (targetPipelineId: string, targetStageId: string) => Promise<Result>;
}) {
  const t = useTranslations();
  const id = useId();
  const [into, setInto] = useState("");
  const [stage, setStage] = useState("");
  const open = targets.find((p) => p.id === into)?.stages.filter((s) => s.kind === "open") ?? [];
  return (
    <MoveDialog
      trigger={t("settings.pipelines.archive")}
      triggerLabel={t("settings.pipelines.archiveNamed", { name: pipeline.name })}
      title={t("settings.pipelines.archiveTitle", { name: pipeline.name })}
      body={t("settings.pipelines.archiveBody", { count: pipeline.deals, name: pipeline.name })}
      help={t("settings.pipelines.archiveHelp")}
      confirm={t("settings.pipelines.archiveConfirm")}
      disabledReason={targets.length ? undefined : t("errors.last_pipeline")}
      needsTarget={pipeline.deals > 0}
      ready={Boolean(into && stage)}
      action={() => action(into, stage)}
      done={t("settings.pipelines.archived", { name: pipeline.name })}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <TargetSelect
          id={`${id}-pipeline`}
          label={t("settings.pipelines.targetPipeline")}
          value={into}
          onChange={(value) => {
            setInto(value);
            setStage("");
          }}
          options={targets}
        />
        <TargetSelect id={`${id}-stage`} label={t("settings.pipelines.targetStage")} value={stage} onChange={setStage} options={open} />
      </div>
    </MoveDialog>
  );
}
