import { z } from "zod";
import { readLimited } from "@/lib/read-limited";
import { website as websiteInput } from "@/lib/crm-input";

/**
 * The public registers (013, research.md §1–3): fixed hosts, 10 s per request, no redirects, answers of at most 2 MB
 * parsed with zod; only the listed fields are kept (no bank accounts, PESEL or representatives). Member input reaches
 * them only as a checksum-valid NIP, a 10-digit KRS or a 9/14-digit REGON (callers check). Errors leave as codes.
 */
const DEFAULT_BASES = {
  vat: "https://wykazpodatnikowvat.mf.gov.pl",
  krs: "https://api-krs.ms.gov.pl",
  gus: "https://wyszukiwarkaregon.stat.gov.pl/wsBIR/UslugaBIRzewnPubl.svc",
};
type Base = keyof typeof DEFAULT_BASES;

const TIMEOUT_MS = 10_000;
const MAX_ANSWER = 2 * 1024 * 1024;
// Column limits: longer registry values are cut.
export const CUT = { text: 500, requestId: 100 } as const;

export type RegistryErrorCode = "registry_unavailable" | "registry_limit" | "nip_invalid" | "invalid_key";
export class RegistryError extends Error {
  constructor(readonly code: RegistryErrorCode) {
    super(code);
  }
}

/**
 * Test hook (local compose only, the rule of `resolveBases` in ai/providers.ts): VAT_API_URL, KRS_API_URL and
 * GUS_API_URL replace the hosts only when all three are set and their host is exactly AI_TEST_HOST.
 */
export function registryBases(env: Record<string, string | undefined>): Record<Base, string> {
  const { AI_TEST_HOST: host, VAT_API_URL: vat, KRS_API_URL: krs, GUS_API_URL: gus } = env;
  if (!vat && !krs && !gus) return { ...DEFAULT_BASES };
  if (!host || !vat || !krs || !gus) throw new Error("AI_TEST_HOST, VAT_API_URL, KRS_API_URL and GUS_API_URL must be set together");
  if (/[.:]/.test(host)) throw new Error("AI_TEST_HOST must be a compose service name");
  for (const url of [vat, krs, gus]) if (new URL(url).hostname !== host) throw new Error("VAT_API_URL, KRS_API_URL and GUS_API_URL must point at AI_TEST_HOST");
  return { vat: vat.replace(/\/$/, ""), krs: krs.replace(/\/$/, ""), gus: gus.replace(/\/$/, "") };
}

let bases: Record<Base, string> | undefined;
export function registryBase(name: Base) {
  bases ??= registryBases(process.env);
  return bases[name];
}

/** One request; any answer status comes back (callers map it), a network failure or oversize answer is `registry_unavailable`. */
export async function registryFetch(url: string, init: { method?: "POST"; headers?: Record<string, string>; body?: string } = {}) {
  let response: Response;
  let bytes: Buffer | null;
  try {
    response = await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
    bytes = await readLimited(response, MAX_ANSWER);
  } catch {
    throw new RegistryError("registry_unavailable");
  }
  if (!bytes) throw new RegistryError("registry_unavailable");
  return { status: response.status, text: bytes.toString("utf8") };
}

const json = (text: string) => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
};
export const cut = (value: string | null | undefined, max: number = CUT.text) => value?.trim().slice(0, max) || null;
const digits = (value: string | null | undefined, pattern: RegExp) => (value && pattern.test(value) ? value : null);
export const REGON = /^(\d{9}|\d{14})$/;
export const KRS = /^\d{10}$/;

const VAT_STATUS = { Czynny: "active", Zwolniony: "exempt", Niezarejestrowany: "not_registered" } as const;
const text = z.string().nullish();
const vatAnswer = z.object({
  result: z.object({
    subject: z
      .object({ name: text, statusVat: z.enum(["Czynny", "Zwolniony", "Niezarejestrowany"]).nullish(), regon: text, krs: text, residenceAddress: text, workingAddress: text })
      .nullable(),
    requestId: text,
  }),
});
const vatError = z.object({ code: z.string().nullish(), message: z.string().nullish() });

export type VatFacts = {
  found: boolean;
  legalName: string | null;
  vatStatus: "active" | "exempt" | "not_registered" | "not_found";
  regon: string | null;
  krs: string | null;
  address: string | null;
  requestId: string | null;
};

