// Fake OpenRouter and ElevenLabs APIs for e2e (compose.dev.yaml, service fake-ai). Answers the calls Hydrophone makes
// (key checks, chat, transcription, speech) with recorded-style answers and logs every request (GET /__log, without
// keys). Keys starting with "bad" are refused (401), keys starting with "down" drop the connection (unreachable).
// Model ids containing "unknown" and the voice "missing" are not found; speech-to-text models containing "broken" answer
// 422 (a failure that is not retried); models containing "slow" answer after SLOW_MS (default 25 s, past a 20 s timeout).
// Speech-to-text models containing a key of TRANSCRIPTS return that scripted transcript; structured chat requests
// (extraction, 006) answer with proposals scripted by phrases in the transcript (`extraction` below). Transcripts with
// "upstream" get a 200 carrying only an error, "cutoff" an answer cut off at max_tokens, "stall" an answer after
// CHAT_SLOW_MS (default 65 s, past the 60 s chat timeout). Kinds whose request schema has custom fields (007) answer
// them null, except "branży produkcyjnej": the property described "Branża…" gets "Produkcja", another select a label
// that is no option.
// Also a fake Web Push service (010): POST /push/<id> records the encrypted message with its headers (before any key
// check: push services take no API key) and answers 201; ids starting with "gone" answer 410, "busy" 429. GET
// /__push/<id> lists what that id and its re-subscriptions (<id>-k2, …) received ({ id, ttl, urgency, topic, encoding,
// vapid, body: base64 }).
import { createServer } from "node:http";

const PORT = Number(process.env.PORT ?? 3006);
const SLOW_MS = Number(process.env.SLOW_MS ?? 25_000);
const CHAT_SLOW_MS = Number(process.env.CHAT_SLOW_MS ?? 65_000);
const log = [];
const pushes = [];
// A few bytes with an MP3 frame header: enough for the page's <audio> element to get a source.
const MP3 = Buffer.from("fffb9064000000000000000000000000000000000000000000000000000000000000000000000000", "hex");

const TRANSCRIPTS = {
  acme: "Rozmawiałem z Łukaszem Nowakiem z Acme, chcą ofertę na 24 tysiące, wyślę do piątku.",
  kowalski: "Dzwonił Kowalski, prosi o kontakt w przyszłym tygodniu.",
  nic: "Nic nowego, tylko kontrolny telefon.",
  garbage: "Ten tekst psuje model: broken.",
  upstream: "Dostawca odpowiada błędem: upstream.",
  cutoff: "Bardzo długa notatka: cutoff.",
  stall: "Model się zawiesza: stall.",
  branza: "Rozmawiałem z Acme z branży produkcyjnej, chcą więcej informacji.",
};
const transcriptFor = (model) => TRANSCRIPTS[Object.keys(TRANSCRIPTS).find((k) => model.includes(k))] ?? "Dzień dobry. Test.";

/**
 * Proposals for an extraction request, picked like a model would from the prompt (src/lib/extraction/prompt.ts): the
 * record list ("P1: Name (company C1, …)"), the record the note was recorded on and the 14-day calendar.
 */
