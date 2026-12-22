import { sql } from "drizzle-orm";
import { createTranslator } from "next-intl";
import en from "../../messages/en.json";
import pl from "../../messages/pl.json";
import { task } from "@/db/schema";
import type { Locale } from "@/lib/locale";
import { normalized } from "@/lib/ocean/normalized";

const MESSAGES = { pl, en } as const;
/** As long as a push shows (push/send.ts), so the origin at the end is never cut off. */
const MAX_NOTICE = 120;

/** 017: the API key, app or AI client that added a task or last changed what a notice about it says. */
export type TaskOrigin = { id: string; name: string; added: boolean };
export const taskOrigin = sql<TaskOrigin | null>`(select json_build_object('id', v.origin_id, 'name', v.origin_name, 'added', v.field is null) from voice_change v
  where v.record_id = ${task.id} and v.origin_kind is not null and (v.field is null or v.field in ('title', 'dueDate', 'dueTime', 'assigneeId')) order by v.created_at desc limit 1)`;

// Mail and push clients turn addresses into links by themselves, also bare ones ("evil.example/x", "10.1.2.3").
const ADDRESS = /(?:[a-z][a-z\d+.-]*:\/\/|www\.)\S+|\d{1,3}(?:\.\d{1,3}){3}\S*|(?:[\p{L}\d-]+\.)+\p{L}{2,}(?:[/:?#]\S*)?/giu;
/** One line without control, invisible or direction characters, and without anything a client would make a link of. */
function plain(text: string, max: number) {
  const line = normalized(text.replace(/\p{Default_Ignorable_Code_Point}/gu, ""), "NFKC")
    .replace(/[\p{C}\s]+/gu, " ")
    .trim()
    .replaceAll("\u3002", ".")
    .replace(ADDRESS, "[link]")
    // What is not recognised as an address falls apart: a space after each dot, colon and @, except inside 12:30 or 9.99.
    .replace(/(?<!\d)[.:](?=\S)|[.:](?=[^\s\d])|@(?=\S)/gu, "$& ");
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** A task's title in our mail and pushes. One that came from outside the app is cleaned and always says who sent it. */
export function noticeTitle(locale: Locale, { title, origin }: { title: string; origin?: TaskOrigin | null }) {
  if (!origin) return title;
  const t = createTranslator({ locale, messages: MESSAGES[locale], namespace: "tasks.origin" });
  const from = (shown: string) => t(origin.added ? "added" : "changed", { title: shown, name: plain(origin.name, 60) });
  return from(plain(title, MAX_NOTICE - from("").length));
}