/** The VAT list ("Biała lista") entry of a NIP on `date` (YYYY-MM-DD); `found: false` when the list has no such subject. */
export async function vatLookup(nip: string, date: string): Promise<VatFacts> {
  const { status, text: body } = await registryFetch(`${registryBase("vat")}/api/search/nip/${nip}?date=${date}`);
  const value = json(body);
  if (status === 200) {
    const parsed = vatAnswer.safeParse(value);
    if (!parsed.success) throw new RegistryError("registry_unavailable");
    const { subject, requestId } = parsed.data.result;
    if (!subject) return { found: false, legalName: null, vatStatus: "not_found", regon: null, krs: null, address: null, requestId: cut(requestId, CUT.requestId) };
    return {
      found: true,
      legalName: cut(subject.name),
      vatStatus: subject.statusVat ? VAT_STATUS[subject.statusVat] : "not_found",
      regon: digits(subject.regon, REGON),
      krs: digits(subject.krs, KRS),
      // The seat for legal entities, the place of business for natural persons.
      address: cut(subject.residenceAddress ?? subject.workingAddress),
      requestId: cut(requestId, CUT.requestId),
    };
  }
  // T001: WL-191 (HTTP 429) is the daily limit; WL-112…115 a refused NIP; WL-195/196 (database update) and 5xx: later.
  const error = vatError.safeParse(value);
  const code = error.success ? (error.data.code ?? "") : "";
  if (status === 429 || code === "WL-191" || (error.success && /limit/i.test(error.data.message ?? ""))) throw new RegistryError("registry_limit");
  if (/^WL-11[2-5]$/.test(code)) throw new RegistryError("nip_invalid");
  throw new RegistryError("registry_unavailable");
}

const krsAnswer = z.object({
  odpis: z.object({
    dane: z.object({
      dzial1: z.object({
        danePodmiotu: z.object({ formaPrawna: text, nazwa: text }).nullish(),
        siedzibaIAdres: z
          .object({
            adres: z.object({ ulica: text, nrDomu: text, nrLokalu: text, kodPocztowy: text, miejscowosc: text }).nullish(),
            adresStronyInternetowej: text,
          })
          .nullish(),
      }),
      dzial3: z
        .object({
          przedmiotDzialalnosci: z
            .object({
              // Only the first one is used, so only that one is checked.
              przedmiotPrzewazajacejDzialalnosci: z.preprocess((list) => (Array.isArray(list) ? list.slice(0, 1) : list), z.array(z.object({ opis: text, kodDzial: text, kodKlasa: text, kodPodklasa: text })).nullish()),
            })
            .nullish(),
        })
        .nullish(),
    }),
  }),
});

export type KrsFacts = { register: "P" | "S"; legalName: string | null; legalForm: string | null; address: string | null; pkd: string | null; website: string | null };

/** "WWW.ACME.PL" as a stored website ("https://www.acme.pl"), or null when it is not an http(s) address. */
export function registryWebsite(value: string | null | undefined) {
  const parsed = websiteInput.safeParse((value ?? "").trim().toLowerCase());
  return parsed.success ? parsed.data : null;
}

/** "62.01.Z Działalność…" from the code parts and the description. */
export const pkdLabel = (code: string | null, name: string | null | undefined) => cut([code, name?.trim()].filter(Boolean).join(" ") || null);

/**
 * The current KRS extract: the entrepreneurs register (`P`), then associations and foundations (`S`) on 404; null when
 * neither knows the number.
 */
export async function krsLookup(krs: string): Promise<KrsFacts | null> {
  for (const register of ["P", "S"] as const) {
    const { status, text: body } = await registryFetch(`${registryBase("krs")}/api/krs/OdpisAktualny/${krs}?rejestr=${register}&format=json`);
    if (status === 404) continue;
    const parsed = status === 200 ? krsAnswer.safeParse(json(body)) : undefined;
    if (!parsed?.success) throw new RegistryError("registry_unavailable");
    const { dzial1, dzial3 } = parsed.data.odpis.dane;
    const a = dzial1.siedzibaIAdres?.adres;
    const main = dzial3?.przedmiotDzialalnosci?.przedmiotPrzewazajacejDzialalnosci?.[0];
    const code = main && [main.kodDzial, main.kodKlasa, main.kodPodklasa].filter(Boolean).join(".");
    return {
      register,
      legalName: cut(dzial1.danePodmiotu?.nazwa),
      legalForm: cut(dzial1.danePodmiotu?.formaPrawna),
      address: a ? formatAddress({ street: a.ulica, house: a.nrDomu, flat: a.nrLokalu, postcode: a.kodPocztowy, city: a.miejscowosc }) : null,
      pkd: main ? pkdLabel(code || null, main.opis) : null,
      website: registryWebsite(dzial1.siedzibaIAdres?.adresStronyInternetowej),
    };
  }
  return null;
}

/** The VAT list's form: "DOMINIKAŃSKA 19C/2, 02-738 WARSZAWA"; a village without streets: "KOZY 12, 43-340 KOZY". */
export function formatAddress(a: { street?: string | null; house?: string | null; flat?: string | null; postcode?: string | null; city?: string | null }) {
  const number = [a.house, a.flat].filter(Boolean).join("/");
  const line = [a.street || a.city, number].filter(Boolean).join(" ");
  // GUS writes postcodes without the dash.
  const postcode = a.postcode?.replace(/^(\d\d)(\d{3})$/, "$1-$2");
  return cut([line, [postcode, a.city].filter(Boolean).join(" ")].filter(Boolean).join(", ") || null);
}