function extraction(prompt, schema) {
  const transcript = prompt.match(/<transcript>\n([\s\S]*)\n<\/transcript>/)?.[1] ?? "";
  if (transcript.includes("broken")) return "{";
  const records = [...prompt.matchAll(/^([PCD]\d+): (.*?)(?: \((.*)\))?$/gm)].map(([, alias, label, extra = ""]) => ({ alias, label, extra }));
  const home = prompt.match(/^The note was recorded on: ([PCD]\d+)\./m)?.[1];
  const homeCompany = home?.startsWith("C") ? home : records.find((r) => r.alias === home)?.extra.match(/company (C\d+)/)?.[1];
  const about = home ? [home] : [];
  let proposals = [{ kind: "add_note", body: "Krótka rozmowa kontrolna.", about }];
  if (transcript.includes("branży produkcyjnej") && homeCompany) {
    proposals = [
      { kind: "update_company", company: [homeCompany], name: null, website: null, phone: null, city: null },
      { kind: "add_note", body: "Klient jest z branży produkcyjnej.", about },
    ];
  } else if (transcript.includes("Acme")) {
    const person = records.find((r) => r.alias.startsWith("P") && r.label.startsWith("Łukasz Nowak") && (!homeCompany || r.extra.includes(`company ${homeCompany}`)));
    const friday = prompt.match(/(\d{4}-\d\d-\d\d) Friday/)?.[1] ?? null;
    // The stage by its alias in the stage list ("S3: Sprzedaż / Oferta (open)").
    const offer = prompt.match(/^(S\d+): Sprzedaż \/ Oferta \(open\)$/m)?.[1] ?? null;
    proposals = [
      { kind: "create_deal", title: "Oferta dla Acme", amount: "24000", currency: "PLN", stage: offer, expectedClose: null, company: homeCompany ? [homeCompany] : [], person: person ? [person.alias] : [] },
      { kind: "create_task", title: "Wyślij ofertę", dueDate: friday, dueTime: null, about },
      { kind: "add_note", body: "Acme chce ofertę na 24 000 zł; wyślę ją do piątku.", about: person ? [person.alias] : about },
    ];
  } else if (transcript.includes("Kowalski")) {
    const kowalscy = records.filter((r) => r.alias.startsWith("P") && r.label.includes("Kowalski")).map((r) => r.alias);
    proposals = [{ kind: "add_note", body: "Kowalski prosi o kontakt w przyszłym tygodniu.", about: kowalscy }];
  }
  // Strict schemas require every property: custom fields of the kind, by alias, null unless scripted.
  const variants = schema?.properties?.proposals?.items?.anyOf ?? [];
  for (const p of proposals) {
    const custom = variants.find((v) => v.properties?.kind?.enum?.[0] === p.kind)?.properties?.custom?.properties;
    if (!custom) continue;
    p.custom = Object.fromEntries(Object.keys(custom).map((alias) => [alias, null]));
    if (!transcript.includes("branży produkcyjnej")) continue;
    const isSelect = (alias) => Boolean(custom[alias].anyOf?.[0]?.enum);
    const branza = Object.keys(custom).find((alias) => custom[alias].description?.startsWith("Branża"));
    if (branza) p.custom[branza] = "Produkcja";
    const other = Object.keys(custom).find((alias) => alias !== branza && isSelect(alias));
    if (other) p.custom[other] = "Nie ma takiej opcji";
  }
  return JSON.stringify({ proposals });
}

const json = (res, status, body) => {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
};

