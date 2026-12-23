"use client";

import { Globe, LoaderCircle } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { Textarea } from "@/components/textarea";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import type { ResearchProposal } from "@/db/schema";
import { MAX, nip as nipInput } from "@/lib/crm-input";
import type { WebState } from "@/lib/research/apply";
import { runLong } from "@/lib/run-long";
import { dismissResearchAction, type ResearchOutcome } from "../actions";
import { SourceLinks, useSourceNames } from "../registry-facts";

type Latest = { id: string; status: string; error: string | null; domain: string; proposal: ResearchProposal | null; createdAt: number } | null;
type Problem = { error: string; owner?: { id: string; name: string } };
const TAP = "max-md:h-11";
// FR-010: the page refreshes itself while the web part runs, for at most 3 minutes.
const REFRESH_MS = 4_000;
const REFRESH_FOR_MS = 180_000;
const REASONS = ["no_sources", "web_off", "no_llm", "timeout", "worker", "no_zdr_endpoint", "invalid_key", "quota_exceeded", "invalid_output"];

/** "Research company" (or a NIP to start with), the latest web research run and its proposal (FR-010). */
export function ResearchActions({ companyId, hasNip, latest }: { companyId: string; hasNip: boolean; latest: Latest }) {
  const t = useTranslations();
  const toast = useToast();
  const router = useRouter();
  const sourceNames = useSourceNames();
  const [outcome, setOutcome] = useState<ResearchOutcome>();
  const [problem, setProblem] = useState<Problem>();
  const [nip, setNip] = useState("");
  const [stalled, setStalled] = useState(false);
  const [pending, startTransition] = useTransition();
  const running = latest?.status === "pending";

  useEffect(() => {
    if (!running) return;
    const until = latest.createdAt + REFRESH_FOR_MS;
    const timer = setInterval(() => {
      if (Date.now() < until) return router.refresh();
      clearInterval(timer);
      setStalled(true);
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [running, latest?.createdAt, router]);

  function research(withNip?: string) {
    setProblem(undefined);
    setOutcome(undefined);
    startTransition(async () => {
      const result = await runLong("researchCompany", withNip ? { companyId, nip: withNip } : { companyId });
      if (!result.ok) return setProblem({ error: result.error, owner: "owner" in result ? result.owner : undefined });
      setStalled(false);
      setOutcome(result);
      const r = result.registry;
      if (r && r.answered.length && !r.failed.length && r.found) toast({ title: t("companies.research.registryDone") });
      router.refresh();
    });
  }

  const registry = outcome?.registry;
  const web: WebState | undefined = outcome?.web;
  const link = "font-medium text-brand-ink underline-offset-4 hover:underline";
  return (
    <div className="grid gap-3">
      <Button type="button" pending={pending} disabled={running} onClick={() => research()} className={`justify-self-start ${TAP}`}>
        {t("companies.research.run")}
      </Button>
      {!hasNip && (
        <form
          method="post"
          noValidate
          className="grid gap-3 border-t border-border pt-3"
          onSubmit={(event) => {
            event.preventDefault();
            const local = nipInput.safeParse(nip);
            if (!local.success || !local.data) return setProblem({ error: "nip_invalid" });
            research(local.data);
          }}
        >
          <Field
            id="research-nip"
            label={t("companies.fields.nip")}
            help={t("companies.fields.nipHelp")}
            value={nip}
            onChange={(e) => setNip(e.target.value)}
            maxLength={MAX.nip}
            inputMode="numeric"
            autoComplete="off"
            error={problem && (problem.error === "nip_invalid" || problem.error === "nip_taken") ? t(`errors.${problem.error}`) : undefined}
            className={TAP}
          />
          <Button type="submit" variant="secondary" pending={pending} disabled={running} className={`justify-self-start ${TAP}`}>
            {t("companies.research.saveNip")}
          </Button>
        </form>
      )}
      {problem?.owner && (
        <Link href={`/companies/${problem.owner.id}`} className={`inline-flex items-center justify-self-start text-sm max-md:min-h-11 ${link}`}>
          {t("companies.registry.open", { name: problem.owner.name })}
        </Link>
      )}
      {problem && !["nip_invalid", "nip_taken"].includes(problem.error) && (
        <FormMessage error={problem.error === "changed" ? t("companies.research.nipChanged") : t(`errors.${problem.error as "generic"}`)} />
      )}
      {registry && (registry.limit || registry.failed.length > 0 || !registry.found) && (
        <p role="status" className="grid gap-0.5 text-sm text-text-secondary">
          {registry.limit && <span>{t("companies.research.limit")}</span>}
          {registry.failed.length > 0 && <span>{t("companies.research.registryFailed", { sources: sourceNames(registry.failed) })}</span>}
          {!registry.found && registry.answered.length > 0 && <span>{t("companies.research.notFound")}</span>}
        </p>
      )}
      {(web === "off" || web === "no_llm") && (
        <p role="status" className="text-sm text-text-secondary">
          {t(web === "off" ? "companies.research.off" : "companies.research.noLlm")}{" "}
          <Link href="/integrations" className={link}>
            {t(web === "off" ? "companies.research.offLink" : "companies.research.noLlmLink")}
          </Link>
        </p>
      )}
      {web === "limit" && <p role="status" className="text-sm text-text-secondary">{t("errors.paid_used_up")}</p>}
      {web === "no_website" && <p role="status" className="text-sm text-text-secondary">{t("companies.research.noWebsite")}</p>}
      {web === "pending" && !running && <p role="status" className="text-sm text-text-secondary">{t("errors.research_pending")}</p>}
      {latest && running && (
        <p role="status" className="flex items-center gap-2 text-sm text-text-secondary">
          <LoaderCircle aria-hidden className="size-4 shrink-0 animate-spin motion-reduce:animate-none" />
          {t(stalled ? "companies.research.stillReading" : "companies.research.reading", { domain: latest.domain })}
        </p>
      )}
      {latest?.status === "failed" && (
        <div className="grid gap-2">
          <p role="alert" className="text-sm text-destructive">
            {t("companies.research.failed", {
              domain: latest.domain,
              reason: t(`companies.research.reasons.${REASONS.includes(latest.error ?? "") ? (latest.error as "no_sources") : "other"}`, { code: latest.error ?? "" }),
            })}
          </p>
          <Button type="button" variant="secondary" pending={pending} onClick={() => research()} className={`justify-self-start ${TAP}`}>
            {t("companies.research.retry")}
          </Button>
        </div>
      )}
      {latest?.status === "proposed" && latest.proposal && <ProposalCard key={latest.id} id={latest.id} domain={latest.domain} proposal={latest.proposal} />}
    </div>
  );
}

/** The web research proposal (FR-009, FR-013): editable text, its pages, an optional NIP; Confirm or Dismiss. */
function ProposalCard({ id, domain, proposal }: { id: string; domain: string; proposal: ResearchProposal }) {
  const t = useTranslations();
  const toast = useToast();
  const router = useRouter();
  const [text, setText] = useState(proposal.description);
  const [includeNip, setIncludeNip] = useState(Boolean(proposal.nip));
  const [problem, setProblem] = useState<Problem>();
  const [pending, startTransition] = useTransition();
  const nipPage = proposal.sources.find((s) => s.id === proposal.nipSource);
  const finish = (title: string) => {
    toast({ title });
    router.refresh();
  };
  return (
    <div role="group" aria-labelledby={`proposal-${id}`} className="grid gap-3 rounded-md border border-border p-4">
      <div className="grid gap-0.5">
        <h3 id={`proposal-${id}`} className="text-sm font-medium">
          {t("companies.research.proposal")}
        </h3>
        <p className="text-xs text-text-secondary">{t("companies.research.proposalFrom", { domain })}</p>
      </div>
      <Textarea id={`proposal-text-${id}`} label={t("companies.research.description")} value={text} onChange={(e) => setText(e.target.value)} maxLength={MAX.description} rows={5} />
      <SourceLinks sources={proposal.sources} />
      {proposal.nip && (
        <div className="grid gap-1">
          <label className="flex items-start gap-3 text-sm max-md:min-h-11">
            <input type="checkbox" checked={includeNip} onChange={(e) => setIncludeNip(e.target.checked)} className="mt-0.5 size-4 shrink-0 cursor-pointer accent-[var(--brand-ink)] max-md:size-5" />
            {t("companies.research.includeNip", { nip: proposal.nip })}
          </label>
          {nipPage && (
            <a href={nipPage.url} target="_blank" rel="noopener noreferrer nofollow" className="ml-7 inline-flex items-center justify-self-start text-xs font-medium text-brand-ink underline-offset-4 hover:underline max-md:min-h-11">
              {t("companies.research.nipPage")}
              <span className="sr-only"> {t("companies.research.newTab")}</span>
            </a>
          )}
        </div>
      )}
      <p className="flex items-start gap-1.5 text-xs text-text-secondary">
        <Globe aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        {t("companies.research.zdrLong")}
      </p>
      {problem && <FormMessage error={problem.error === "changed" ? t("companies.research.changed") : t(`errors.${problem.error as "generic"}`)} />}
      {problem?.owner && (
        <Link href={`/companies/${problem.owner.id}`} className="inline-flex items-center justify-self-start text-sm font-medium text-brand-ink underline-offset-4 hover:underline max-md:min-h-11">
          {t("companies.registry.open", { name: problem.owner.name })}
        </Link>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          pending={pending}
          className={TAP}
          onClick={() =>
            startTransition(async () => {
              const result = await runLong("confirmResearch", { researchId: id, description: text, includeNip: includeNip && Boolean(proposal.nip) });
              if (!result.ok) return setProblem({ error: result.error, owner: "owner" in result ? result.owner : undefined });
              finish(t("companies.research.confirmed"));
            })
          }
        >
          {t("companies.research.confirm")}
        </Button>
        <Button
          type="button"
          variant="ghost"
          disabled={pending}
          className={TAP}
          onClick={() =>
            startTransition(async () => {
              const result = await dismissResearchAction(id);
              if (!result.ok) return setProblem({ error: result.error });
              finish(t("companies.research.dismissed"));
            })
          }
        >
          {t("companies.research.dismiss")}
        </Button>
      </div>
    </div>
  );
}
