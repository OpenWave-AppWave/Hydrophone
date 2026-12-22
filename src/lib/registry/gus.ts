import { cut, formatAddress, KRS, pkdLabel, REGON, RegistryError, registryBase, registryFetch, registryWebsite } from "@/lib/registry/clients";

/**
 * GUS REGON BIR 1.2 (research.md §3): SOAP 1.2 with MTOM answers. Log in with the key (the session id goes in the `sid`
 * header), search by NIP, read the full report and the PKD report of the entity's type, log out. The results are
 * escaped flat XML.
 * shortcut: flat <dane> XML only, read with a regex reader; use an XML parser if GUS nests elements.
 */
const NS = "http://CIS/BIR/PUBL/2014/07";
const ACTION = `${NS}/IUslugaBIRzewnPubl`;

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };
export const unescapeXml = (text: string) =>
  text.replace(/&(#x[\da-f]+|#\d+|lt|gt|quot|apos|amp);/gi, (whole, e: string) => {
    if (e[0] !== "#") return ENTITIES[e.toLowerCase()];
    const hex = e[1].toLowerCase() === "x";
    const code = Number.parseInt(e.slice(hex ? 2 : 1), hex ? 16 : 10);
    // Past Unicode (fromCodePoint would throw): left as written, so a malformed answer never throws.
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
const escapeXml = (text: string) => text.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The `…Result` text of a SOAP answer, taken from its MTOM multipart body, unescaped once. */
export function soapResult(body: string, operation: string): string | null {
  // Opening tags by pattern, what follows by position: a pattern over both is tried again from every opening tag.
  const from = body.search(/<(?:\w+:)?Envelope[\s>]/);
  const to = body.lastIndexOf("Envelope>");
  if (from < 0 || to <= from) return null;
  const envelope = body.slice(from, to);
  const open = new RegExp(`<(?:\\w+:)?${operation}Result(?:\\s[^<>]*)?/?>`).exec(envelope);
  if (!open) return null;
  if (open[0].endsWith("/>")) return "";
  const rest = envelope.slice(open.index + open[0].length);
  const close = rest.search(new RegExp(`</(?:\\w+:)?${operation}Result>`));
  return close < 0 ? null : unescapeXml(rest.slice(0, close));
}

/** Each `<dane>` element of a report as its flat child elements (entities decoded). */
export function readDane(xml: string): Record<string, string>[] {
  const parts = xml.split("<dane>").slice(1).flatMap((part) => (part.includes("</dane>") ? [part.slice(0, part.indexOf("</dane>"))] : []));
  return parts.map((inner) =>
    Object.fromEntries([...inner.matchAll(/<(\w+)>([^<]*)<\/\1>/g)].map(([, name, value]) => [name, unescapeXml(value).trim()])),
  );
}

async function call(operation: string, inner: string, sid?: string) {
  const url = registryBase("gus");
  const body = `<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope" xmlns:ns="${NS}" xmlns:dat="${NS}/DataContract"><soap:Header xmlns:wsa="http://www.w3.org/2005/08/addressing"><wsa:To>${escapeXml(url)}</wsa:To><wsa:Action>${ACTION}/${operation}</wsa:Action></soap:Header><soap:Body><ns:${operation}>${inner}</ns:${operation}></soap:Body></soap:Envelope>`;
  const headers: Record<string, string> = { "Content-Type": "application/soap+xml; charset=utf-8" };
  if (sid) headers.sid = sid;
  const { status, text } = await registryFetch(url, { method: "POST", headers, body });
  const result = status === 200 ? soapResult(text, operation) : null;
  if (result === null) throw new RegistryError("registry_unavailable");
  return result;
}

/** A session id; a refused key gets an empty one (`invalid_key`). */
async function logIn(key: string) {
  const sid = (await call("Zaloguj", `<ns:pKluczUzytkownika>${escapeXml(key)}</ns:pKluczUzytkownika>`)).trim();
  if (!/^\w{1,100}$/.test(sid)) throw new RegistryError("invalid_key");
  return sid;
}

async function logOut(sid: string) {
  await call("Wyloguj", `<ns:pIdentyfikatorSesji>${sid}</ns:pIdentyfikatorSesji>`, sid).catch(() => undefined);
}

/** For saving the key in Integrations: a login (then logout) that GUS accepts. */
export async function checkGusKey(key: string) {
  await logOut(await logIn(key));
}

export type GusFacts = { type: "P" | "F"; regon: string | null; legalName: string | null; krs: string | null; legalForm: string | null; address: string | null; pkd: string | null; website: string | null };

/** "6201Z" as "62.01.Z". */
const pkdCode = (code: string | undefined) => code?.replace(/^(\d\d)(\d\d)([A-Z])$/, "$1.$2.$3") || null;

/** The entity a NIP belongs to; null when GUS has none (`ErrorCode` 4 or no REGON). */
export async function gusLookup(key: string, nip: string): Promise<GusFacts | null> {
  const sid = await logIn(key);
  try {
    const [found] = readDane(await call("DaneSzukajPodmioty", `<ns:pParametryWyszukiwania><dat:Nip>${nip}</dat:Nip></ns:pParametryWyszukiwania>`, sid));
    if (!found || found.ErrorCode || !REGON.test(found.Regon ?? "")) return null;
    // Legal entities (P) and CEIDG sole traders (F, silo 1) have full reports; others (local units, farms) keep the search row.
    const p = found.Typ === "P";
    const report = p ? "BIR12OsPrawna" : found.Typ === "F" && found.SilosID === "1" ? "BIR12OsFizycznaDzialalnoscCeidg" : null;
    const facts: GusFacts = {
      type: p ? "P" : "F",
      regon: found.Regon,
      legalName: cut(found.Nazwa),
      krs: null,
      legalForm: null,
      address: formatAddress({ street: found.Ulica, house: found.NrNieruchomosci, flat: found.NrLokalu, postcode: found.KodPocztowy, city: found.Miejscowosc }),
      pkd: null,
      website: null,
    };
    if (!report) return facts;
    const fetchReport = (name: string) => call("DanePobierzPelnyRaport", `<ns:pRegon>${found.Regon}</ns:pRegon><ns:pNazwaRaportu>${name}</ns:pNazwaRaportu>`, sid).then(readDane);
    const [[full], pkds] = [await fetchReport(report), await fetchReport(p ? "BIR12OsPrawnaPkd" : "BIR12OsFizycznaPkd")];
    const prefix = p ? "praw_" : "fiz_";
    const get = (name: string) => full?.[`${prefix}${name}`] || undefined;
    if (full && !full.ErrorCode) {
      facts.legalName = cut(get("nazwa")) ?? facts.legalName;
      facts.krs = p && KRS.test(get("numerWRejestrzeEwidencji") ?? "") ? get("numerWRejestrzeEwidencji")! : null;
      facts.legalForm = cut(get("szczegolnaFormaPrawna_Nazwa") ?? get("podstawowaFormaPrawna_Nazwa"));
      facts.address =
        formatAddress({ street: get("adSiedzUlica_Nazwa"), house: get("adSiedzNumerNieruchomosci"), flat: get("adSiedzNumerLokalu"), postcode: get("adSiedzKodPocztowy"), city: get("adSiedzMiejscowosc_Nazwa") }) ??
        facts.address;
      facts.website = registryWebsite(get("adresStronyinternetowej"));
    }
    // BIR 1.2 names them praw_pkdKod / fiz_pkd_Kod; the main activity is the row marked 1.
    const field = (row: Record<string, string>, name: string) => Object.entries(row).find(([k]) => k.replace(/_/g, "").toLowerCase().endsWith(`pkd${name}`))?.[1];
    const main = pkds.find((row) => field(row, "przewazajace") === "1");
    if (main) facts.pkd = pkdLabel(pkdCode(field(main, "kod")), field(main, "nazwa"));
    return facts;
  } finally {
    await logOut(sid);
  }
}
