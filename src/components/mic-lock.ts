import { useSyncExternalStore } from "react";

/**
 * 014: who holds the microphone in this tab, the voice note ("record") or the assistant. The other button is disabled
 * while one of them has it (spec edge case "Record and Assistant at once").
 */
type Owner = "record" | "assistant" | null;
let owner: Owner = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

export const micLock = {
  take(by: Exclude<Owner, null>) {
    if (owner && owner !== by) return false;
    owner = by;
    notify();
    return true;
  },
  release(by: Exclude<Owner, null>) {
    if (owner !== by) return;
    owner = null;
    notify();
  },
  owner: () => owner,
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useMicOwner = () => useSyncExternalStore(subscribe, micLock.owner, () => null);

/** What uses the microphone now: each stops it; the promise settles once what was recorded is kept or sent, false when neither worked. */
export const micUsers = new Set<() => Promise<unknown>>();
/** Before sign-out, so that nothing is still being recorded, sent or written to the device afterwards. */
export const stopMicrophones = async () => !(await Promise.all([...micUsers].map((stop) => stop()))).includes(false);
