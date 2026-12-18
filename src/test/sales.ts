import { activePipelines } from "@/lib/pipelines";

export type Sales = { id: string; lead: string; qualified: string; proposal: string; negotiation: string; won: string; lost: string };

/** The seeded pipeline "Sprzedaż" (migration 0011) and its stage ids under the slugs the stages had before 008. */
export async function sales(): Promise<Sales> {
  const found = (await activePipelines()).find((p) => p.name === "Sprzedaż");
  if (!found) throw new Error("pipeline Sprzedaż missing");
  const id = (name: string) => found.stages.find((s) => s.name === name)!.id;
  return {
    id: found.id,
    lead: id("Lead"),
    qualified: id("Kwalifikacja"),
    proposal: id("Oferta"),
    negotiation: id("Negocjacje"),
    won: id("Wygrana"),
    lost: id("Przegrana"),
  };
}
