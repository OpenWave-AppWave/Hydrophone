"use client";

import { Check, RotateCw, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState, useTransition } from "react";
import { analyseAction } from "@/app/(app)/insights/actions";
import { confirmProposalsAction, dismissProposalsAction, rerunExtractionAction, undoProposalsAction } from "@/app/(app)/voice/proposals-actions";
import { ProposalRow, type ProposalStage, type ProposalView, type RecordOptions, type RowState, subject } from "@/components/proposals/proposal-row";
import { useToast } from "@/components/toast";
import type { CustomEntity, CustomFieldDef } from "@/lib/crm-constants";
import type { Passage } from "@/lib/insights/read";
import type { Subject } from "@/lib/queue";
import { Button } from "@/components/ui/button";

/**
 * "Proposed changes" of a voice note (constitution IV): nothing is written until the member confirms. Each proposal
 * can be unticked and edited; the Confirm bar sticks to the bottom of the screen on phones; Undo for 8 s afterwards.
 */
export function ProposalsPanel({
  noteId,
  version,
  proposals,
  suggestions,
  customFields,
  stages,
  analysis,
  passages,
}: {
  noteId: string;
  version: number;
  proposals: ProposalView[];
  // Offered without search (an analysis: only its record); otherwise the pickers search every record.
  suggestions?: RecordOptions;
  customFields: Record<CustomEntity, CustomFieldDef[]>;
  stages: ProposalStage[];
  // 012: the next steps of a deal's or person's analysis: "Suggest again" updates the analysis.
  analysis?: Subject;
  passages?: Record<string, Passage>;
}) {
  const t = useTranslations();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  // The same note's proposals can show twice (timeline and live panel): ids must stay unique per copy.
  const headingId = `proposals-${useId()}`;
  const [rows, setRows] = useState<Record<string, RowState>>(() =>
    Object.fromEntries(proposals.map((p) => [p.id, { include: p.status !== "failed", values: { ...p.payload.values }, target: p.targetId ?? "" }])),
  );
  const [errors, setErrors] = useState<Record<string, Record<string, string>>>({});
  const [failed, setFailed] = useState<Record<string, string>>(() => Object.fromEntries(proposals.filter((p) => p.status === "failed" && p.error).map((p) => [p.id, p.error!])));
  const count = proposals.filter((p) => rows[p.id].include).length;
  // New people and companies of this set, for the record pickers of the other proposals.
  const newRecords = proposals
    .filter((p) => (p.kind === "create_person" || p.kind === "create_company") && rows[p.id].include && (!p.candidates?.target || rows[p.id].target === "new"))
    .map((p) => ({ ref: `#${p.position}`, type: p.kind === "create_person" ? ("person" as const) : ("company" as const), label: subject(p, rows[p.id].values) }));

  const confirm = () =>
    startTransition(async () => {
      const items = proposals.map((p) => ({ id: p.id, include: rows[p.id].include, values: rows[p.id].values, choices: p.candidates?.target ? { target: rows[p.id].target } : {} }));
      const result = await confirmProposalsAction(noteId, version, items);
      if (result.ok) {
        const token = result.undo;
        toast({ title: t("voice.proposals.confirmed", { count: result.applied }), undo: () => undo(token) });
        return;
      }
      if (result.error === "invalid") {
        setErrors(result.fields);
        setFailed((current) => ({ ...current, ...result.failed }));
        if (Object.keys(result.failed).length) setRows((current) => ({ ...current, ...Object.fromEntries(Object.keys(result.failed).map((id) => [id, { ...current[id], include: false }])) }));
        toast({ variant: "error", title: t(Object.keys(result.failed).length ? "voice.proposals.someFailed" : "voice.proposals.fixErrors") });
        return;
      }
      toast({ variant: "error", title: analysis && result.error === "changed" ? t("insights.changed") : t(`errors.${result.error}`) });
    });

  async function undo(token: string) {
    const result = await undoProposalsAction(token);
    toast(result.ok ? { title: t("voice.proposals.undone") } : { variant: "error", title: t(`errors.${result.error}`) });
  }

  const other = (action: (id: string) => Promise<{ ok: true } | { ok: false; error: string }>, done: string) =>
    startTransition(async () => {
      const result = await action(noteId);
      toast(result.ok ? { title: t(done) } : { variant: "error", title: t(`errors.${result.error}`) });
    });

  return (
    <section aria-labelledby={headingId} className="grid grid-cols-1 gap-3 rounded-md border border-border bg-background/40 p-3">
      <div className="grid gap-0.5">
        <h3 id={headingId} className="text-sm font-medium">
          {t(analysis ? "insights.proposals" : "voice.proposals.title")}
        </h3>
        <p className="text-xs text-text-secondary">{t("voice.proposals.intro")}</p>
      </div>
      <ul className="grid grid-cols-1 gap-2">
        {proposals.map((p) => (
          <ProposalRow
            key={p.id}
            p={p}
            state={rows[p.id]}
            onChange={(next) => setRows((current) => ({ ...current, [p.id]: next }))}
            errors={errors[p.id]}
            failed={failed[p.id]}
            newRecords={newRecords.filter((n) => n.ref !== `#${p.position}`)}
            suggestions={suggestions}
            customFields={customFields}
            stages={stages}
            passages={passages}
          />
        ))}
      </ul>
      <div className="surface-float sticky bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-20 flex flex-wrap items-center gap-2 rounded-lg p-2 max-sm:flex-nowrap lg:bottom-3">
        <Button type="button" pending={pending} disabled={!count} onClick={confirm} className="max-sm:min-w-0 max-sm:flex-1 max-md:h-11">
          {!pending && <Check aria-hidden="true" />}
          <span className="truncate">{t("voice.proposals.confirm", { count })}</span>
        </Button>
        {/* On a phone the two secondary actions are icons, so Confirm keeps one line under the thumb. */}
        <Button type="button" variant="ghost" disabled={pending} onClick={() => other(dismissProposalsAction, "voice.proposals.dismissed")} className="max-md:h-11 max-sm:w-11">
          <X aria-hidden="true" />
          <span className="max-sm:sr-only">{t("voice.proposals.dismiss")}</span>
        </Button>
        <Button
          type="button"
          variant="ghost"
          disabled={pending}
          onClick={() => (analysis ? other(() => analyseAction(analysis), "insights.started") : other(rerunExtractionAction, "voice.proposals.rerunning"))}
          className="max-md:h-11 max-sm:w-11"
        >
          <RotateCw aria-hidden="true" />
          <span className="max-sm:sr-only">{t("voice.proposals.rerun")}</span>
        </Button>
      </div>
    </section>
  );
}
