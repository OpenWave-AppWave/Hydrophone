import { DAILY_RECORDING_BYTES, MIN_FREE_BYTES } from "@/lib/audio";
import { withoutQueryValues } from "@/lib/db";
import { freeBytes } from "@/lib/recordings";
import { recordingBytesToday } from "@/lib/voice-notes";
import { warsawToday } from "@/lib/warsaw";

/**
 * Room for one upload: the volume keeps its free floor and a member stays within the day's bytes, voice notes and
 * recordings of conversations each with a quota of their own. shortcut: in this process's memory, correct for the single
 * web container (like rate-limit.ts); move to Postgres if web scales out.
 */
type Kind = "voice" | "conversation";
let streaming = 0;
// Bytes streaming now and accepted today, by member and kind: deleting a note does not give its bytes back.
let day = "";
const taken = new Map<string, number>();

/** Reserved before any await, so uploads at the same time count against each other. `keep`: the file was stored. */
export function reserveRoom(memberId: string, kind: Kind, bytes: number, now = new Date()) {
  const today = warsawToday(now);
  if (day !== today) {
    day = today;
    taken.clear();
  }
  const key = `${kind}:${memberId}`;
  streaming += bytes;
  taken.set(key, (taken.get(key) ?? 0) + bytes);
  let kept = false;
  return {
    async refused(): Promise<"storage_full" | "recording_quota" | null> {
      if ((await freeBytes()) - (streaming - bytes) < MIN_FREE_BYTES) return "storage_full";
      if ((taken.get(key) ?? 0) > DAILY_RECORDING_BYTES) return "recording_quota";
      // After a restart only the files know what was stored before it.
      return (await withoutQueryValues(recordingBytesToday(memberId, kind, now))) + bytes > DAILY_RECORDING_BYTES ? "recording_quota" : null;
    },
    keep: () => void (kept = true),
    release() {
      streaming -= bytes;
      if (!kept && day === today) taken.set(key, Math.max(0, (taken.get(key) ?? 0) - bytes));
    },
  };
}
