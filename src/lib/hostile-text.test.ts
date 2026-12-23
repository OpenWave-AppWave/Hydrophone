import { expect, it } from "vitest";
import { unfenced } from "@/lib/ai/chat";
import { normalise } from "@/lib/assistant/match";
import { sentences } from "@/lib/assistant/sentences";
import { oneLine } from "@/lib/connect/receive";
import { companyInput, dealInput, MAX, personInput, taskInput } from "@/lib/crm-input";
import { score, stems } from "@/lib/extraction/context";
import { plain } from "@/lib/extraction/schema";
import { commandAllowed } from "@/lib/live/intent";
import { readDane, soapResult } from "@/lib/registry/gus";
import { signInGuard } from "@/lib/sign-in-guard";
import { noticeTitle } from "@/lib/task-title";
import { memberName } from "@/lib/team";

// 017 (K39): what reads text written elsewhere takes no longer than its length explains, at the largest size accepted.
// A pattern such as /\s*x$/ is tried again from every space and takes minutes on a long gap.
const UNITS = ["/", " ", "\n", " \n", ".", "a", "1 ", "1-", "<", "```", "np. ", "a@", "x ", "<dane>", "<Envelope ", "</Envelope><Envelope ", "<ZalogujResult ", "<ZalogujResult>", "\u0301\u0316", "\uff9e\u0316"];
const CASES: Record<string, [number, (s: string) => unknown]> = {
  "a model's answer": [200_000, (s) => [unfenced(s), unfenced(`{${s}}`)]],
  "an answer to be spoken": [2_000_000, (s) => sentences(s)],
  "an address of the sign-in API": [16_000, (s) => signInGuard.onRequest(new Request(`https://x.example/api/auth/${encodeURI(s)}`))],
  "a member's name": [200_000, (s) => memberName.safeParse(s)],
  "a spoken turn": [100_000, (s) => normalise(s)],
  "a task's title in a notice": [MAX.task, (s) => noticeTitle("pl", { title: s, origin: { id: "1", name: s, added: true } })],
  "a transcript": [1_000_000, (s) => [score("Anna Kowalska", stems(s)), plain(s), commandAllowed(s, 10, [])]],
  "a sent name": [100_000, (s) => oneLine(s)],
  "a register's answer": [2_000_000, (s) => [soapResult(s, "Zaloguj"), soapResult(`<Envelope>${s}</Envelope>`, "Zaloguj"), readDane(s), readDane(`<dane>${s}</dane>`)]],
  "the fields of a record": [200_000, (s) => [personInput, companyInput, dealInput, taskInput].map((schema) => schema.safeParse(Object.fromEntries(Object.keys(schema.shape ?? {}).map((key) => [key, s]))))],
};

it.each(Object.entries(CASES))("%s stays fast on hostile text", (_, [size, read]) => {
  for (const unit of UNITS) {
    const text = unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
    const from = performance.now();
    read(text);
    expect(performance.now() - from, JSON.stringify(unit)).toBeLessThan(1_000);
  }
});
