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
// By member and kind: bytes on their way now, and bytes accepted today, which deleting a note does not give back.
const onTheWay = new Map<string, number>();
const accepted = new Map<string, number>();
let day = "";
const add = (map: Map<string, number>, key: string, bytes: number) => {
  const now = (map.get(key) ?? 0) + bytes;
  if (now > 0) map.set(key, now);
  else map.delete(key);
};

/** Reserved before any await, so uploads at the same time count against each other. `keep`: the file was stored. */
export function reserveRoom(memberId: string, kind: Kind, bytes: number) {
  const key = `${kind}:${memberId}`;
  streaming += bytes;
  add(onTheWay, key, bytes);
  const today = () => {
    const now = warsawToday(new Date());
    if (day !== now) accepted.clear();
    day = now;
    return accepted;
  };
  return {
    async refused(): Promise<"storage_full" | "recording_quota" | null> {
      if ((await freeBytes()) - (streaming - bytes) < MIN_FREE_BYTES) return "storage_full";
      // After a restart only the files know what was accepted before it.
      const stored = await withoutQueryValues(recordingBytesToday(memberId, kind));
      return Math.max(stored, today().get(key) ?? 0) + (onTheWay.get(key) ?? 0) > DAILY_RECORDING_BYTES ? "recording_quota" : null;
    },
    keep: () => add(today(), key, bytes),
    release() {
      streaming -= bytes;
      add(onTheWay, key, -bytes);
    },
  };
}
