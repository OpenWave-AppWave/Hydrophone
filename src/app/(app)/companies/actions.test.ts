import { beforeEach, describe, expect, it, vi } from "vitest";
import { confirmResearchAction, lookupNipAction, researchCompanyAction } from "./actions";

// The guards in front of the registries and the research job (SR-001): signed out, rate limit, input checks.
const mocks = vi.hoisted(() => ({
  requireMember: vi.fn(),
  lookupRegistries: vi.fn(),
  refreshRegistry: vi.fn(),
  startResearch: vi.fn(),
  confirmResearch: vi.fn(),
  nipOwner: vi.fn(),
  companyNip: vi.fn(),
  addNip: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireMember: mocks.requireMember }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next-intl/server", () => ({ getLocale: async () => "pl" }));
vi.mock("@/lib/research/settings", () => ({ gusKey: async () => null }));
vi.mock("@/lib/research/apply", () => ({ startResearch: mocks.startResearch, confirmResearch: mocks.confirmResearch, dismissResearch: vi.fn() }));
vi.mock("@/lib/registry/lookup", () => ({ lookupRegistries: mocks.lookupRegistries, refreshRegistry: mocks.refreshRegistry, openFacts: () => null, sealFacts: () => "sealed" }));
vi.mock("@/lib/companies", () => ({ nipOwner: mocks.nipOwner, companyNip: mocks.companyNip, addNip: mocks.addNip, nipTaken: vi.fn() }));

const COMPANY = "00000000-0000-4000-8000-000000000001";
let member = 0;

beforeEach(() => {
  vi.clearAllMocks();
  // A new member each test: the rate limit is per member.
  mocks.requireMember.mockResolvedValue({ user: { id: `member-${++member}` }, session: { id: "s" } });
  mocks.nipOwner.mockResolvedValue(undefined);
  mocks.lookupRegistries.mockResolvedValue({ facts: { legalName: "ACME" }, answered: ["vat"], failed: [], limit: false, found: true });
  mocks.refreshRegistry.mockResolvedValue({ facts: {}, answered: ["vat"], failed: [], limit: false, found: true });
  mocks.startResearch.mockResolvedValue("off");
  mocks.companyNip.mockResolvedValue("7251234561");
});

describe("company research actions", () => {
  it("signed out: the session check runs first and nothing is asked", async () => {
    mocks.requireMember.mockRejectedValue(new Error("NEXT_REDIRECT"));
    await expect(lookupNipAction({ nip: "7251234561" })).rejects.toThrow("NEXT_REDIRECT");
    await expect(researchCompanyAction({ companyId: COMPANY })).rejects.toThrow("NEXT_REDIRECT");
    await expect(confirmResearchAction({ researchId: COMPANY, description: "x", includeNip: false })).rejects.toThrow("NEXT_REDIRECT");
    expect(mocks.lookupRegistries).not.toHaveBeenCalled();
    expect(mocks.refreshRegistry).not.toHaveBeenCalled();
    expect(mocks.confirmResearch).not.toHaveBeenCalled();
  });

  it("an invalid NIP never reaches a registry", async () => {
    for (const nip of ["1234567890", "", "72512345", "<script>"]) expect(await lookupNipAction({ nip })).toEqual({ ok: false, error: "nip_invalid" });
    expect(await researchCompanyAction({ companyId: COMPANY, nip: "1234567890" })).toEqual({ ok: false, error: "nip_invalid" });
    expect(mocks.lookupRegistries).not.toHaveBeenCalled();
    expect(mocks.refreshRegistry).not.toHaveBeenCalled();
  });

  it("a NIP another company has is reported with that company before any registry call", async () => {
    mocks.nipOwner.mockResolvedValue({ id: COMPANY, name: "Acme" });
    expect(await lookupNipAction({ nip: "PL 725-123-45-61" })).toEqual({ ok: false, error: "nip_taken", owner: { id: COMPANY, name: "Acme" } });
    expect(mocks.nipOwner).toHaveBeenCalledWith("7251234561", undefined);
    expect(mocks.lookupRegistries).not.toHaveBeenCalled();
  });

  it("returns the facts with a sealed token; nothing found and no answer are codes", async () => {
    expect(await lookupNipAction({ nip: "7251234561" })).toMatchObject({ ok: true, facts: { legalName: "ACME" }, token: "sealed" });
    mocks.lookupRegistries.mockResolvedValueOnce({ facts: {}, answered: ["vat"], failed: [], limit: false, found: false });
    expect(await lookupNipAction({ nip: "7251234561" })).toMatchObject({ ok: false, error: "registry_not_found" });
    mocks.lookupRegistries.mockResolvedValueOnce({ facts: {}, answered: [], failed: ["vat"], limit: true, found: false });
    expect(await lookupNipAction({ nip: "7251234561" })).toMatchObject({ ok: false, error: "registry_limit" });
  });

  it("10 research calls a minute per member, shared by fetch and research", async () => {
    for (let i = 0; i < 5; i++) expect((await lookupNipAction({ nip: "7251234561" })).ok).toBe(true);
    for (let i = 0; i < 5; i++) expect((await researchCompanyAction({ companyId: COMPANY })).ok).toBe(true);
    expect(await lookupNipAction({ nip: "7251234561" })).toEqual({ ok: false, error: "rate_limited" });
    expect(await researchCompanyAction({ companyId: COMPANY })).toEqual({ ok: false, error: "rate_limited" });
    expect(mocks.lookupRegistries).toHaveBeenCalledTimes(5);
    expect(mocks.refreshRegistry).toHaveBeenCalledTimes(5);
  });

  it("research refreshes the registries of the company's NIP and reports the web state; a malformed id is not found", async () => {
    expect(await researchCompanyAction({ companyId: COMPANY })).toEqual({ ok: true, registry: { answered: ["vat"], failed: [], limit: false, found: true }, web: "off" });
    expect(mocks.refreshRegistry).toHaveBeenCalledWith(COMPANY, "7251234561", expect.any(Function));
    expect(mocks.startResearch).toHaveBeenCalledWith(COMPANY, `member-${member}`, "pl", expect.any(Function));
    expect(await researchCompanyAction({ companyId: "x' or 1=1" })).toEqual({ ok: false, error: "not_found" });
  });

  it("a NIP typed in the panel is refused when the company got one meanwhile; no registry is asked", async () => {
    mocks.companyNip.mockResolvedValue(null);
    mocks.addNip.mockResolvedValue(false);
    expect(await researchCompanyAction({ companyId: COMPANY, nip: "7251234561" })).toEqual({ ok: false, error: "changed" });
    expect(mocks.refreshRegistry).not.toHaveBeenCalled();
  });
});
