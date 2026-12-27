"use client";

import { Check, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { ProposalRow, type ProposalStage, type RowState } from "@/components/proposals/proposal-row";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import type { OpenProposal } from "@/lib/connect/proposals";
import { confirmProposalAction, dismissProposalAction } from "./actions";
import { Decided, type Decision } from "./confirm-list";

const NO_FIELDS = { person: [], company: [], deal: [], task: [] };

/** One proposal of an AI client: every value can be corrected before it is confirmed. */
export function ProposalCard({ item, stages }: { item: Pick<OpenProposal, "id" | "gone" | "moved" | "version" | "proposal">; stages: ProposalStage[] }) {
  const t = useTranslations();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  // After an edit other people or companies may be alike.
  const [proposal, setProposal] = useState(item.proposal);
  const [state, setState] = useState<RowState>({ include: true, values: { ...proposal.payload.values }, target: proposal.targetId ?? "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failed, setFailed] = useState<string>();
  const [decision, setDecision] = useState<Decision>();

  const confirm = () =>
    startTransition(async () => {
      const result = await confirmProposalAction({ id: item.id, version: item.version, values: state.values, target: state.target });
      if (result.ok) {
        setDecision("confirmed");
        return toast({ title: t("confirm.done") });
      }
      if (result.error === "proposal_gone") setDecision("gone");
      if (result.error !== "invalid") return toast({ variant: "error", title: t(`errors.${result.error}`) });
      if (result.options) {
        const { options } = result;
        setProposal((p) => ({ ...p, candidates: options.length ? { target: { options, allowNew: true } } : null }));
        setState((s) => ({ ...s, target: "" }));
        if (!options.length) return toast({ variant: "error", title: t("confirm.nobodyAlike") });
      }
      setErrors(result.fields);
      setFailed(result.failed);
      toast({ variant: "error", title: t(result.failed ? "confirm.failed" : "voice.proposals.fixErrors") });
    });
  const dismiss = () =>
    startTransition(async () => {
      const result = await dismissProposalAction(item.id);
      setDecision(result.ok ? "dismissed" : "gone");
      toast(result.ok ? { title: t("confirm.dismissed") } : { variant: "error", title: t(`errors.${result.error}`) });
    });

  return (
    <>
      {item.gone ? (
        <p className="text-sm">
          <span className="font-medium">{t(`voice.proposals.kinds.${proposal.kind}`)}</span>. {t("confirm.gone")}
        </p>
      ) : (
        <>
          {item.moved && <p className="text-sm text-warning">{t("confirm.moved")}</p>}
          <fieldset disabled={Boolean(decision)} className="min-w-0">
            <ul>
              <ProposalRow alone p={proposal} state={state} onChange={setState} errors={errors} failed={failed} newRecords={[]} customFields={NO_FIELDS} stages={stages} />
            </ul>
          </fieldset>
        </>
      )}
      {decision ? (
        <Decided decision={decision} />
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {!item.gone && (
            <Button type="button" pending={pending} onClick={confirm} className="max-md:h-11">
              {!pending && <Check aria-hidden="true" />}
              {t("confirm.confirm")}
            </Button>
          )}
          <Button type="button" variant="ghost" disabled={pending} onClick={dismiss} className="max-md:h-11">
            <X aria-hidden="true" />
            {t("confirm.dismiss")}
          </Button>
        </div>
      )}
    </>
  );
}
