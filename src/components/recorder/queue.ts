/**
 * Recordings waiting on this device (IndexedDB, raw API: four small operations do not need a library). A recording is
 * stored before its first upload and deleted once the server confirms it; the server de-duplicates by `clientId`, so
 * a retry after a lost answer never makes a second note. The only member data kept on the device (constitution V);
 * cleared on sign-out. Each recording carries its member: only that member's session uploads or plays it.
 */
export type VoiceParent = { type: "person" | "company" | "deal"; id: string };
export type Pending = {
  clientId: string;
  memberId: string;
  blob: Blob;
  durationMs: number;
  parent: VoiceParent | null;
  createdAt: number;
  // Set when the server refused the recording itself (too large, not audio): kept until the member discards it.
  error?: string;
  // 011: the live session whose transcript the server attaches; only an id, the text stays on the server.
  liveSessionId?: string;
};

const DB_NAME = "hydrophone-voice";
const STORE = "pending";
export const QUEUE_EVENT = "hydrophone:voice-queue";

let opened: Promise<IDBDatabase> | undefined;
function database() {
  if (opened) return opened;
  const { promise, resolve, reject } = Promise.withResolvers<IDBDatabase>();
  const request = indexedDB.open(DB_NAME, 1);
  request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: "clientId" });
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => {
    opened = undefined;
    reject(request.error);
  };
  opened = promise;
  return promise;
}

async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const tx = (await database()).transaction(STORE, mode);
  const request = work(tx.objectStore(STORE));
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  tx.oncomplete = () => resolve(request.result);
  tx.onerror = tx.onabort = () => reject(tx.error ?? request.error);
  return promise;
}

const changed = () => window.dispatchEvent(new Event(QUEUE_EVENT));

/** Every recording on this device, whoever made it. */
export const listPending = () => run<Pending[]>("readonly", (store) => store.getAll());

let persisted = false;

/** Throws (QuotaExceededError on a full device) when the recording could not be kept. */
export async function addPending(item: Pending) {
  if (!persisted) {
    persisted = true;
    // Asks the browser not to evict the queue under storage pressure (granted for installed apps).
    void navigator.storage?.persist?.().catch(() => false);
  }
  await run("readwrite", (store) => store.put(item));
  changed();
}

export async function removePending(clientId: string) {
  await run("readwrite", (store) => store.delete(clientId));
  changed();
}

export async function clearQueue() {
  if (!("indexedDB" in window)) return;
  await run("readwrite", (store) => store.clear());
  changed();
}

/** "uploaded", `{ error }` (refused: kept with its error), "signed_out" or "later" (offline, server busy: tried again later). */
export async function uploadNow(item: Pending) {
  const form = new FormData();
  form.set("clientId", item.clientId);
  form.set("durationMs", String(Math.round(item.durationMs)));
  form.set("recordedAt", String(item.createdAt));
  if (item.parent) {
    form.set("parentType", item.parent.type);
    form.set("parentId", item.parent.id);
  }
  if (item.liveSessionId) form.set("liveSessionId", item.liveSessionId);
  // The server names the file itself; only the type matters.
  form.set("file", item.blob, "recording");
  let response: Response;
  try {
    // 30 s plus 40 ms per kilobyte (25 kB/s, a weak mobile uplink): a stalled upload gives up instead of blocking the queue.
    response = await fetch("/api/voice-notes", { method: "POST", body: form, signal: AbortSignal.timeout(30_000 + item.blob.size / 25) });
  } catch {
    return "later";
  }
  if (response.ok) return "uploaded";
  if (response.status === 401) return "signed_out";
  if (response.status === 400 || response.status === 413 || response.status === 415) {
    const { error } = (await response.json().catch(() => ({}))) as { error?: string };
    return { error: error ?? "invalid" };
  }
  return "later";
}

/** One pass over the member's recordings, oldest first; stops at the first that has to wait. */
async function pass(memberId: string) {
  let uploaded = 0;
  for (const item of (await listPending()).filter((p) => p.memberId === memberId && !p.error).sort((a, b) => a.createdAt - b.createdAt)) {
    const result = await uploadNow(item);
    if (result === "uploaded") {
      await removePending(item.clientId);
      uploaded += 1;
    } else if (result === "signed_out" || result === "later") break;
    else await addPending({ ...item, error: result.error });
  }
  return uploaded;
}

let flushing: Promise<number> | undefined;
let again = false;

/**
 * Uploads the member's waiting recordings; resolves to the number uploaded. A call during a running flush makes it pass
 * once more, so a recording saved meanwhile is not left behind. One run per tab, and across tabs where Web Locks exist
 * (the server de-duplicates the rest).
 */
export function flush(memberId: string): Promise<number> {
  if (flushing) {
    again = true;
    return flushing;
  }
  flushing = (async () => {
    const work = async () => {
      let total = 0;
      do {
        again = false;
        total += await pass(memberId);
      } while (again);
      return total;
    };
    return navigator.locks ? navigator.locks.request("hydrophone-voice-flush", work) : work();
  })().finally(() => {
    flushing = undefined;
  });
  return flushing;
}

// While recordings wait: tried again after 30 s, 2 min, then every 10 min, and whenever the app is back online or shown.
const BACKOFF_MS = [30_000, 120_000, 600_000];
let member: string | undefined;
let onUploaded: () => void = () => {};
let timer: number | undefined;
let attempt = 0;

/** A flush now, then a later one if recordings still wait. */
export async function uploadPending() {
  clearTimeout(timer);
  const memberId = member;
  if (!memberId) return;
  if ((await flush(memberId).catch(() => 0)) > 0) onUploaded();
  const waiting = (await listPending().catch(() => [])).some((p) => p.memberId === memberId && !p.error);
  if (!waiting || member !== memberId) {
    attempt = 0;
    return;
  }
  timer = window.setTimeout(uploadPending, BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)]);
  attempt += 1;
}

/** Starts uploading the signed-in member's recordings (on load, online, shown, with backoff); returns the stop. */
export function startUploads(memberId: string, uploaded: () => void) {
  member = memberId;
  onUploaded = uploaded;
  const retry = () => {
    if (document.visibilityState !== "visible") return;
    attempt = 0;
    void uploadPending();
  };
  window.addEventListener("online", retry);
  document.addEventListener("visibilitychange", retry);
  void uploadPending();
  return () => {
    window.removeEventListener("online", retry);
    document.removeEventListener("visibilitychange", retry);
    clearTimeout(timer);
    member = undefined;
  };
}