async function body(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://fake-ai");
  if (url.pathname === "/__log") return json(res, 200, log);
  const peek = url.pathname.match(/^\/__push\/([\w-]+)$/)?.[1];
  if (peek) return json(res, 200, pushes.filter((p) => p.id === peek || p.id.startsWith(`${peek}-k`)));
  const pushId = url.pathname.match(/^\/push\/([\w-]+)$/)?.[1];
  if (req.method === "POST" && pushId) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const h = req.headers;
    pushes.push({ id: pushId, ttl: h.ttl, urgency: h.urgency, topic: h.topic, encoding: h["content-encoding"], vapid: /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]+$/.test(h.authorization ?? ""), body: Buffer.concat(chunks).toString("base64") });
    if (pushId.startsWith("gone")) res.writeHead(410);
    else if (pushId.startsWith("busy")) res.writeHead(429, { "Retry-After": "60" });
    else res.writeHead(201);
    return res.end();
  }
  const raw = await body(req);
  const openrouter = url.pathname.startsWith("/openrouter/api/v1/");
  const key = openrouter ? (req.headers.authorization ?? "").replace(/^Bearer /, "") : String(req.headers["xi-api-key"] ?? "");
  let sent = {};
  if (req.headers["content-type"]?.startsWith("application/json")) sent = JSON.parse(raw || "{}");
  else if (req.headers["content-type"]?.startsWith("multipart/form-data")) {
    for (const name of ["model_id", "language_code"]) sent[name] = raw.match(new RegExp(`name="${name}"\\r\\n\\r\\n([^\\r]*)`))?.[1];
    sent.file = raw.match(/name="file"; filename="[^"]+"\r\nContent-Type: (audio\/[\w-]+)/)?.[1] ?? false;
    sent.keyterms = [...raw.matchAll(/name="keyterms"\r\n\r\n([^\r]*)/g)].map((m) => m[1]);
  }
  const logged = { ...sent };
  delete logged.input_audio;
  log.push({ method: req.method, path: url.pathname, keyed: Boolean(key), body: logged });

  if (key.startsWith("down")) return req.socket.destroy();
  if (!key || key.startsWith("bad")) return openrouter ? json(res, 401, { error: { code: 401, message: `Invalid key ${key}` } }) : json(res, 401, { detail: { status: "invalid_api_key", message: "Invalid API key" } });
  const model = String(sent.model ?? sent.model_id ?? "");
  if (model.includes("unknown")) {
    return openrouter ? json(res, 400, { error: { code: 400, message: `${model} is not a valid model ID` } }) : json(res, 400, { detail: { status: "model_not_found", message: "Model not found" } });
  }

  const route = `${req.method} ${url.pathname.replace(/^\/(openrouter\/api\/v1|elevenlabs)/, "")}`;
  if (model.includes("slow")) await new Promise((resolve) => setTimeout(resolve, SLOW_MS));
  if (model.includes("broken")) return json(res, 422, { detail: [{ loc: ["body", "file"], msg: "Could not decode the audio", type: "value_error" }] });
  if (req.method === "DELETE" && url.pathname.startsWith("/elevenlabs/v1/speech-to-text/transcripts/")) return json(res, 200, {});
  switch (route) {
    case "GET /key":
      return json(res, 200, { data: { label: "sk-or-v1-fak...e00", limit: 25, usage: 3.75, is_free_tier: false } });
    case "POST /chat/completions":
      if (sent.response_format?.type === "json_schema") {
        const prompt = sent.messages?.find((m) => m.role === "user")?.content ?? "";
        if (prompt.includes("upstream.")) return json(res, 200, { error: { code: 502, message: "Provider returned error" } });
        if (prompt.includes("cutoff.")) {
          return json(res, 200, { choices: [{ message: { role: "assistant", content: '{"proposals":[{"kind":"add_note","body":"Ucię' }, finish_reason: "length" }], usage: { cost: 0.002 } });
        }
        if (prompt.includes("stall.")) await new Promise((resolve) => setTimeout(resolve, CHAT_SLOW_MS));
        return json(res, 200, { id: "gen-2", choices: [{ message: { role: "assistant", content: extraction(prompt, sent.response_format.json_schema?.schema) }, finish_reason: "stop" }], usage: { prompt_tokens: 900, completion_tokens: 200, cost: 0.00042 } });
      }
      return json(res, 200, { id: "gen-1", choices: [{ message: { role: "assistant", content: "Warszawa" } }] });
    case "POST /audio/transcriptions":
      return json(res, 200, { text: transcriptFor(model), usage: { seconds: 2, cost: 0.0001 } });
    case "POST /v1/speech-to-text":
      return json(res, 200, { text: transcriptFor(model), language_code: "pol", transcription_id: `tr_${log.length}` });
    case "POST /audio/speech":
      res.writeHead(200, { "Content-Type": "audio/mpeg" });
      return res.end(MP3);
    case "GET /v1/models":
      return json(res, 200, [{ model_id: "eleven_multilingual_v2", languages: [{ language_id: "pl" }] }, { model_id: "scribe_v3" }]);
  }
  const voice = url.pathname.match(/^\/elevenlabs\/v1\/text-to-speech\/([^/]+)$/)?.[1];
  if (req.method === "POST" && voice) {
    if (voice === "missing") return json(res, 404, { detail: { status: "voice_not_found", message: `A voice with the voice_id ${voice} was not found.` } });
    res.writeHead(200, { "Content-Type": "audio/mpeg" });
    return res.end(MP3);
  }
  json(res, 404, { error: { code: 404, message: "Not found" } });
}).listen(PORT, () => console.log(`fake-ai listening on ${PORT}`));
